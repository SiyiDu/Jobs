"""A typed field that asks for a stored fact: a judgment chooses the Profile
entry, code writes its value.

Used only for clients that can fill an entry kept on the applicant's device.
A field that needs written text goes on to the answer model; one whose entry
the Profile does not hold is left for the person.
"""
import json

from . import decisions, profile_entries
from .answer_result import result

VERSION = 'entries-1'
# Neither threshold has been set from labelled samples yet.
THRESHOLD = 0.9
FORM_THRESHOLD = 0.9
TYPES = {'text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'month', 'search', 'search-choice'}
WRITE, MISSING = 'write', 'missing'
GUIDANCE = (
    'You fill job-application form fields for one applicant. Each question is one empty field that takes typed text. '
    "Choose the one entry of the applicant's Profile whose value belongs in the field. "
    'Read the whole question and its description: the entry must be the fact the field asks for, for the record it asks about. '
    f'Choose {WRITE} when the field needs something composed for this question: a sentence, an explanation, an opinion, '
    'a typed yes or no, or several facts put together. '
    f'Choose {MISSING} when the field asks for a personal fact that none of the entries holds.')
FORM_GUIDANCE = (
    'You fill job-application form fields for one applicant. Each question gives one field and the fact that goes into it, '
    'written in several ways. Choose the way of writing the field asks for. Choose none when the field asks for a form or a '
    'conversion that is not listed.')


def eligible(field):
    # A search that found nothing needs another phrase written, not the same entry again.
    return not field['options'] and field['type'] in TYPES and not field.get('searched')


def with_search_note(field):
    """The field as the answer model reads it, saying which searches found nothing."""
    if not field.get('searched'): return field
    note = ('Searches of this field that returned no results: ' + '; '.join(field['searched'])
            + '. Give a different factual search phrase: shorter, more general, or another common name.')
    return {**field, 'description': (field['description'] + '\n' if field['description'] else '') + note}


def context(field, profile, today=None):
    """What the page's structure already says about a field, in words."""
    lines = []
    record = field.get('record')
    if record:
        label = profile_entries.record_label(profile, record['list'], record['index'])
        if label: lines.append(f"This field is inside the form row for the applicant's {label}.")
    if field.get('fact'):
        line = profile_entries.fact_line(profile, field['fact'], today)
        if line: lines.append(line + '.')
    return '\n'.join(lines)


def _wording(field, profile, today):
    parts = [field['question'], field['description'], context(field, profile, today)]
    return '\n'.join(part for part in parts if part)


def question(field, items, profile, today=None):
    return {'type': 'choice', 'name': field['fieldId'], 'instructions': _wording(field, profile, today),
            'choices': [{'value': f'e{index}', 'description': profile_entries.described(item)} for index, item in enumerate(items)]
                       + [{'value': WRITE, 'description': 'The answer has to be written for this question'},
                          {'value': MISSING, 'description': 'The Profile does not hold this fact'}]}


def _short(text):
    return text if len(text) <= 80 else text[:79] + '…'


async def answer(client, fields, profile, shared, pid, version, today=None):
    """({fieldId: answered row}, whether written forms were asked about); a field
    that needs written text is absent from the rows."""
    items = profile_entries.entries(profile, today)[:250]
    subject = json.dumps(shared, ensure_ascii=False)
    chosen = await decisions.ask_async(client, GUIDANCE, subject, [question(f, items, profile, today) for f in fields])
    currency = (profile.get('applicationData') or {}).get('salaryCurrency') or 'USD'
    rows, open_forms = {}, []
    for field, pick in zip(fields, chosen):
        fid = field['fieldId']
        if pick is None:
            rows[fid] = result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
            continue
        value, confidence = pick
        if value == WRITE and confidence >= THRESHOLD: continue
        if value == MISSING and confidence >= THRESHOLD:
            rows[fid] = result(field, pid, version, reasonZh='资料里没有这道题要的信息，请你填写', interruptionReason='missing_fact')
            continue
        if confidence < THRESHOLD:
            leaning = ('需要写一段文字' if value == WRITE else '资料里没有' if value == MISSING
                       else '「' + _short(items[int(value[1:])]['label']) + '」')
            rows[fid] = result(field, pid, version, interruptionReason='answer_unsure',
                               reasonZh=f'AI 没有把握这道题要填资料里的哪一项，倾向{leaning}（{round(confidence * 100)}%），请你填写')
            continue
        entry = items[int(value[1:])]
        meta = dict(questionZh='', answerZh='', reasonZh='', source='profile', jobSpecific=True, entry=entry['path'])
        # Today's date is true for one day: the answer says so, and is asked again on another day.
        if entry['path'] == profile_entries.TODAY: meta['signingDate'] = True
        if entry['value'] is None:
            rows[fid] = result(field, pid, version, 'entry', None, **meta)
            continue
        text = profile_entries.written(entry, field['type'], currency)
        if text is None:
            rows[fid] = result(field, pid, version, interruptionReason='missing_fact',
                               reasonZh='资料里这一项没有记到这道题要的精度，请你填写')
        elif isinstance(text, str):
            rows[fid] = result(field, pid, version, 'answer', text, **meta)
        else:
            open_forms.append((field, entry, text, meta))
    if open_forms:
        questions = [{'type': 'choice', 'name': field['fieldId'],
                      'instructions': _wording(field, profile, today) + '\nThe fact for this field: ' + entry['label'],
                      'choices': [{'value': f'f{index}', 'description': f'{text} ({meaning})'}
                                  for index, (_, text, meaning) in enumerate(options)]
                                 + [{'value': 'none', 'description': 'The field asks for a form that is not listed'}]}
                     for field, entry, options, _ in open_forms]
        picked = await decisions.ask_async(client, FORM_GUIDANCE, subject, questions)
        for (field, entry, options, meta), pick in zip(open_forms, picked):
            fid = field['fieldId']
            if pick is None:
                rows[fid] = result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
            elif pick[0] == 'none' or pick[1] < FORM_THRESHOLD:
                rows[fid] = result(field, pid, version, interruptionReason='answer_unsure',
                                   reasonZh=f"AI 认出这道题要的是「{_short(entry['label'])}」，但没有把握该写成哪种形式，请你填写")
            else:
                rows[fid] = result(field, pid, version, 'answer', options[int(pick[0][1:])][1], **meta)
    return rows, int(bool(open_forms))
