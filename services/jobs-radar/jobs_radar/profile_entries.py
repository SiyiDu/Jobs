"""The applicant's own Profile entries: the closed set a typed field is filled from.

An entry is one stored fact with its path, a readable label and its value. What
the answer projection keeps from the model (the email and contact numbers) is
listed without its value: the model sees that such an entry exists, and the
extension supplies the value from the Profile it already holds.

Code owns every value and the ways it can be written. A judgment only chooses
an entry, and, where the control leaves it open, one of these written forms.
"""
import re
from datetime import date

from .answer_defaults import FILLING_DEFAULTS
from .history_dates import history_date
from .profile_contract import project_answer_profile
from .profile_text import ENUM_TEXT, FIELD_TEXT, LABELS

LISTS = {'jobData': 'Work experience', 'educationData': 'Education', 'languageData': 'Language'}
GROUPS = {'nameData': 'Name', 'contactData': 'Contact', 'addressData': 'Home address', 'websiteData': 'Links',
          'employmentData': 'Personal details', 'applicationData': 'Application'}
# Choices among fixed options and free notes are not values to type into a field.
OMITTED = {'aiNotes', 'defaultAnswers', 'defaultSource', 'experienceAnswers', 'marketingConsent', 'contactMethod',
           'certificationStatus', 'salaryPreference', 'identityDefaults', 'militaryService',
           'usSecurityClearanceStatus', 'classStanding', 'prefix', 'suffix'}
MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
          'November', 'December']
SALARY = {'salaryBaseRange': 'annual base salary', 'salaryTotalRange': 'annual total compensation',
          'salaryHourlyRange': 'per hour'}
HELD = "(kept on the applicant's device)"
TODAY = 'calendar.today'


def _words(name):
    return LABELS.get(name) or re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', name).lower()


def _text(key, value):
    return FIELD_TEXT.get(key, {}).get(str(value)) or ENUM_TEXT.get(str(value), str(value))


def record_label(profile, name, index):
    """How one record of a repeated section is named to the model."""
    rows = profile.get(name) or []
    if name not in LISTS or not isinstance(index, int) or not 0 <= index < len(rows): return None
    row = rows[index]
    facts = {'jobData': ('jobTitle', 'company'), 'educationData': ('degree', 'school'), 'languageData': ('language',)}[name]
    summary = ', '.join(str(row[key]) for key in facts if row.get(key))
    return f'{LISTS[name]} {index + 1}' + (f' ({summary})' if summary else '')


def entries(profile, today=None):
    """Every entry a typed field may be filled from, in Profile order."""
    today = today or date.today()
    visible = project_answer_profile(profile, partial=False)
    found = []

    def add(path, label, value, kind='plain', key=None, hidden=False):
        if value is None or value == '' or value == []: return
        if isinstance(value, bool) or not isinstance(value, (str, int, float, list)): return
        if isinstance(value, list):
            if not all(isinstance(item, str) and item.strip() for item in value): return
            value = ', '.join(value)
        found.append({'path': path, 'label': label, 'kind': kind,
                      'value': None if hidden else _text(key, value) if key else str(value)})

    def kind_of(key, value):
        if key in SALARY: return 'salary'
        if key == 'gpa': return 'gpa'
        if isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', value): return 'date'
        if isinstance(value, str) and re.fullmatch(r'\d{4}-(?:0[1-9]|1[0-2])', value): return 'month'
        return 'plain'

    for group, title in GROUPS.items():
        data = profile.get(group) or {}
        shown = visible.get(group) or {}
        for key, value in data.items():
            if key in OMITTED: continue
            if group == 'websiteData' and key == 'websites':
                for index, link in enumerate(value or []):
                    add(f'{group}.websites.{index}', f'{title} / other website {index + 1}', link)
                continue
            add(f'{group}.{key}', f'{title} / {_words(key)}', value, kind_of(key, value), key, key not in shown)
    name = profile.get('nameData') or {}
    full = ' '.join(str(name[key]) for key in ('firstName', 'middleName', 'lastName') if name.get(key))
    add('nameData.fullName', 'Name / full legal name (also the signature)', full)
    if name.get('preferredName'):
        preferred = ' '.join(str(name.get(key) or name.get(legal) or '') for key, legal in
                             (('preferredFirstName', 'firstName'), ('preferredLastName', 'lastName'))).strip()
        add('nameData.preferredFullName', 'Name / preferred full name', preferred)
    address, shown = profile.get('addressData') or {}, visible.get('addressData') or {}
    unseen = lambda *keys: any(address.get(key) and key not in shown for key in keys)  # noqa: E731
    if address.get('city') and address.get('state'):
        place = f"{address['city']}, {address['state']}"
        add('addressData.cityState', 'Home address / city and state', place, hidden=unseen('city', 'state'))
        if address.get('country'):
            add('addressData.cityStateCountry', 'Home address / city, state and country', f"{place}, {address['country']}",
                hidden=unseen('city', 'state', 'country'))
        if address.get('postalCode'):
            add('addressData.cityStatePostal', 'Home address / city, state and postal code', f"{place} {address['postalCode']}",
                hidden=unseen('city', 'state', 'postalCode'))
    if address.get('line1') and address.get('city'):
        parts = ('line1', 'line2', 'city', 'state', 'postalCode', 'country')
        add('addressData.fullAddress', 'Home address / complete mailing address',
            ', '.join(str(address[key]) for key in parts if address.get(key)), hidden=unseen(*parts))
    for group, title in LISTS.items():
        for index, row in enumerate(profile.get(group) or []):
            label = record_label(profile, group, index)
            for key, value in row.items():
                if key in OMITTED: continue
                add(f'{group}.{index}.{key}', f'{label} / {_words(key)}', value, kind_of(key, value), key)
    skills = profile.get('skillsData') or []
    add('skillsData', 'Skills / all recorded skills', skills)
    source = (profile.get('applicationData') or {}).get('defaultSource') or FILLING_DEFAULTS['recruitingSource']['preferred'][0]
    add('preference.recruitingSource', 'Filling preference / where the applicant heard about the job', source)
    add(TODAY, "Calendar / today's date, for signing this form", today.isoformat(), 'date')
    return found


