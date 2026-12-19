"""Record explicit owner answers in the same versioned store used by the extension."""
import hashlib
import json
import copy
import re
from collections import Counter
from datetime import datetime, timezone

from .answer_context import question_qualifiers, company_key, normalized, request_context, reuse_status
from .management import Management
from .profiles import Profiles, ProfileConflict

VIA = ('page', 'generated', 'review', 'owner-message', 'website')


class SavedAnswerRejected(ValueError):
    """A reason the owner can act on, shown to them alone."""


RIVAL_PLACE = {'job': '本岗位', 'company': '本公司', 'global': '所有公司'}


def excerpt(row, limit=60):
    text = ' '.join(str(row.get('response', '')).split())
    return text if len(text) <= limit else text[:limit] + '…'


def source(row):
    """How the answer was given; rows saved before `via` existed derive it."""
    if row.get('via') in VIA:
        return row['via']
    if str(row.get('key', '')).startswith('owner:') or row.get('sourceReference'):
        return 'owner-message'
    origin = row.get('origin')
    return 'page' if origin == 'person' else 'agent' if origin in {'agent', 'page-tool'} else 'legacy'


def job_titles(store, keys):
    """Title and company of the jobs saved answers came from, where Jobs knows them."""
    keys = sorted({k for k in keys if k})
    if not keys:
        return {}
    found = {}
    with store.connect(read_only=True) as c:
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}
        selected = json.dumps(keys)
        if 'applications' in tables and 'job_key' in {r[1] for r in c.execute('PRAGMA table_info(applications)')}:
            for row in c.execute('''SELECT job_key,record FROM applications WHERE job_key IN (SELECT value FROM json_each(?))
                    AND record IS NOT NULL AND deleted=0 ORDER BY updated DESC''', (selected,)):
                record = json.loads(row['record'])
                found.setdefault(row['job_key'], {'title': record.get('jobTitle', ''), 'company': record.get('companyName', ''),
                                                  'url': record.get('jobLink', '')})
        if {'jobs', 'observations'} <= tables and 'job_key' in {r[1] for r in c.execute('PRAGMA table_info(jobs)')}:
            for row in c.execute('''SELECT j.job_key,o.payload FROM jobs j JOIN observations o ON o.job_id=j.id
                    WHERE j.job_key IN (SELECT value FROM json_each(?)) ORDER BY o.last_seen DESC''', (selected,)):
                payload = json.loads(row['payload'])
                found.setdefault(row['job_key'], {'title': payload.get('title', ''), 'company': payload.get('company', ''),
                                                  'url': payload.get('apply_url', '')})
    return found


