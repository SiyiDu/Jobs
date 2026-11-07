"""Profile-scoped exact reuse and labelled retrieval of historical answers."""
import json
from datetime import datetime, timezone
from .answer_cache import digest
from .answer_context import context_records, applicable_content, applies, normalized, request_context as request_context
from .answer_context import company_key as company_key  # Retained flow-comparison interface.

def timestamp(value):
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return stamp.timestamp() if stamp.tzinfo else None
    except (ValueError, TypeError, AttributeError): return None

class SavedAnswers:
    def __init__(self, store, pid, version, context):
        self.store, self.key, self.context = store, 'jobsResponses:' + pid, context
        self.profile_time = timestamp(version)
        self.revision, self.rows = self.read()

    def read(self):
        with self.store.connect() as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='management_documents'").fetchone(): return 0, []
            row = c.execute('SELECT value,revision FROM management_documents WHERE key=?', (self.key,)).fetchone()
        return (row['revision'], json.loads(row['value'])) if row else (0, [])

    def fingerprint(self, field):
        # The model sees every saved answer, but only applicable content and the
        # exact match can decide this field. Saves for other jobs or companies,
        # reordering and re-confirmation keep both in-flight batches and the cache.
        return digest([applicable_content(context_records(self.rows, self.key, self.context)), self.exact(field)])

    def current(self, field):
        revision, rows = self.read()
        if revision == self.revision: return True
        snapshot = self.rows
        before = self.fingerprint(field)
        try:
            self.rows = rows
            return self.fingerprint(field) == before
        finally:
            self.rows = snapshot

    def candidates(self, field=None):
        return [{**row, 'answer': row['response']} for row in context_records(self.rows, self.key, self.context)]

    def exact(self, field):
        matches = []
        for row in self.rows:
            if not isinstance(row, dict) or row.get('origin') != 'person': continue
            if not isinstance(row.get('question'), str) or normalized(row['question']) != normalized(field['question']): continue
            context = row.get('context') if isinstance(row.get('context'), dict) else {}; captured = timestamp(context.get('capturedAt'))
            if not captured or not self.profile_time or captured <= self.profile_time or captured > datetime.now(timezone.utc).timestamp() + 300: continue
            if not applies(row, self.context): continue
            options = field['options']; value = row.get('response')
            if options:
                captured_options = row.get('options')
                if not isinstance(captured_options, list): continue
                labels = [o.get('label') if isinstance(o, dict) else o for o in captured_options]
                if labels != [o['label'] for o in options]: continue
                choices = [o['value'] for o in options if value in (o['label'], o['value'])]
                if len(choices) != 1: continue
                value = [choices[0]] if field['type'] == 'select-multiple' else choices[0]
            if field['type'] in {'checkbox', 'custom-checkbox'}:
                if value not in ('true', 'false', 'Yes', 'No'): continue
                value = value in ('true', 'Yes')
            if isinstance(value, (str, list, bool)) and value != '':
                matches.append((captured, {'value':value, **{k:row[k] for k in ('questionZh','answerZh') if isinstance(row.get(k),str)}}))
        return max(matches, key=lambda row: row[0])[1] if matches else None
