"""Chinese wording for employer questions and their options, shared by every Profile.

A question left for the person to choose is shown in Chinese with Chinese
options. Only the employer's question, description and option labels are
sent; never the applicant's information, saved answers, the job or the page.
A translation is remembered by its exact input under one policy, so the same
question on another page or for another Profile is not translated again.
"""
import json
import re
import time

from .answer_cache import digest
from .answer_timing import bookkeeping, database
from .answer_transport import request_json
from .luna_screening import MODEL

VERSION = 'translate-1'
MAX_OPTIONS = 60
QUESTION_ZH = (
    'For questionZh, paraphrase the actual question in one short, natural Chinese sentence. '
    'Omit introductions, repetition, background and lengthy definitions. '
    'Keep negations, time limits, scope and qualifications. Briefly include any definition, condition or consent '
    'from the question or description that changes the answer or what a choice means.'
)
INSTRUCTIONS = (QUESTION_ZH + ' Do not answer the question. '
                'For optionsZh, translate each option faithfully into Chinese in the original order, preserving all distinctions.')
POLICY = digest([MODEL, VERSION, INSTRUCTIONS])[:16]
CHINESE = re.compile('[㐀-鿿]')


def _ensure(c):
    c.execute('CREATE TABLE IF NOT EXISTS question_translations(key TEXT PRIMARY KEY,policy TEXT NOT NULL,'
              'question_zh TEXT NOT NULL,options_zh TEXT NOT NULL,created REAL NOT NULL)')


def translatable(field):
    return 1 <= len(field['options']) <= MAX_OPTIONS


def _key(field):
    return digest([POLICY, field['question'], field.get('description', ''), [o['label'] for o in field['options']]])


def initialize(store):
    with store.connect() as c:
        _ensure(c)


def remembered(store, fields):
    """{fieldId: {'questionZh', 'optionsZh'}} for fields translated before."""
    keys = {field['fieldId']: _key(field) for field in fields if translatable(field)}
    if not keys: return {}
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='question_translations'").fetchone(): return {}
        marks = ','.join('?' * len(keys))
        rows = {row['key']: row for row in c.execute(
            f'SELECT key,question_zh,options_zh FROM question_translations WHERE key IN ({marks})', tuple(keys.values()))}
    return {fid: {'questionZh': rows[key]['question_zh'], 'optionsZh': json.loads(rows[key]['options_zh'])}
            for fid, key in keys.items() if key in rows}


def _schema(fields):
    item = {'type': 'object', 'properties': {'questionZh': {'type': 'string'},
            'optionsZh': {'type': 'array', 'items': {'type': 'string'}}},
            'required': ['questionZh', 'optionsZh'], 'additionalProperties': False}
    return {'type': 'object', 'properties': {'translations': {'type': 'object',
            'properties': {field['fieldId']: item for field in fields},
            'required': [field['fieldId'] for field in fields], 'additionalProperties': False}},
            'required': ['translations'], 'additionalProperties': False}


def _valid(row, field):
    if not isinstance(row, dict): return None
    question, options = row.get('questionZh'), row.get('optionsZh')
    if not isinstance(question, str) or not CHINESE.search(question) or len(question) > 1000: return None
    if (not isinstance(options, list) or len(options) != len(field['options'])
            or any(not isinstance(text, str) or not text.strip() or len(text) > 300 for text in options)): return None
    return {'questionZh': question.strip(), 'optionsZh': [text.strip() for text in options]}


async def translate(client, store, fields):
    """Translations for the given fields, asking the model once for those not
    remembered. Provider failures raise AnswerProviderError and remember nothing."""
    fields = [field for field in fields if translatable(field)]
    known = await database(remembered, store, fields)
    missing = [field for field in fields if field['fieldId'] not in known]
    if not missing: return known
    body = await request_json(client, {
        'model': MODEL, 'store': False, 'instructions': INSTRUCTIONS, 'reasoning': {'effort': 'low'},
        'input': json.dumps([{'fieldId': field['fieldId'], 'question': field['question'],
                              'description': field.get('description', ''),
                              'options': [o['label'] for o in field['options']]} for field in missing], ensure_ascii=False),
        'max_output_tokens': max(2000, min(16000, sum(400 + 40 * len(f['options']) for f in missing))),
        'text': {'format': {'type': 'json_schema', 'name': 'question_translations', 'strict': True, 'schema': _schema(missing)}}})
    rows = body.get('translations') if isinstance(body.get('translations'), dict) else {}
    # A partial or malformed reply keeps what is usable; the rest stays in English.
    fresh = {field['fieldId']: (field, _valid(rows.get(field['fieldId']), field)) for field in missing}
    await bookkeeping(_store, store, [(field, text) for field, text in fresh.values() if text])
    return known | {fid: text for fid, (_, text) in fresh.items() if text}


def _store(store, translated):
    with store.connect(True) as c:
        _ensure(c)
        c.executemany('INSERT OR REPLACE INTO question_translations VALUES(?,?,?,?,?)',
                      [(_key(field), POLICY, text['questionZh'], json.dumps(text['optionsZh'], ensure_ascii=False), time.time())
                       for field, text in translated])


def option_labels(field, translation):
    """Each offered option's own label next to its Chinese."""
    return [{'label': option['label'], 'zh': text} for option, text in zip(field['options'], translation['optionsZh'])]


def shown(label, translation, field):
    """「中文（原文）」 for a label, or the label alone without a translation."""
    for option, text in zip(field['options'], (translation or {}).get('optionsZh', [])):
        if option['label'] == label and text != label: return f'{text}（{label}）'
    return label