class ProfileAnswers:
    def __init__(self, store):
        self.store = store
        self.management = Management(store)

    def agent_read(self, profile_id=None):
        """Read-only facts; no credential-store access or binary attachment payloads."""
        from .profile_contract import VERSION
        profiles = Profiles(self.store)
        if profile_id:
            from .answer_defaults import default_categories
            value = profiles.get(profile_id, include_attachment=False)
            return {**value, 'answer_policy': default_categories(value['profile']),
                    'saved_answers': self.read(profile_id)}
        return {'schema_version': VERSION, 'profiles': profiles.list()}

    def read(self, profile_id):
        key = 'jobsResponses:' + Profiles.identifier(profile_id)
        return self.management.snapshot(include_applications=False, keys=[key]).get(key, {'value': [], 'revision': 0})

    def update_facts(self, profile_id, expected_last_sync, changes):
        """Explicit corrections of structured facts use the real Profile, not an answer overlay."""
        profiles = Profiles(self.store)
        current = profiles.get(profile_id)
        if current['last_sync'] != expected_last_sync:
            raise ProfileConflict('Profile 已改变，请重新读取；未覆盖其他修改')
        if not isinstance(changes, list) or not 1 <= len(changes) <= 100:
            raise ValueError('Provide explicit fact changes')
        value = copy.deepcopy(current['profile'])
        from .profile_contract import SCHEMA
        for change in changes:
            if not isinstance(change, dict) or set(change) != {'path', 'value'}:
                raise ValueError('Each fact change needs path and value')
            path = change['path']
            if not isinstance(path, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*', path):
                raise ValueError('Invalid Profile fact path')
            parts = path.split('.')
            if parts[0] not in SCHEMA['properties'] or parts[0] in {'profileName', 'resumeData', 'transcriptData'}:
                raise ValueError('Only Profile facts can be changed through this tool')
            value.setdefault(parts[0], [] if SCHEMA['properties'][parts[0]]['type'] == 'array' else {})
            parent = value
            try:
                for part in parts[:-1]:
                    parent = parent[int(part)] if isinstance(parent, list) else parent[part]
                if isinstance(parent, list):
                    parent[int(parts[-1])] = change['value']
                elif isinstance(parent, dict):
                    parent[parts[-1]] = change['value']
                else:
                    raise ValueError('Invalid Profile fact path')
            except (KeyError, IndexError, TypeError, ValueError):
                raise ValueError('Profile path does not identify an existing record') from None
        return profiles.save(value, profile_id=profile_id, expected_sync=expected_last_sync)

    def record(self, profile_id, expected_revision, answers, source_reference, job_url='', country=''):
        Profiles(self.store).get(profile_id, include_attachment=False)
        if not isinstance(source_reference, str) or not 1 <= len(source_reference.strip()) <= 500:
            raise ValueError('An explicit owner-message reference is required')
        if not isinstance(answers, list) or not 1 <= len(answers) <= 100:
            raise ValueError('Provide only the answers the owner supplied')
        context = request_context({'jobUrl': job_url, 'jobCountry': country})
        checked = []
        for answer in answers:
            if not isinstance(answer, dict) or set(answer) - {'question', 'response', 'scope', 'replaces'}:
                raise ValueError('Invalid owner answer')
            if any(not isinstance(answer.get(k), str) or not answer[k].strip() or len(answer[k]) > 20000 for k in ('question', 'response')):
                raise ValueError('Question and explicit response are required')
            scope = answer.get('scope')
            if scope not in {'global', 'company', 'job'}:
                raise ValueError('An explicit answer scope is required')
            if scope == 'company' and not context['companyKey'] or scope == 'job' and not context['jobKey']:
                raise ValueError('This answer needs a known application context')
            replaces = answer.get('replaces', [])
            if not isinstance(replaces, list) or any(not isinstance(k, str) for k in replaces):
                raise ValueError('Invalid replacement keys')
            identity = json.dumps([profile_id, source_reference, answer, context], sort_keys=True, ensure_ascii=False)
            checked.append({**answer, 'key': 'owner:' + hashlib.sha256(identity.encode()).hexdigest()[:24],
                            'origin': 'person', 'via': 'owner-message', 'sourceReference': source_reference,
                            **({'jobKey': context['jobKey']} if context['jobKey'] else {}),
                            'context': {**context, 'capturedAt': datetime.now(timezone.utc).isoformat()}})
        current = self.read(profile_id)
        by_key = {r.get('key'): r for r in current['value'] if isinstance(r, dict)}
        # A retry after a lost response is a read, not another fact or revision.
        if all(row['key'] in by_key for row in checked):
            return current
        if type(expected_revision) is not int or expected_revision != current['revision']:
            raise ProfileConflict('保存回答已改变，请重新读取；尚未覆盖任何回答')
        replacements = {key for row in checked for key in row.pop('replaces', [])}
        if not replacements <= by_key.keys():
            raise ProfileConflict('被更正的回答已改变，请重新读取')
        rows = [row for row in current['value'] if row.get('key') not in replacements]
        rows.extend(row for row in checked if row['key'] not in by_key)
        key = 'jobsResponses:' + profile_id
        self.management.write([{'key': key, 'revision': current['revision'], 'value': rows}], return_snapshot=False)
        return self.read(profile_id)

    def listing(self, profile_id):
        """答过的题 for the website: each row with its scope, source, job and why it
        would not be reused directly now, judged by the answer service's own rules."""
        pid = Profiles.identifier(profile_id)
        profiles = Profiles(self.store)
        current = profiles.get(pid, include_attachment=False)
        since = profiles.answer_version(pid, current['last_sync'], current['profile'])['since']
        document = self.read(pid)
        rows = [row for row in document['value'] if isinstance(row, dict)]
        key_counts = Counter(row['key'] for row in rows if isinstance(row.get('key'), str))
        jobs = []
        for row in rows:
            context = row.get('context') if isinstance(row.get('context'), dict) else {}
            job = context.get('jobKey') or row.get('jobKey') or ''
            jobs.append(job if isinstance(job, str) else '')
        titles = job_titles(self.store, jobs)
        result = []
        for row, job in zip(rows, jobs):
            context = row.get('context') if isinstance(row.get('context'), dict) else {}
            def text(name):
                return row.get(name) if isinstance(row.get(name), str) else ''
            result.append({
                'key': text('key'), 'editable': bool(text('key')) and key_counts[row['key']] == 1,
                'question': text('question'), 'response': text('response'),
                **{name: row[name] for name in ('keywords', 'options') if isinstance(row.get(name), list)},
                **{name: row[name] for name in ('questionZh', 'answerZh') if isinstance(row.get(name), str)},
                'scope': row.get('scope') if row.get('scope') in {'job', 'company', 'global'} else None,
                'origin': text('origin') or 'legacy', 'via': source(row),
                'capturedAt': context.get('capturedAt') if isinstance(context.get('capturedAt'), str) else '',
                'jobKey': job, 'companyKey': company_key(job) or '',
                'country': context.get('country') if isinstance(context.get('country'), str) else '',
                'job': titles.get(job), 'reuse': reuse_status(row, since)})
        return {'revision': document['revision'], 'answerSince': since, 'rows': result}

    def _locate(self, profile_id, key, expected_revision):
        pid = Profiles.identifier(profile_id)
        Profiles(self.store).get(pid, include_attachment=False)
        current = self.read(pid)
        if type(expected_revision) is not int or expected_revision != current['revision']:
            raise ProfileConflict('答过的题已在别处更新，请刷新后再改')
        found = [i for i, row in enumerate(current['value']) if isinstance(row, dict) and row.get('key') == key]
        if not found:
            raise KeyError('Saved answer not found')
        if len(found) > 1:
            raise ProfileConflict('这道题有重复记录，请刷新后再改')
        return pid, current, found[0]

    def _write(self, pid, current, rows):
        self.management.write([{'key': 'jobsResponses:' + pid, 'revision': current['revision'], 'value': rows}],
                              return_snapshot=False)
        return self.listing(pid)

    def edit(self, profile_id, key, expected_revision, *, response=None, scope=None):
        """Saving the answer on the website (修改回答, also unchanged) is a person
        confirmation: origin person, captured now. A scope change alone only
        changes how far the answer reaches; its origin and confirmation time stay."""
        if response is None and scope is None:
            raise SavedAnswerRejected('没有要保存的修改')
        if response is not None and (not isinstance(response, str) or not response.strip() or len(response) > 20000):
            raise SavedAnswerRejected('请填写回答')
        if scope is not None and scope not in {'job', 'company', 'global'}:
            raise SavedAnswerRejected('请选择适用范围')
        pid, current, index = self._locate(profile_id, key, expected_revision)
        rows = copy.deepcopy(current['value'])
        row = rows[index]
        context = row.get('context') if isinstance(row.get('context'), dict) else {}
        job = context.get('jobKey') or row.get('jobKey') or ''
        job = job if isinstance(job, str) else ''
        target = scope or row.get('scope') or 'job'
        if target == 'company' and not company_key(job):
            raise SavedAnswerRejected('认不出这道题来自哪家公司，不能设为本公司')
        if target == 'job' and not job:
            raise SavedAnswerRejected('这道题没有记录岗位，不能设为仅本岗位')
        if response is not None and response.strip() != row.get('response'):
            row['response'] = response.strip()
            row.pop('answerZh', None)  # The old explanation described the old answer.
        if target != (row.get('scope') or 'job'):
            rival = self._rival(rows, index, target, job)
            if rival is not None:
                # A scope change keeps the confirmation time, so a newer answer
                # already holding that scope would keep winning (job, company,
                # global; newest within one). The person settles which one holds.
                raise SavedAnswerRejected(f'{RIVAL_PLACE[target]}已有另一个回答：{excerpt(rival)}，请先修改或删除它')
        country, captured = context.get('country'), context.get('capturedAt')
        reached = {'jobKey': job, 'companyKey': company_key(job) or '',
                   'country': country if isinstance(country, str) else ''}
        if response is not None:
            row.update(origin='person', via='website')
            reached['capturedAt'] = datetime.now(timezone.utc).isoformat()
        elif isinstance(captured, str) and captured:
            reached['capturedAt'] = captured
        row.update(scope=target, context=reached)
        if job:
            row['jobKey'] = job
        return self._write(pid, current, rows)

    @staticmethod
    def _rival(rows, index, target, job):
        """Another person answer to the same question that already reaches what
        `target` would: any global answer, the same company's or the same job's."""
        row = rows[index]
        question = row.get('question')
        if not isinstance(question, str):
            return None
        reach = lambda key: key if target == 'job' else company_key(key) if target == 'company' else ''
        own = reach(job)
        for i, other in enumerate(rows):
            if i == index or not isinstance(other, dict) or other.get('origin') != 'person':
                continue
            if (other.get('scope') or 'job') != target or not isinstance(other.get('question'), str):
                continue
            if question_qualifiers(other) != question_qualifiers(row): continue
            if normalized(other['question']) != normalized(question) or other.get('response') == row.get('response'):
                continue
            captured = other.get('context') if isinstance(other.get('context'), dict) else {}
            theirs = captured.get('jobKey') or other.get('jobKey') or ''
            if reach(theirs if isinstance(theirs, str) else '') == own:
                return other
        return None

    def delete(self, profile_id, key, expected_revision):
        pid, current, index = self._locate(profile_id, key, expected_revision)
        return self._write(pid, current, [row for i, row in enumerate(current['value']) if i != index])
