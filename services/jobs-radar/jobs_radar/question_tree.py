"""Two-round question recognition by the Decisions API, behind a server switch.

While the switch is off (the default), question_types.py names the question
each field asks, as before. While it is on, round 1 names the type of question
among the types of question-tree.json and other, and round 2 judges the details
of that type that decide which existing rule answers it (which part, which
time, which country...); every detail can be not stated. Choices of a detail
that lead to the same existing type, whatever the other details are and as
the extension applies it to the field, form one group, and a detail's
confidence is its group's probability, so a judgment split between such
choices (a part not stated or the full name, now or in the future, veteran or
protected veteran when the options name protected veterans) is not
uncertain. A field is named only when the type and every deciding detail are
at least THRESHOLD. Its type and details then name one type of
question-types.json, so the extension answers it with that type's existing
rule, or none, so it goes to the answer service. The reply has the same shape
in both modes.

Each round is judged once per field text and policy and remembered under its
own judgment, apart from the single-round judgments, so switching back and
forth keeps both sets of records. Only the employer's question, description,
section, control and option labels are judged, never the applicant's
information. The switch is a service setting read on every request: the
`question-tree on|off` command changes it without a release or an extension
update.
"""
import hashlib
import json
import re
import time
from itertools import product
from pathlib import Path

import httpx

from . import decisions, question_parameters, question_types
from .answer_timing import after_reply
from .luna_provider import MODEL, ScreeningError, api_key

SWITCH = 'question_tree'
TYPE_JUDGMENT = 'question_tree'
DETAIL_JUDGMENT = 'question_tree_detail'
THRESHOLD = question_types.THRESHOLD
OTHER = 'other'
NOT_STATED = 'not_stated'
BATCH = 100
PROTECTED = re.compile(r'\bprotected veterans?\b', re.I)
TREE = json.loads(Path(__file__).with_name('question-tree.json').read_text(encoding='utf-8'))
TYPES = {item['id']: item for item in TREE['types']}
CHOICES = {item['id']: item['question'] for item in TREE['types']} | {
    OTHER: 'A question none of the other choices names, a question that asks two things, or a request for an explanation or details.'}
GUIDANCE = ('You read one field of a job application form at a time and name the type of question it asks. '
            'Choose the choice whose description covers what the field asks, whatever its wording or language. '
            "The field's description, section, control and options show what it asks. "
            'Which part, time, country or form of it the field asks for is judged separately, so such a field belongs to its type. '
            "A type covers the applicant's current information as its description states. A field that asks for more "
            'is other: a previous or former email, phone number, address or name; the names, dates or details behind a '
            'yes-or-no question; how the applicant prefers to be contacted; or a second question besides its type, '
            'such as a date or an explanation.')
SUBJECT = question_types.SUBJECT
DETAIL_GUIDANCE = ('You read one field of a job application form and the type of question it asks, and judge one thing '
                   'about what the field asks. Choose the choice the field states through its question, description, '
                   'section, control and options. When the field does not state it, choose not stated.')
DETAIL_SUBJECT = 'Each question gives one form field, the type of question it asks, and what to judge about it.'
POLICY = hashlib.sha256(json.dumps([MODEL, GUIDANCE, SUBJECT, CHOICES], sort_keys=True).encode()).hexdigest()[:16]


def enabled(store):
    """Whether two-round recognition is on. Off when never set."""
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_switches'").fetchone(): return False
        row = c.execute('SELECT enabled FROM service_switches WHERE name=?', (SWITCH,)).fetchone()
    return bool(row and row['enabled'])


def set_enabled(store, on):
    with store.connect(True) as c:
        c.execute('CREATE TABLE IF NOT EXISTS service_switches(name TEXT PRIMARY KEY,'
                  'enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),changed REAL NOT NULL)')
        c.execute('INSERT OR REPLACE INTO service_switches VALUES(?,?,?)', (SWITCH, int(bool(on)), time.time()))


def _values(value):
    return value if isinstance(value, list) else [value]


def deciding(type_id):
    """The details whose values the type's existing rule depends on."""
    used = {name for when, _ in TYPES[type_id]['maps'] for name in when}
    return [detail for detail in TYPES[type_id]['details'] if detail['id'] in used]


def mapped(type_id, values):
    """The question-types.json type for this type and detail values, or None."""
    for when, target in TYPES[type_id]['maps']:
        if all(values.get(name) in _values(value) for name, value in when.items()): return target
    return None


