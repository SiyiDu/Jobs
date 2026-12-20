"""Closed choices about a field's meaning. No applicant data or proposed answers."""
import hashlib
import json
import re
from . import question_types


def questions(field, kind, possible):
    """Reuse the fact-choice batch and cache. Only named rules need arguments.

    A weak broad classification may nominate an explicit claim for verification,
    but never supplies a rule or a parameter by itself.
    """
    if not field.get('readParameters'):
        return {}
    text = question_types.field_text(field)
    tasks = {}

    def ask(key, task, choices):
        options = {**choices, 'other': 'Unclear, unsupported, or qualification outside these choices.'}
        # The same employer text can have different tasks and option sets.
        version = hashlib.sha256(json.dumps(options, sort_keys=True).encode()).hexdigest()[:12]
        tasks[key] = (f'{text}\nScope: {version}\nJudge: {task}', options)

    labels = field.get('options', [])
    single = field['type'] in ('radio', 'custom-radio', 'select-one', 'combobox', 'yesno')
    check = field['type'] in ('checkbox', 'custom-checkbox')
    candidate = kind or possible
    if candidate in ('consent', 'application_terms') or (single and len(labels) == 1 and not kind):
        if check or (single and 1 <= len(labels) <= question_types.MAX_OPTIONS and len(set(labels)) == len(labels)):
            if kind != 'application_terms':
                ask('scope', 'What does the entire affirmative action do? Exclude opt-outs, payments, marketing, '
                    'unrelated commitments and claims of prior actions or independent facts.',
                    {'terms': 'Only ordinary application or employer terms, processing, truthfulness acknowledgement, '
                              'or permission to contact the applicant about this application.'})
            if single:
                ask('affirm', 'Which option unambiguously accepts the statement without adding anything?',
                    {str(i): label for i, label in enumerate(labels)})
    elif single and candidate in ('work_location_detail', 'relocation_or_nearby', 'onsite') and kind not in ('relocation_or_nearby','onsite'):
        ask('arrangement', 'Which willingness alone satisfies the full question? No start date, current residence '
            'requirement, duration, hours, reimbursement, or other commitments. An office and days per week are allowed.',
            {'onsite': 'Willingness to work on site as required.',
             'relocateOnsite': 'Willingness to relocate and work on site suffices, even if not already nearby.'})
    elif not kind and single and possible == 'recruiting_source':
        ask('source', 'Does this ask solely how the applicant learned of this opening?',
            {'initial': 'Yes, original recruiting source, not a follow-up, referrer or a particular source detail.'})
    elif kind in ('weekly_hours_minimum', 'age_minimum', 'age_under', 'gpa_converted'):
        param, subject = {
            'weekly_hours_minimum': ('requiredHours', 'minimum hours per week, not duration or days'),
            'age_minimum': ('minimum', 'lower age threshold in years'),
            'age_under': ('maximumExclusive', 'exclusive upper age threshold in years'),
            'gpa_converted': ('requiredScale', 'requested GPA scale maximum, not a sample grade'),
        }[kind]
        numbers = dict.fromkeys(re.findall(r'\d+(?:\.\d+)?', field['question'] + '\n' + field['description']))
        if not 1 <= len(numbers) <= 24:
            return None
        ask(param, f'Which number states the {subject}? Reject multiple applicable limits or additional requirements.',
            {n: n for n in numbers})
        if kind in ('age_minimum', 'weekly_hours_minimum'):
            ask('comparison', 'What is the lower bound?',
                {'gte': 'At least, equality qualifies.', 'gt': 'Strictly greater, equality does not qualify.'})
    elif kind in ('graduation_date', 'education_start') or (not kind and possible in ('graduation_date', 'education_start')):
        if not kind:
            ask('educationDate', 'Does the entire field including its section ask only for the applicant’s university dates? '
                'Exclude employment, high school, ranges and eligibility.',
                {'education_start': 'Start of education.', 'graduation_date': 'End or expected graduation.'})
        ask('precision', 'What date precision is requested?',
            {'year': 'Year only.', 'month': 'Month of the year only.', 'month-year': 'Month and year, or unspecified.',
             'exact-date': 'Full calendar date including day.'})
    elif kind == 'graduation_detail' and single:
        years = list(dict.fromkeys(re.findall(r'\b(?:19|20)\d{2}\b', field['question'] + '\n' + field['description'])))
        if 1 <= len(years) <= 6:
            ask('years', f'Does completed OR expected graduation in any listed calendar year {years} fully answer '
                'the question? Exclude before/after, narrower dates, ranges, completed-only and other requirements.',
                {'any': 'Yes, the relevant degree.', 'first': 'Yes, specifically the first undergraduate degree.',
                 'window': 'A date cutoff or continuous interval, including a past graduation requirement.'})
    elif kind in ('sponsorship', 'work_authorization'):
        ask('jurisdiction', 'Which jurisdiction does the question apply to?',
            {'US': 'United States.', 'job': 'Job country, or no country stated.', 'foreign': 'One explicit non-US country.'})
        if kind == 'sponsorship':
            ask('timing', 'When is employer sponsorship needed? Exclude negative or conditional questions.',
                {'now': 'Now only.', 'future': 'Later only.', 'combined': 'Now or in the future.',
                 'general': 'No specific time.'})
    elif kind in ('salary_minimum', 'salary_maximum', 'salary_expectation', 'salary_period'):
        ask('period', 'Which pay basis applies to the requested amount?',
            {'hourly': 'Hourly rate.', 'annual_base': 'Yearly salary or base pay.',
             'annual_total': 'Annual total compensation.', 'unspecified': 'No pay basis specified.'})
    return tasks
