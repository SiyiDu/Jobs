"""Private answer cache, isolated by Profile, revisions and request context."""
import hashlib
import json
import re
import time

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

def form_evidence(document, context):
    """Bind all model responses, including cross-job answers, to the instructions they saw."""
    if not document:
        return digest([None, context])
    # DOM field ids are per-document handles. Use the surrounding prose and the
    # ordered field evidence, which includes the actual offered choices and answers.
    prose = re.sub(r'\[field:[^\]\n]+\]', '[field]', document['text'])
    fields = [{key: value for key, value in field.items() if key != 'fieldId'}
              for field in document['fields']]
    return digest([document['title'], ' '.join(prose.split()), fields, document['truncated'], context])


TABLE = 'CREATE TABLE IF NOT EXISTS simple_answer_cache(key TEXT PRIMARY KEY,answer TEXT NOT NULL,created REAL NOT NULL)'


def initialize(store):
    with store.connect() as c:
        c.execute(TABLE)


class AnswerCache:
    """Reads never wait for a writer. A batch's new entries are written together."""
    def __init__(self, store, namespace):
        self.store, self.namespace = store, namespace

    def key(self, field, job, memory_revision):
        shape = {k:v for k,v in field.items() if k not in {'fieldId','options'}}
        shape['options'] = [o['label'] for o in field['options']]
        return digest([self.namespace, memory_revision, shape, job])

    def _read(self, c, field, job, memory_revision):
        for key in (self.key(field, job, memory_revision), self.key(field, None, memory_revision)):
            row = c.execute('SELECT answer FROM simple_answer_cache WHERE key=?', (key,)).fetchone()
            if not row: continue
            answer = json.loads(row['answer'])
            if field['options']:
                labels = answer.pop('choiceLabels', None)
                if not isinstance(labels, list) or not labels: continue
                values = []
                for label in labels:
                    matches = [o['value'] for o in field['options'] if o['label'] == label]
                    if len(matches) != 1: break
                    values.append(matches[0])
                else:
                    answer['value'] = values if field['type']=='select-multiple' else values[0]
                    return answer | {'fieldId':field['fieldId']}
            else: return answer | {'fieldId':field['fieldId']}

    def get(self, field, job, memory_revision):
        return self.lookup([(field, job, memory_revision)]).get(field['fieldId'])

    def lookup(self, items):
        """{fieldId: cached answer} for [(field, job, memory_revision)], from one read."""
        found = {}
        with self.store.connect(read_only=True) as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='simple_answer_cache'").fetchone(): return found
            for field, job, memory_revision in items:
                answer = self._read(c, field, job, memory_revision)
                if answer: found[field['fieldId']] = answer
        return found

    def entry(self, field, job, answer, memory_revision):
        """(key, stored answer) for a cacheable answer, else None."""
        if answer['kind'] == 'unknown': return None
        stored = {k:v for k,v in answer.items() if k not in {'binding','fieldId'}}
        if field['options']:
            values = answer['value'] if isinstance(answer['value'],list) else [answer['value']]
            labels = [o['label'] for o in field['options'] if o['value'] in values]
            if len(labels)!=len(values) or any(sum(o['label']==label for o in field['options'])!=1 for label in labels): return None
            stored['choiceLabels'] = labels
            stored.pop('value')
        key = self.key(field,job if answer.get('jobSpecific',True) else None,memory_revision)
        return key, json.dumps(stored,ensure_ascii=False)

    def store_entries(self, entries):
        entries = [entry for entry in entries if entry]
        if not entries: return
        now = time.time()
        with self.store.connect(True) as c:
            c.execute(TABLE)
            c.executemany('INSERT OR REPLACE INTO simple_answer_cache VALUES(?,?,?)',[(key,answer,now) for key,answer in entries])

    def put(self, field, job, answer, memory_revision):
        self.store_entries([self.entry(field, job, answer, memory_revision)])