def applied(target, options=()):
    """The type the extension applies a mapped type as for a field with these
    options: it answers a veteran question whose options name protected
    veterans with the protected-veteran rule (profile-answers.js)."""
    if target == 'veteran' and any(PROTECTED.search(option) for option in options): return 'protected_veteran'
    return target


def groups(type_id, detail, options=()):
    """The detail's choices grouped by where they lead: choices of one group
    lead to the same existing type, as the extension applies it for a field
    with these options, whatever the other deciding details are."""
    others = [other for other in deciding(type_id) if other['id'] != detail['id']]
    combinations = list(product(*([choice[0] for choice in other['choices']] for other in others)))
    found = {}
    for value, *_ in detail['choices']:
        leads = tuple(applied(mapped(type_id, {detail['id']: value, **{other['id']: chosen for other, chosen in zip(others, combination)}}),
                              options) for combination in combinations)
        found.setdefault(leads, []).append(value)
    return list(found.values())


def grouped(type_id, detail, row, options=()):
    """(choice, confidence) from a round-2 answer {'choice', 'confidence',
    'probabilities'} for a field with these options: the most probable group
    of choices, its most probable choice, and the group's probability."""
    if row is None: return None
    probabilities = row['probabilities']
    mass = lambda group: sum(probabilities.get(value, 0.0) for value in group)
    best = max(groups(type_id, detail, options), key=mass)
    return max(best, key=lambda value: probabilities.get(value, 0.0)), round(min(mass(best), 1.0), 6)


# What round 2 shows the model, and the groups its stored confidence is
# computed over; the replay labels are not part of it.
_SHOWN = [[item['id'], item['question'], [[detail['id'], detail['question'], [choice[:2] for choice in detail['choices']]]
                                          for detail in item['details']]] for item in TREE['types']]
_GROUPS = {type_id: {detail['id']: groups(type_id, detail) for detail in deciding(type_id)} for type_id in TYPES}
DETAIL_POLICY = hashlib.sha256(json.dumps([MODEL, DETAIL_GUIDANCE, DETAIL_SUBJECT, _SHOWN, _GROUPS, PROTECTED.pattern],
                                          sort_keys=True).encode()).hexdigest()[:16]


def detail_text(text, type_id, detail):
    """The text judged for one detail of a field, which is also its remembered input."""
    return f"{text}\nType: {TYPES[type_id]['question']}\nJudge: {detail['question']}"


def _detail_choices(detail):
    return {choice[0]: choice[1] for choice in detail['choices']}


def _remembered(store, judgment, policy, inputs):
    known = {}
    with store.connect(read_only=True) as c:
        for start in range(0, len(inputs), 500):
            part = inputs[start:start + 500]
            marks = ','.join('?' * len(part))
            known |= {row['input']: (row['choice'], row['confidence']) if row['choice'] else None for row in c.execute(
                f'SELECT input,choice,confidence FROM decisions WHERE judgment=? AND policy=? AND input IN ({marks})',
                (judgment, policy, *part))}
    return known


def ask_rows(client, guidance, subject, questions):
    """{input: {'choice', 'confidence', 'probabilities'} or None} for [(input, choices)], BATCH questions per request."""
    rows = {}
    for start in range(0, len(questions), BATCH):
        part = questions[start:start + BATCH]
        asked = [decisions.choice(f'q{index}', text, choices) for index, (text, choices) in enumerate(part)]
        rows |= dict(zip((text for text, _ in part), decisions.answers(client, guidance, subject, asked)))
    return rows


def ask_batched(client, guidance, subject, questions):
    """{input: (choice, confidence) or None} for [(input, choices)]."""
    return {text: (row['choice'], row['confidence']) if row else None
            for text, row in ask_rows(client, guidance, subject, questions).items()}


def ask_types(client, texts):
    return ask_batched(client, GUIDANCE, SUBJECT, [(text, CHOICES) for text in texts])


def ask_detail_rows(client, items):
    """{detail input: answer row} for [(field text, type id, detail)]."""
    return ask_rows(client, DETAIL_GUIDANCE, DETAIL_SUBJECT,
                    [(detail_text(text, type_id, detail), _detail_choices(detail)) for text, type_id, detail in items])


def ask_details(client, items, options=None):
    """{detail input: grouped answer} for [(field text, type id, deciding detail)]
    and the options of each field text."""
    rows = ask_detail_rows(client, items)
    answers = {}
    for text, type_id, detail in items:
        key = detail_text(text, type_id, detail)
        answers[key] = grouped(type_id, detail, rows.get(key), (options or {}).get(text, ()))
    return answers