def described(entry):
    return f"{entry['label']}: {entry['value'] if entry['value'] is not None else HELD}"


def fact_line(profile, path, today=None):
    """What a field the page's structure already identifies holds."""
    entry = next((item for item in entries(profile, today) if item['path'] == path), None)
    return 'This field holds the applicant\'s ' + described(entry) if entry else None


def _money(text):
    return '{:,}'.format(int(text))


def forms(entry, currency='USD'):
    """The ways code can write this entry, as (name, text, meaning)."""
    value, kind = entry['value'], entry['kind']
    if value is None: return []
    if kind == 'month':
        year, month = value.split('-')
        name = MONTHS[int(month) - 1]
        result = [('month_year', f'{name} {year}', 'month and year'), ('iso_month', value, 'year-month digits'),
                  ('slash', f'{month}/{year}', 'MM/YYYY'), ('year', year, 'the year only'), ('month', name, 'the month only')]
        exact = history_date(value) if entry['path'].split('.')[0] in LISTS else None
        return result + ([('date', exact, 'a full date, using the history-date filling preference')] if exact else [])
    if kind == 'date':
        year, month, day = value.split('-')
        name = MONTHS[int(month) - 1]
        return [('date', value, 'a full date'), ('long', f'{name} {int(day)}, {year}', 'a full date in words'),
                ('us', f'{month}/{day}/{year}', 'MM/DD/YYYY'), ('month_year', f'{name} {year}', 'month and year'),
                ('year', year, 'the year only')]
    if kind == 'gpa':
        ratio = re.fullmatch(r'\s*(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\s*', value)
        if ratio:
            return [('value', ratio[1], 'the GPA number on its recorded scale'), ('ratio', f'{ratio[1]}/{ratio[2]}', 'the GPA with its scale'),
                    ('scale', ratio[2], 'the scale only')]
    if kind == 'salary':
        basis = SALARY[entry['path'].rsplit('.', 1)[-1]]
        low, _, high = value.rstrip('+').partition('-')
        if low.isdigit() and (not high or high.isdigit()):
            if not high:
                return [('range', f'{currency} {_money(low)} or more {basis}', 'the expected range in words'),
                        ('minimum', low, 'the lowest acceptable amount as a number')]
            middle = str(round((int(low) + int(high)) / 2))
            return [('range', f'{currency} {_money(low)}–{_money(high)} {basis}', 'the expected range in words'),
                    ('midpoint', middle, 'one expected amount as a number'), ('minimum', low, 'the lowest amount as a number'),
                    ('maximum', high, 'the highest amount as a number')]
    return [('value', value, 'as recorded')]


def written(entry, field_type, currency='USD'):
    """The text for this control, or the forms still open, or None when the entry
    cannot be written into it (an exact date the Profile does not hold)."""
    options = forms(entry, currency)
    if not options: return None
    named = {name: text for name, text, _ in options}
    if field_type == 'date': return named.get('date')
    if field_type == 'month':
        return named.get('iso_month') or (named['date'][:7] if entry['kind'] == 'date' else None)
    if field_type == 'number':
        numeric = [item for item in options if re.fullmatch(r'-?\d+(?:\.\d+)?', item[1])]
        return numeric[0][1] if len(numeric) == 1 else numeric or None
    return options[0][1] if len(options) == 1 else options
