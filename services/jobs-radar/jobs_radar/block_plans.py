"""Which Profile record each existing row of a repeated section states.

Asked once for a whole section before it is filled. A row that states one of
the records is filled in place; a record no row states gets a new row; a row
that states none of them is left as it is. For a matched row, each value the
page already holds is compared with the record: equal text is the same by code,
anything else is one more judgment about whether both state the same fact.
"""
import json
import uuid

import httpx

from . import decisions, profile_entries
from .answer_timing import database
from .answer_transport import AnswerProviderError
from .luna_screening import MODEL, ScreeningError, api_key
from .profiles import Profiles

# Neither threshold has been set from labelled samples yet.
THRESHOLD = 0.9
SAME_THRESHOLD = 0.9
NONE = 'none'
GUIDANCE = (
    "You compare the rows already present in one section of a job-application form with the applicant's records for "
    'that section. Each question is one row. Choose the record the row states: the same job, the same course of study '
    'or the same language, even when it is worded, abbreviated or dated differently. '
    f'Choose {NONE} when the row states something that is not one of the records.')
SAME_GUIDANCE = (
    "Each question gives one value from a form row and the applicant's recorded value for the same field of the same "
    'record. Choose same when both state the same fact, however they are written. Choose different when they state '
    'different facts, such as another employer, title, school, degree, date or level.')


def rows_input(payload):
    name, rows = payload.get('recordList'), payload.get('rows')
    if name not in profile_entries.LISTS: raise ValueError('Invalid record list')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 30: raise ValueError('行数须为 1–30')
    clean = []
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'rowId', 'values'}: raise ValueError('Invalid row')
        values = row['values']
        if (not isinstance(row['rowId'], str) or not 1 <= len(row['rowId']) <= 40 or not isinstance(values, dict)
                or not 1 <= len(values) <= 20 or any(not isinstance(key, str) or not 1 <= len(key) <= 40
                or not isinstance(value, str) or not value.strip() or len(value) > 4000 for key, value in values.items())):
            raise ValueError('Invalid row')
        clean.append({'rowId': row['rowId'], 'values': dict(values)})
    if len({row['rowId'] for row in clean}) != len(clean): raise ValueError('Duplicate rows')
    return name, clean


def _plain(value):
    return ' '.join(str(value).casefold().split())


def _record(profile, name, index):
    row = profile[name][index]
    facts = {key: value for key, value in row.items() if isinstance(value, (str, int, float)) and not isinstance(value, bool) and value != ''}
    return profile_entries.record_label(profile, name, index) + ': ' + json.dumps(facts, ensure_ascii=False)


async def plan(client, profile, name, rows):
    """For each row: the record it states (or none, or unsure) and, for a
    matched row, how each value it already holds compares with the record."""
    records = profile.get(name) or []
    if not records:
        return [{'rowId': row['rowId'], 'state': 'none', 'fields': {}} for row in rows], 0
    choices = [{'value': f'r{index}', 'description': _record(profile, name, index)} for index in range(len(records))]
    choices.append({'value': NONE, 'description': 'The row states something that is not one of these records'})
    questions = [{'type': 'choice', 'name': row['rowId'], 'instructions': 'Form row: ' + json.dumps(row['values'], ensure_ascii=False),
                  'choices': choices} for row in rows]
    subject = f'The section holds the applicant\'s {profile_entries.LISTS[name].lower()} records.'
    picked = await decisions.ask_async(client, GUIDANCE, subject, questions)
    result, pending, calls = [], [], 1
    for row, pick in zip(rows, picked):
        item = {'rowId': row['rowId'], 'state': 'unsure', 'fields': {}}
        result.append(item)
        if pick is None or pick[1] < THRESHOLD: continue
        if pick[0] == NONE:
            item['state'] = 'none'
            continue
        index = int(pick[0][1:])
        item.update(state='match', record=index)
        for key, value in row['values'].items():
            recorded = records[index].get(key)
            if recorded is None or recorded == '' or isinstance(recorded, bool):
                item['fields'][key] = 'unrecorded'
            elif _plain(recorded) == _plain(value):
                item['fields'][key] = 'same'
            else:
                pending.append((item, key, value, recorded))
    if pending:
        calls += 1
        questions = [{'type': 'choice', 'name': f'v{number}',
                      'instructions': f'Field: {key}\nForm row value: {value}\nRecorded value: {recorded}',
                      'choices': [{'value': 'same', 'description': 'Both state the same fact'},
                                  {'value': 'different', 'description': 'They state different facts'}]}
                     for number, (_, key, value, recorded) in enumerate(pending)]
        judged = await decisions.ask_async(client, SAME_GUIDANCE, subject, questions)
        for (item, key, _, _), pick in zip(pending, judged):
            item['fields'][key] = pick[0] if pick is not None and pick[1] >= SAME_THRESHOLD else 'unsure'
    return result, calls


async def generate(store, payload, client=None):
    name, rows = rows_input(payload)
    pid = Profiles.identifier(payload.get('profileId'))
    profile = await database(lambda: Profiles(store).at_version(pid, payload.get('profileVersion')))

    async def run(active):
        try:
            planned, calls = await plan(active, profile, name, rows)
        except ScreeningError as error:
            raise AnswerProviderError({'category': error.code}) from None
        return {'rows': planned, 'recordList': name, 'records': len(profile.get(name) or []),
                'responseId': str(uuid.uuid4()), 'model': MODEL, 'answerUsage': {'modelCalls': calls}}

    if client is not None: return await run(client)
    try: key = api_key()
    except ValueError: raise AnswerProviderError({'category': 'credential_missing'}) from None
    async with httpx.AsyncClient(headers={'Authorization': 'Bearer ' + key}, timeout=60) as active: return await run(active)