def _judged(store, judgment, policy, inputs, ask):
    known = _remembered(store, judgment, policy, inputs)
    missing = [text for text in inputs if text not in known]
    if missing:
        answers = ask(missing)
        def remember():
            with store.connect(True) as c:
                decisions.remember(c, judgment, policy, answers)
        after_reply(remember)
        known |= answers
    return known


def _confident(answer):
    return answer is not None and answer[1] >= THRESHOLD


def named(answer):
    """The tree type a round-1 answer names with confidence, or None."""
    return answer[0] if _confident(answer) and answer[0] != OTHER else None


def outcome(text, answer, details):
    """(question-types.json type or None, lowest confidence or None) for a field
    text, from its round-1 answer and the round-2 answers {detail input: answer}."""
    confidence = answer[1] if answer else None
    type_id = named(answer)
    if type_id is None: return None, confidence
    values = {}
    for detail in deciding(type_id):
        judged = details.get(detail_text(text, type_id, detail))
        confidence = min(confidence, judged[1]) if judged else None
        if not _confident(judged): return None, confidence
        values[detail['id']] = judged[0]
    return mapped(type_id, values), confidence


class _Unjudged(Exception):
    pass


def recognize(store, fields, client=None):
    """{fieldId: {'type': question-types.json id or None, 'confidence': lowest confidence or None}}.

    Provider failures raise ScreeningError; a round already answered stays remembered."""
    return _recognize(store, fields, client, False)


def known(store, fields):
    """recognize from remembered judgments alone: it only reads, and is None
    when a field still has to be asked."""
    return _recognize(store, fields, None, True)


def _recognize(store, fields, client, known_only):
    texts = {field['fieldId']: question_types.field_text(field) for field in fields}
    options = {texts[field['fieldId']]: field.get('options') or [] for field in fields}
    owned = client is None

    def provider():
        nonlocal client
        if known_only: raise _Unjudged()
        if client is None: client = httpx.Client(timeout=30, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()})
        return client
    try:
        types = _judged(store, TYPE_JUDGMENT, POLICY, sorted(set(texts.values())), lambda missing: ask_types(provider(), missing))
        wanted = {detail_text(text, type_id, detail): (text, type_id, detail)
                  for text, answer in types.items() if (type_id := named(answer)) for detail in deciding(type_id)}
        details = _judged(store, DETAIL_JUDGMENT, DETAIL_POLICY, sorted(wanted),
                          lambda missing: ask_details(provider(), [wanted[text] for text in missing], options)) if wanted else {}
    except _Unjudged:
        return None
    finally:
        if owned and client is not None: client.close()
    result = {}
    for field_id, text in texts.items():
        target, confidence = outcome(text, types.get(text), details)
        result[field_id] = {'type': target, 'confidence': confidence}
        if target is None and types.get(text) and types[text][0] == 'special_disclosure':
            result[field_id]['possibleDisclosure'] = True
    return result


def asked_types(store):
    """{normalized question: {type}} from the confident remembered round-1 judgments."""
    from .answer_context import normalized
    kinds = {}
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decisions'").fetchone(): return kinds
        for row in c.execute('SELECT input,choice FROM decisions WHERE judgment=? AND policy=? AND choice IS NOT NULL AND choice!=? '
                             'AND confidence>=?', (TYPE_JUDGMENT, POLICY, OTHER, THRESHOLD)):
            match = re.match(r'Question: (.*?)\n(?:Description|Section|Control): ', row['input'], re.S)
            if match: kinds.setdefault(normalized(match[1]), set()).add(row['choice'])
    return kinds



# Recognition describes the choices independently of the applicant. The same
# field can be used by different Profiles, even with opposing declarations.
_SCOPES = {
    'conflicts': 'Actual or potential conflicts of interest, personal or business ties, outside work, competing interests, or information creating bias or unfair advantage.',
    'obligations': 'Past or present agreements or obligations that restrict employment, such as non-compete, non-solicitation or confidentiality.',
    'government': 'Government employment or a relationship with government officials.',
    'clearance': 'Holding or having held a security clearance.',
    'criminal': 'Criminal convictions, sanctions or debarment.',
    'termination': 'Involuntary termination or suspension from work.',
    'referral': 'Referral by an employee.',
    'other': 'Any other subject, consent or willingness to do something, future eligibility, a combination with an independent fact, or a request for details.',
}
_FACT_GUIDANCE = ('Classify the meaning of a form field and map its options under the hypothetical condition in each task. '
                  'The condition is given as true. Pay attention to the final task, negations and the direction of the question.')
