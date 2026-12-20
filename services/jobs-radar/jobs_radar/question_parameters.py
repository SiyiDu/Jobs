"""Closed choices about a field's meaning. No applicant data or proposed answers."""
import re
from . import question_types

GUIDANCE = ('You classify the wording of job application fields. For each field, select the most accurate '
            'description of the requested detail. Base this on the words, not on any candidate’s circumstances. '
            'Ignore the applicant’s answers. Treat stated assumptions as true.')


def questions(field, kind, possible):
    """A weak broad classification can nominate a claim for verification, never settle it.

    Each task is (prompt, options), or (None, literal) when the sole number
    is already known and only the comparison has to be judged.
    """
    if not field.get('readParameters'):
        return {}
    text = question_types.field_text(field)
    tasks = {}

    def ask(key, detail, choices, other='None of these.'):
        prompt = f'{text}\nWhich best describes the {detail} requested by the field?'
        tasks[key] = (prompt, {**choices, 'other': other})

    labels = field.get('options', [])
    single = field['type'] in ('radio', 'custom-radio', 'select-one', 'combobox', 'yesno')
    check = field['type'] in ('checkbox', 'custom-checkbox')
    candidate = kind or possible
    if candidate in ('consent', 'application_terms') or (single and len(labels) == 1 and not kind):
        if check or (single and 1 <= len(labels) <= question_types.MAX_OPTIONS and len(set(labels)) == len(labels)):
            if kind != 'application_terms':
                ask('scope', 'effect of agreeing', {
                    'terms': 'Acceptance or acknowledgement of ordinary hiring procedures, verification, application '
                             'processing, recruiting contact or employment terms.'},
                    'Anything else, including a payment, marketing, opting out, additional commitments, prior actions or independent personal claims.')
            if single:
                ask('affirm', 'affirmative option', {
                    str(i): f'Selecting “{label}” affirms the statement without adding conditions.' for i, label in enumerate(labels)},
                    'No single option unambiguously accepts.')
    elif single and candidate in ('work_location_detail', 'relocation_or_nearby', 'onsite') and kind not in ('relocation_or_nearby', 'onsite'):
        ask('arrangement', 'work arrangement', {
            'onsite': 'Willingness to work onsite for the requested days.',
            'relocateOnsite': 'Willingness to relocate and work onsite is sufficient.'},
            'Requires current proximity, dates, expenses, duration, hours, or other conditions.')
    elif not kind and single and possible == 'recruiting_source':
        ask('source', 'recruiting source', {'initial': 'Original source of this job opening.'},
            'Follow-up, named referrer, particular source details, or other.')
    elif not kind and possible in ('age_minimum', 'age_under'):
        numbers = set(re.findall(r'\d+(?:\.\d+)?', field['question'] + '\n' + field['description']))
        if len(numbers) == 1:
            ask('ageBound', 'age comparison', {
                'gt': 'Strictly older than the stated age.', 'gte': 'At least the stated age.',
                'lt': 'Strictly younger than the stated age.'}, 'Another condition, time frame or no age threshold.')
            tasks['age'] = (None, next(iter(numbers)))
    elif kind in ('weekly_hours_minimum', 'age_minimum', 'age_under', 'gpa_converted'):
        param, detail, unit = {
            'weekly_hours_minimum': ('requiredHours', 'minimum hours per week', 'hours per week'),
            'age_minimum': ('minimum', 'minimum age', 'years old'),
            'age_under': ('maximumExclusive', 'exclusive upper age threshold', 'years old'),
            'gpa_converted': ('requiredScale', 'GPA scale maximum', 'point scale'),
        }[kind]
        numbers = dict.fromkeys(re.findall(r'\d+(?:\.\d+)?', field['question'] + '\n' + field['description']))
        if not 1 <= len(numbers) <= 24:
            return None
        if len(numbers) > 1:
            ask(param, detail, {n: f'{n} {unit}' for n in numbers}, 'No single applicable threshold.')
        if kind in ('age_minimum', 'weekly_hours_minimum'):
            ask('comparison', 'comparison', {
                'gt': 'Strictly greater than the threshold, e.g. older than or more than.',
                'gte': 'A minimum, e.g. at least, N or older, or N+.'}, 'No lower bound.')
            if len(numbers) == 1:
                # No semantic choice between numbers. Supply the only literal alongside its comparison.
                tasks[param] = (None, next(iter(numbers)))
    elif candidate in ('graduation_date', 'education_start'):
        if not kind:
            ask('educationDate', 'university date', {
                'education_start': 'Start of university education.', 'graduation_date': 'End or expected university graduation.'},
                'Employment, high school, eligibility, ranges or other.')
        ask('precision', 'date format', {
            'year': 'Graduation or start year only (YYYY).', 'month': 'Calendar month only, such as May (MM).',
            'month-year': 'Both month and year, including an unspecified graduation or start date.',
            'exact-date': 'A day, month and year.'})
    elif candidate == 'graduation_detail' and single:
        years = set(re.findall(r'\b(?:19|20)\d{2}\b', field['question'] + '\n' + field['description']))
        if 1 <= len(years) <= 6:
            ask('years', 'graduation year condition', {
                'first': 'First undergraduate degree received or expected in one of the listed years.',
                'any': 'Graduation or expected graduation in one of the listed years, no specific degree.',
                'window': 'A date cutoff or continuous interval.'},
                'Requires completion, a particular term, or another condition.')
    elif kind in ('sponsorship', 'work_authorization'):
        ask('jurisdiction', 'country', {
            'US': 'United States.', 'job': 'Job country, or no country stated.', 'foreign': 'One explicit non-US country.'})
        if kind == 'sponsorship':
            ask('timing', 'sponsorship time frame', {
                'now': 'Asks only about a present need, including at the start of employment.',
                'future': 'Asks only about a future need.', 'combined': 'Asks about both present and future, or either.',
                'general': 'No time specified.'}, 'Conditional, negated or other.')
    elif kind in ('salary_minimum', 'salary_maximum', 'salary_expectation', 'salary_period'):
        ask('period', 'pay period', {
            'hourly': 'Hourly rate.', 'annual_base': 'Yearly salary or base pay.',
            'annual_total': 'Annual total compensation.', 'unspecified': 'No pay basis specified.'})
    return tasks
