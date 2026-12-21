"""What a writer reads for a draft: every applicant fact and the whole posting once, and the part of the page around each field."""
import re
import unicodedata


FORM_FIELD = re.compile(r'\[field:([^\]\n]+)\]')
WORDS = re.compile(r'[^\W_]+', re.UNICODE)
COMMON = set('about after also application applying been being could describe does from have into job more most only other please role should tell than that their them these they this those through what when where which while will with would your yours position company work'.split())
DOCUMENT = re.compile(r'\b(?:cover letter|letter of (?:interest|motivation)|(?:personal|research|teaching|diversity) statement|statement of purpose|essay)\b|求职信|动机信|个人陈述|研究陈述', re.I)
LENGTH = re.compile(r'\b(\d{2,5})(?:\s*[–—-]\s*(\d{2,5}))?\s*(words?|characters?)\b|(?<!\d)(\d{2,5})\s*(?:字|词)', re.I)
RESEARCH = re.compile(r'\b(?:why (?:us|our|this|are you)|interest(?:ed)? in|motivat\w* (?:for|you|to apply)|our (?:company|product|mission)|(?:company|product) research)\b|为什么.*(?:申请|加入)|对.*感兴趣', re.I)
RESEARCH_REQUESTED = re.compile(r'\b(?:research|look up|look into) (?:our|the company|the employer)|\b(?:which|what) (?:of )?our (?:products?|features?|recent projects?|publications?)\b|查阅.*(?:公司|产品)', re.I)
FORM_RULE = re.compile(r'\b(?:maximum|minimum|do not|must|characters?|words?|submissions?|authorship|(?:generative )?ai)\b|不得|字数|请勿', re.I)
DEPENDENCY = re.compile(r'\b(?:above|previous|as stated|if (?:yes|no|so|applicable)|your answer)\b|上述|如是|如有|如否', re.I)


def terms(text):
    words = WORDS.findall(unicodedata.normalize('NFKC', text).casefold())
    return {word for word in words if (len(word) >= 3 or not word.isascii()) and word not in COMMON}


def overlap(words, text):
    return len(words & terms(text))


def limited(text, length):
    text = text.strip()
    if len(text) <= length:
        return text
    return text[:length].rsplit(' ', 1)[0] + '…'


def nearby(field, document):
    if not document:
        return ''
    text = document.get('text', '')
    markers = list(FORM_FIELD.finditer(text))
    for index, marker in enumerate(markers):
        if marker[1] != field['fieldId']:
            continue
        left = markers[index - 1].end() if index else 0
        right = markers[index + 1].start() if index + 1 < len(markers) else len(text)
        return '\n'.join(s for s in (text[left:marker.start()][-650:].strip(),
                                     limited(text[marker.end():right], 650)) if s)
    return ''


def complexity(field, document):
    prompt = '\n'.join(field.get(key, '') for key in ('question', 'description', 'section'))
    if field.get('documentDraft') or DOCUMENT.search(prompt):
        return 'sol'
    for match in LENGTH.finditer(prompt + '\n' + nearby(field, document)):
        amount = int(match[2] or match[1] or match[4])
        if amount >= (1200 if match[3] and match[3].lower().startswith('character') else 150):
            return 'sol'
    # Several separate deliverables justify the long-form writer. A basic
    # question followed by one elaboration is still an ordinary draft.
    if prompt.count('?') + prompt.count('？') >= 3 or len(re.findall(r'(?m)^\s*\d+[.)]\s+', prompt)) >= 3:
        return 'sol'
    return 'terra'


def writer_input(fields, shared):
    document = shared.get('formDocument') or {}
    job = shared.get('job') or {}
    # The applicant's facts and the posting go whole, once for the batch: which of them
    # a question needs is the writer's judgment. Only mutable page text is narrowed, to
    # the rules above the first field and the text beside each field.
    scope = {'profile': shared.get('profile', ''), 'jobTitle': job.get('jobTitle', ''),
             'jobDescription': job.get('jobDescription', ''), 'applicationTitle': document.get('title', '')}
    prose = document.get('text', '').split('[field:', 1)[0]
    rules = [line.strip() for line in prose.splitlines() if FORM_RULE.search(line)]
    if rules:
        scope['formInstructions'] = limited('\n'.join(rules), 600)
    manual_context = job.get('additionalContext', {})
    if isinstance(manual_context, dict) and isinstance(manual_context.get('formDependency'), dict):
        scope['formDependency'] = manual_context['formDependency']
    outputs = []
    for field in fields:
        prompt = '\n'.join(field.get(key, '') for key in ('question', 'description', 'section'))
        local = nearby(field, document)
        focus = terms(prompt + '\n' + local)
        past = sorted((row for row in shared.get('pastAnswers', [])
                       if row.get('origin') == 'person' and row.get('newerThanProfile') and overlap(focus, row['question']) >= 2),
                      key=lambda row: -overlap(focus, row['question']))[:2]
        prior = [{'question': row['question'], 'answer': limited(row['answer'], 600), 'origin': 'person',
                  'newerThanProfile': True, 'scope': row['scope']} for row in past]
        context = shared.get('formContext', [])
        if DEPENDENCY.search(prompt):
            # Prefer the preceding visible control for referents such as "if yes".
            ordered = document.get('fields', [])
            index = next((i for i, row in enumerate(ordered) if row['fieldId'] == field['fieldId']), None)
            if index is not None:
                context = [row for row in ordered[max(0, index - 2):index] if row.get('answer')] or context
        relevant = [row for row in context if row.get('answer') and
                    (DEPENDENCY.search(prompt) or overlap(focus, row['question']) >= 2)][-2:]
        outputs.append({**field, 'nearbyInstructions': local, 'pastAnswers': prior, 'relatedFormAnswers': [
                            {'question': row['question'], 'answer': limited(row['answer'], 500)} for row in relevant]})
    return {**scope, 'fields': outputs}


def may_research(fields, shared):
    job = shared.get('job') or {}
    thin_context = len(job.get('jobDescription', '').strip()) < 160
    prompts = ['\n'.join(field.get(key, '') for key in ('question', 'description')) for field in fields]
    return any(RESEARCH_REQUESTED.search(prompt) or (thin_context and RESEARCH.search(prompt)) for prompt in prompts)
