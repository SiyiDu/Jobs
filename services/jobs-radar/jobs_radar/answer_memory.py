"""Saved facts retain provenance and scope; exact reuse and model context are separate."""
import json
from .answer_context import normalized, context_records, applicable_content
# Retained interface for the legacy engine and its tests; the shared code lives in answer_context.
from .answer_context import applies, company_key, request_context  # noqa: F401


class AnswerMemory:
    def __init__(self, store, profile_id, fields, context):
        self.store, self.key = store, 'jobsResponses:' + profile_id
        self.fields, self.context = fields, context
        self.revision, rows = self.read()
        self.records = self.context_records(rows)
        self.references = {r["savedResponse"]: r for r in self.records if r["applicable"]}
        self.by_field = self.select(rows)

    def context_records(self, rows):
        return context_records(rows, self.key, self.context)

    def select(self, rows):
        records = self.context_records(rows)
        return {field['fieldId']: {row['savedResponse']: row for row in records
                if row['origin'] == 'person' and row['applicable']
                and normalized(row['question']) == normalized(field['question'])}
                for field in self.fields}

    def read(self):
        with self.store.connect() as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='management_documents'").fetchone():
                return 0, []
            row = c.execute('SELECT value,revision FROM management_documents WHERE key=?', (self.key,)).fetchone()
        return (row['revision'], json.loads(row['value'])) if row else (0, [])

    def current(self):
        revision, rows = self.read()
        # Every tab saves into one document. Only answers that apply to this
        # job (job, company or global scope) can change this batch; saves for
        # other jobs or companies must not retire it.
        return revision == self.revision or applicable_content(self.context_records(rows)) == applicable_content(self.records)

    def prompt(self):
        return self.records
