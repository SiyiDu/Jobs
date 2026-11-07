"""Record explicit owner answers in the same versioned store used by the extension."""
import hashlib
import json
import copy
import re
from datetime import datetime, timezone

from .answer_context import request_context
from .management import Management
from .profiles import Profiles, ProfileConflict


class ProfileAnswers:
    def __init__(self, store):
        self.store = store
        self.management = Management(store)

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
            if parts[0] not in SCHEMA['properties'] or parts[0] in {'profileName', 'resumeData'}:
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
                            'origin': 'person', 'sourceReference': source_reference,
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