_FACT_SUBJECT = 'For each linguistic task, choose the description that completes the task.'
_FACT_POLICY = hashlib.sha256(json.dumps([MODEL, _FACT_GUIDANCE, _FACT_SUBJECT, _SCOPES],
                                         sort_keys=True).encode()).hexdigest()[:16]


def _fact_questions(field, kind):
    """One batch for the type's scope and the option expressing the requested fact."""
    labels = field.get('options', [])
    if (kind not in ('special_disclosure', 'employer_history') or
            field['type'] not in {'radio','custom-radio','yesno','combobox','select-one','select-multiple'} or
            not 2 <= len(labels) <= question_types.MAX_OPTIONS or len(set(labels)) != len(labels) or
            not all(label.strip() for label in labels)):
        return {}
    text = question_types.field_text(field)
    def ask(task, choices):
        return (text + '\nJudge: ' + task, choices)
    options = {str(i): f'The correct response under the stated assumption is “{label}”.' for i, label in enumerate(labels)}
    options['other'] = 'There is no single matching option, or this requires another independent fact.'
    if kind == 'special_disclosure':
        binary = len(labels) == 2 and {label.strip().casefold() for label in labels} == {'yes','no'}
        scope = ask('Which subject does the question itself ask about? The section can have a broader title.', _SCOPES)
        # A plain awareness question asks whether something is present. The
        # scope judgment still has to cover the entire disclosure.
        awareness = re.fullmatch(r'are you aware of any ([^?]+)\?[\s*✱]*', field['question'].strip(), re.I)
        if (binary and awareness and not field.get('description', '').strip()
                and not re.search(r'\b(?:no|not|never|none|without|absence|lack|free|exempt\w*)\b', awareness[1], re.I)):
            negative = next(str(i) for i, label in enumerate(labels) if label.strip().casefold() == 'no')
            return {'declaration': scope, 'option': ('', negative)}
        # For other binary fields the question's polarity is judged independently.
        if binary:
            options = {str(i): ('The question asks about the PRESENCE of something (having it, doing it, being subject to it, or any possible risk).'
                                if label.strip().casefold() == 'no' else
                                'The question asks for confirmation of ABSENCE (being free of it, not having it, or having no such risk).')
                       for i, label in enumerate(labels)}
            options['other'] = 'Neither direction or a mixture.'
        return {
            'declaration': scope,
            'option': ask('Is the question asking about presence or explicitly asking about absence?' if binary else 'Assume it is a fact that the person has NEVER had ANY of the circumstances, relationships, interests or obligations asked about. Which response communicates this fact?', options)}
    # Identify a verbatim employer in the question without exposing any work history.
    words = field['question'].split()
    if not 1 <= len(words) <= 100: return {}
    positions = {str(i): word.strip(' ?*✱,;!"“”') or word for i, word in enumerate(words)}
    positions['other'] = 'Not a single named employer.'
    return {
        'first': ask('Extract the name of the organization the question asks about. Which word BEGINS its name?', positions),
        'last': ask('Extract the name of the organization the question asks about. Which word ENDS its name, including any corporate suffix?', positions),
        'option': ask('Assume the person has worked directly for this employer. Which response communicates this fact?', options)}


_PARAMETER_POLICY = hashlib.sha256(json.dumps(
    [MODEL, question_parameters.GUIDANCE, _FACT_SUBJECT, '1']).encode()).hexdigest()[:16]


