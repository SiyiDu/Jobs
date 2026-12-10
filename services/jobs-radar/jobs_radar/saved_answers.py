"""Profile-scoped exact reuse and labelled retrieval of historical answers."""
import json
from .answer_cache import digest
from .answer_context import question_qualifiers, context_records, applicable_content, applies, captured_time, normalized, request_context as request_context
from .answer_context import moment as timestamp
from .answer_context import company_key as company_key  # Read by the corpus replay tool.

# The most specific applicable answer wins: a company exception beats a later
# global answer, a job exception beats both.
SPECIFICITY = {'job': 2, 'company': 1, 'global': 0}

class SavedAnswers:
    def __init__(self, store, pid, version, context, since=None):
        self.store, self.key, self.context = store, 'jobsResponses:' + pid, context
        if since is None:
            from .profiles import Profiles
            since = Profiles(store).answer_version(pid, version)['since']
        # Answers confirmed before the Profile's answer content last changed are stale.
        self.since = since
        self.profile_time = timestamp(since)
        self.revision, self.rows = self.read()

    def read(self):
        with self.store.connect(read_only=True) as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='management_documents'").fetchone(): return 0, []
            row = c.execute('SELECT value,revision FROM management_documents WHERE key=?', (self.key,)).fetchone()
        return (row['revision'], json.loads(row['value'])) if row else (0, [])

    def fingerprint(self, field):
        # The model sees related saved answers, but only applicable content and
        # the exact match can decide this field. Saves for other jobs or companies,
        # reordering and re-confirmation keep both in-flight batches and the cache.
        exact = self.exact(field, with_capture=True)
        if exact and not exact['stale']:
            exact.pop('capturedAt')
        return digest([applicable_content(context_records(self.rows, self.key, self.context, self.since)), exact])

    def current(self, field):
        return not self.outdated([field])

    def outdated(self, fields):
        """The fields whose applicable saved answers changed since this was read, from one read."""
        revision, rows = self.read()
        if revision == self.revision: return []
        snapshot = self.rows
        before = {field['fieldId']: self.fingerprint(field) for field in fields}
        try:
            self.rows = rows
            return [field['fieldId'] for field in fields if self.fingerprint(field) != before[field['fieldId']]]
        finally:
            self.rows = snapshot

    def candidates(self, fields=None, kinds=None):
        """Saved answers the answer service reads for these fields: those given
        at this company, and those to the same question or to a question of the
        same recognized type elsewhere. `kinds` maps a normalized question to
        the types it was recognized as. Without fields, every saved answer.
        Exact reuse does not depend on this."""
        if fields is None:
            return [{**row, 'answer': row['response']} for row in context_records(self.rows, self.key, self.context, self.since)]
        kinds = kinds or {}
        company = self.context.get('companyKey')
        questions = {normalized(field['question']) for field in fields}
        wanted = set().union(*(kinds.get(question, set()) for question in questions))
        def related(row):
            if not isinstance(row, dict): return False
            captured = row.get('context') if isinstance(row.get('context'), dict) else {}
            key = captured.get('jobKey') or row.get('jobKey') or ''
            if company and (captured.get('companyKey') or company_key(key)) == company: return True
            question = row.get('question') or row.get('key')
            if not isinstance(question, str): return False
            return normalized(question) in questions or bool(kinds.get(normalized(question), set()) & wanted)
        rows = [row for row in self.rows if related(row)]
        return [{**row, 'answer': row['response']} for row in context_records(rows, self.key, self.context, self.since)]

    def exact(self, field, *, with_capture=False):
        """The most specific, then newest, applicable person answer to this exact question.
        `stale` marks one confirmed before the Profile's answer content last changed."""
        matches = []
        for row in self.rows:
            if not isinstance(row, dict) or row.get('origin') != 'person': continue
            if not isinstance(row.get('question'), str) or normalized(row['question']) != normalized(field['question']): continue
            if question_qualifiers(row) != question_qualifiers(field): continue
            captured = captured_time(row)
            if captured is None or not applies(row, self.context): continue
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
                stale = not self.profile_time or captured <= self.profile_time
                matches.append(((SPECIFICITY[row.get('scope', 'job')], captured), {'value':value, 'stale':stale,
                    **({'capturedAt': captured} if with_capture else {}),
                    **({'savedKey':row['key']} if isinstance(row.get('key'),str) else {}),
                    **{k:row[k] for k in ('questionZh','answerZh') if isinstance(row.get(k),str)}}))
        return max(matches, key=lambda row: row[0])[1] if matches else None
