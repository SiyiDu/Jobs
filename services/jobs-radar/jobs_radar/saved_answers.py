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

    def read(self, previous=None):
        with self.store.connect(read_only=True) as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='management_documents'").fetchone(): return 0, []
            row = c.execute('SELECT revision, CASE WHEN revision IS NOT ? THEN value END FROM management_documents WHERE key=?',
                            (previous, self.key)).fetchone()
        return (row[0], json.loads(row[1]) if row[1] is not None else []) if row else (0, [])

    @staticmethod
    def _questions(rows):
        questions = {}
        for row in rows:
            if isinstance(row, dict) and row.get('origin') == 'person' and isinstance(row.get('question'), str):
                questions.setdefault(normalized(row['question']), []).append(row)
        return questions

    def matches(self, fields, rows=None):
        questions = self._questions(self.rows if rows is None else rows)
        return {f['fieldId']: self.exact(f, with_capture=True, questions=questions) for f in fields}

    def fingerprints(self, matches, rows=None):
        """Only a cache lookup or an intervening edit needs the applicable content."""
        rows = self.rows if rows is None else rows
        content = applicable_content(context_records(rows, self.key, self.context, self.since))
        unmatched = digest([content, None])
        fingerprints = {}
        for fid, match in matches.items():
            # Re-confirming a current answer leaves its cache and in-flight batch valid.
            if match and not match['stale']:
                match = {k:v for k,v in match.items() if k != 'capturedAt'}
            fingerprints[fid] = digest([content, match]) if match else unmatched
        return fingerprints

    def outdated(self, fields, exact, before):
        """Recheck a changed document without replacing the batch's original snapshot."""
        revision, rows = self.read(self.revision)
        if revision == self.revision: return []
        before = before or self.fingerprints(exact)
        after = self.fingerprints(self.matches(fields, rows), rows)
        return [fid for fid in before if after[fid] != before[fid]]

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

    def exact(self, field, *, with_capture=False, questions=None):
        """The most specific, then newest, applicable person answer to this exact question.
        `stale` marks one confirmed before the Profile's answer content last changed."""
        if questions is None: questions = self._questions(self.rows)
        matches = []
        qualifiers = question_qualifiers(field)
        for row in questions.get(normalized(field['question']), ()):
            if question_qualifiers(row) != qualifiers: continue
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