def _fact_choices(store, fields, types, client, known_only=False):
    if not types: return types
    # A broad top choice can nominate a field even when split with 'other'.
    # Only a confident, specific declaration AND option can settle it.
    tasks, parameterized = {}, set()
    for f in fields:
        fid = f['fieldId']
        row = types.get(fid, {})
        kind = 'special_disclosure' if row.pop('possibleDisclosure', False) else row.get('type')
        arguments = question_parameters.questions(f, kind, row.pop('possibleType', None))
        if arguments is None or arguments:
            # Explicit null prevents a failed or uncertain parameter from being
            # silently replaced by a number guessed from the caption.
            row['parameters'] = None
            parameterized.add(fid)
            tasks[fid] = arguments or {}
        else:
            tasks[fid] = _fact_questions(f, kind)
    answers = {}
    def ask(missing):
        if known_only: raise _Unjudged()
        items = [(text, choices[text]) for text in missing]
        if client is not None: return ask_batched(client, guidance, _FACT_SUBJECT, items)
        with httpx.Client(timeout=30, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()}) as active:
            return ask_batched(active, guidance, _FACT_SUBJECT, items)

    # Keep hypothetical declarations on their existing prompt and cache. Literal
    # extraction has no hypothetical applicant and must not inherit that prompt.
    for params, judgment, policy, guidance in (
        (False, 'question_fact_choice', _FACT_POLICY, _FACT_GUIDANCE),
        (True, 'question_parameter', _PARAMETER_POLICY, question_parameters.GUIDANCE),
    ):
        choices = {text: options for fid, group in tasks.items() if (fid in parameterized) == params
                   for text, options in group.values() if text}
        if not choices: continue
        try:
            answers.update(_judged(store, judgment, policy, sorted(choices), ask))
        except _Unjudged:
            return None
        except ScreeningError:
            continue
    for f in fields:
        fid = f['fieldId']
        group = tasks[fid]
        if not group: continue
        values = {key: named(answers.get(text)) if text else options for key, (text, options) in group.items()}
        if any(not value or (group[key][0] and value not in group[key][1]) for key, value in values.items()):
            # A refinement outage or uncertain format shouldn't erase an
            # established simple rule. Never guess a number or grant consent.
            if fid in parameterized and types[fid].get('type') in (
                'graduation_date', 'education_start', 'graduation_detail', 'sponsorship', 'work_authorization',
                'salary_minimum', 'salary_maximum', 'salary_expectation', 'salary_period',
            ) and not any(_confident(answers.get(t)) and answers[t][0] == OTHER for t, _ in group.values()):
                if values.get('timing'):
                    types[fid]['parameters'] = {'timing': values['timing']}
                else:
                    types[fid].pop('parameters', None)
            continue
        confidence = min(answers[text][1] for text, _ in group.values() if text)
        if fid in parameterized:
            row = types[fid]
            if 'scope' in values:
                row['type'] = 'application_terms'
            elif 'arrangement' in values:
                row['type'] = 'onsite'
            elif 'source' in values:
                row['type'] = 'recruiting_source'
            elif 'educationDate' in values:
                row['type'] = values['educationDate']
            elif 'ageBound' in values:
                bound = values['ageBound']
                row['type'] = 'age_under' if bound == 'lt' else 'age_minimum'
                values = ({'maximumExclusive': values['age']} if bound == 'lt' else
                          {'minimum': values['age'], 'comparison': bound})
            elif 'years' in values:
                if not row.get('type') and values['years'] == 'window': continue
                row['type'] = 'graduation_detail'
            if 'affirm' in values:
                values['affirm'] = f['options'][int(values['affirm'])]
            row['parameters'] = values
            row['confidence'] = min(confidence, row['confidence']) if (row.get('confidence') or 0) >= THRESHOLD else confidence
            row.pop('candidates', None)
            continue
        fact = {'label': f['options'][int(values['option'])]}
        if 'declaration' in values:
            fact['declaration'] = values['declaration']
        else:
            first, last = int(values['first']), int(values['last'])
            if last < first: continue
            fact['employer'] = ' '.join(f['question'].split()[first:last+1]).strip(' ?*✱,;!"“”')
        if types[fid]['type']:
            confidence = min(confidence, types[fid]['confidence'])
        types[fid] = {'type': 'special_disclosure' if 'declaration' in values else 'employer_history',
                      'confidence': confidence, 'factChoice': fact}
    return types


def recognize_active(store, fields, client=None):
    """The recognition of the mode the switch selects."""
    types = (recognize if enabled(store) else question_types.recognize)(store, fields, client)
    return _fact_choices(store, fields, types, client)


def known_active(store, fields):
    """What the selected mode already remembers, or None when a field still has to be asked."""
    types = (known if enabled(store) else question_types.known)(store, fields)
    return _fact_choices(store, fields, types, None, known_only=True)


def asked_types_active(store):
    return (asked_types if enabled(store) else question_types.asked_types)(store)


__all__ = ['recognize', 'recognize_active', 'asked_types_active', 'enabled', 'set_enabled', 'mapped', 'deciding', 'applied',
           'groups', 'grouped', 'outcome', 'TREE', 'THRESHOLD', 'ScreeningError']
