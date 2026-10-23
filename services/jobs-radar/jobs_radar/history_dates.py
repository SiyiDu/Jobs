"""Authorized history-date filling values; never replace recorded Profile facts."""
import re
from datetime import date, timedelta
from .answer_defaults import FILLING_DEFAULTS

POLICY_PATH = 'answerPolicy.fillingDefaults.historyDate'


def history_date(value):
    if not isinstance(value, str): return None
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        try: return date.fromisoformat(value).isoformat()
        except ValueError: return None
    if not re.fullmatch(r'\d{4}-(?:0[1-9]|1[0-2])', value): return None
    try: first = date.fromisoformat(value + '-01')
    except ValueError: return None
    policy = FILLING_DEFAULTS['historyDate']
    weekday = (policy['weekday'] - 1) % 7
    return (first + timedelta(days=(weekday-first.weekday()) % 7 + 7*(policy['ordinal']-1))).isoformat()


def history_form_dates(profile):
    values = {}
    for group in ('educationData', 'jobData'):
        for index, row in enumerate(profile.get(group, [])):
            for field in ('startDate', 'endDate', 'graduationDate'):
                if group == 'jobData' and (field == 'graduationDate' or field == 'endDate' and row.get('currentlyWorkHere')): continue
                raw = row.get(field)
                if group == 'educationData' and field == 'endDate' and row.get('graduationDate'):
                    raw = row['graduationDate']
                    if row.get('endDate') and row['endDate'][:7] != raw[:7]: continue
                value = history_date(raw)
                if value: values[f'{group}.{index}.{field}'] = value
    return values
