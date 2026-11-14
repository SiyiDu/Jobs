"""Private management documents. Explicit keys, optimistic writes and revision history.

The existing Jobs application ledger is NOT replaced by an imported extension list.
Application records project their submitted state onto matching existing jobs.
"""
import json
import hashlib
import re
from .profiles import MAX_CHOICES, ProfileConflict, Profiles
from . import management_history


TAG_OF_KIND = {'newgrad': 'newgrad', 'intern': 'internship'}


class Management:
    # jobsKindProfiles is the compatibility projection of the Profile tag
    # defaults (profiles.normalize_tags); jobsProfileChoices maps a job to the
    # Profile chosen for it. Client allowlists: management-model.js, document-store.js,
    # management-sync.js and the website's model.ts/store.ts (parity test).
    KEYS = {'settings', 'jobsKindProfiles', 'jobsProfileChoices'}

    def __init__(self, store):
        self.store = store
        with store.connect() as c:
            c.executescript('''
              CREATE TABLE IF NOT EXISTS management_documents(key TEXT PRIMARY KEY,value TEXT NOT NULL,revision INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS management_revisions(key TEXT,revision INTEGER,value TEXT NOT NULL,created REAL,PRIMARY KEY(key,revision));
            ''')
            management_history.initialize(c)
        # Profile tags (and their one-time migration from jobsKindProfiles) exist
        # before any document write is validated against them.
        Profiles(store)

    @classmethod
    def valid_key(cls, key):
        if key in cls.KEYS:
            return True
        if isinstance(key, str) and key.startswith('jobsResponses:'):
            try:
                Profiles.identifier(key.split(':', 1)[1])
                return True
            except ValueError:
                pass
        return False

    def validate(self, key, value):
        if not self.valid_key(key):
            raise ValueError('Unsupported management data')
        raw = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
        if len(raw.encode()) > 12*1024*1024:
            raise ValueError('Management document too large')
        def inspect(item):
            if isinstance(item, dict):
                if any(k.lower() in {'password', 'accountpassword', 'token', 'api_key', 'apikey', 'profiletoken'} for k in item):
                    raise ValueError('Credentials must remain on this browser')
                for v in item.values(): inspect(v)
            elif isinstance(item, list):
                for v in item: inspect(v)
        inspect(value)
        if key.startswith('jobsResponses:'):
            if not isinstance(value, list): raise ValueError('Expected a list')
        if key.startswith('jobsResponses:'):
            from .saved_responses import normalize_list
            with self.store.connect() as c:
                previous = c.execute('SELECT value FROM management_documents WHERE key=?', (key,)).fetchone()
            value = normalize_list(value, json.loads(previous['value']) if previous else [])
            raw = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
        if key in {'settings','jobsKindProfiles','jobsProfileChoices'} and not isinstance(value,dict):
            raise ValueError('Expected an object')
        if key == 'jobsKindProfiles':
            if set(value)-{'intern','newgrad'}: raise ValueError('Invalid job kind')
            if len(value) == 2 and len(set(value.values())) == 1: raise ValueError('A Profile has one job kind')
            for kind, pid in value.items():
                Profiles.identifier(pid)
                with self.store.connect() as c:
                    if not c.execute('SELECT 1 FROM owner_profiles WHERE id=? AND deleted=0',(pid,)).fetchone(): raise ValueError('Profile unavailable')
                    tag = c.execute('SELECT tag FROM profile_tags WHERE id=?',(pid,)).fetchone()
                    # A write from an older client sets that kind's default; it never
                    # moves a Profile that carries the other tag.
                    if tag and tag['tag'] not in {None, TAG_OF_KIND[kind]}: raise ValueError('Profile has the other job kind')
        if key == 'jobsProfileChoices':
            if len(value) > MAX_CHOICES: raise ValueError('Too many Profile choices')
            # A key names a job and the pool it was chosen in ("<job>:newgrad",
            # "<job>:internship"); a bare job id is the older one-slot form.
            for job_id, pid in value.items():
                if not re.fullmatch(r'[a-f0-9]{24}(?::(?:newgrad|internship))?', job_id) or not isinstance(pid, str):
                    raise ValueError('Invalid Profile choice')
            # Whether each names a live Profile is checked in the write's own
            # transaction (_live_choices).
        return raw

    @staticmethod
    def _live_choices(c, raw, old):
        """The choices to store, read in the write's transaction. A choice already
        stored whose Profile was deleted since (concurrently, or by an older image
        that does not know choices) is dropped instead of refusing every later
        choice; a new or changed choice must name a live Profile."""
        live = {r['id'] for r in c.execute('SELECT id FROM owner_profiles WHERE deleted=0')}
        tags = {r['id']: r['tag'] for r in c.execute('SELECT id,tag FROM profile_tags')} if c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='profile_tags'").fetchone() else {}
        stored = json.loads(old['value']) if old else {}
        stored = stored if isinstance(stored, dict) else {}
        kept = {}
        for job_id, pid in json.loads(raw).items():
            pool = job_id.partition(':')[2]
            if stored.get(job_id) == pid and (pid not in live or (pool and tags.get(pid) != pool)):
                continue  # Deleted or retagged since; that pool falls back to its default.
            if pid not in live or (pool and tags.get(pid) != pool):
                raise ValueError('Invalid Profile choice')
            kept[job_id] = pid
        return json.dumps(kept, ensure_ascii=False, sort_keys=True, allow_nan=False)

    def snapshot(self, *, include_applications=True, keys=None, revisions=None):
        if keys is not None and (not isinstance(keys, list) or any(not self.valid_key(k) for k in keys)):
            raise ValueError('Invalid management keys')
        if revisions is not None and (not isinstance(revisions, dict) or any(not self.valid_key(k) or type(v) is not int or v < 0 for k,v in revisions.items())):
            raise ValueError('Invalid management revisions')
        with self.store.connect() as c:
            c.execute('BEGIN')
            clauses, params = [], []
            if keys is not None:
                clauses.append('key IN (SELECT value FROM json_each(?))'); params.append(json.dumps(keys))
            if revisions:
                clauses.append('NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE r.key=management_documents.key AND r.value=revision)')
                params.append(json.dumps(revisions))
            selection = ' WHERE '+' AND '.join(clauses) if clauses else ''
            result={r['key']: {'value': json.loads(r['value']), 'revision': r['revision']}
                    for r in c.execute('SELECT * FROM management_documents'+selection, params) if self.valid_key(r['key'])}
            if not include_applications:
                return result
            from .application_progress import pending_reviews, project_display
            from .application_records import read
            result['appliedList']={'value':project_display(c,read(c)),'revision':0}
            from .recruiting import authorized_mailbox, email_url
            try: mailbox = authorized_mailbox(c, required=False)
            except ValueError: mailbox = None
            pending=pending_reviews(c)
            for item in pending: item['email_url'] = email_url(item.get('message_id',''), mailbox)
            if pending: result['applicationProgressReview']={'value':pending,'revision':0}
            return result

    @staticmethod
    def _contexts(key, value):
        containers = [('', value)] if key == 'settings' else [(str(i), item) for i, item in enumerate(value or [])] if key == 'configList' else []
        result = {}
        for index, container in containers:
            if not isinstance(container, dict): continue
            premium = container.get('premiumSettings')
            if isinstance(premium, dict) and premium.get('responseContext'):
                result[('/' + index if index else '') + '/premiumSettings/responseContext'] = premium['responseContext']
        return result

    @staticmethod
    def _context_hash(value):
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()

    def write(self, changes, *, context_removals=None, return_snapshot=True, include_applications=True):
        if not isinstance(changes,list) or len(changes)>120: raise ValueError('Invalid changes')
        checked=[]
        for item in changes:
            if not isinstance(item,dict) or type(item.get('revision')) is not int or item['revision']<0: raise ValueError('Invalid revision')
            checked.append((item['key'], self.validate(item['key'],item.get('value')), item['revision']))
        if len({k for k,_,_ in checked})!=len(checked): raise ValueError('Duplicate keys')
        if context_removals is not None and (not isinstance(context_removals, dict) or set(context_removals) - {k for k, _, _ in checked}):
            raise ValueError('Invalid context migration')
        with self.store.connect(True) as c:
            # Check the entire batch before writing anything.
            for index,(key,raw,rev) in enumerate(checked):
                old=c.execute('SELECT * FROM management_documents WHERE key=?',(key,)).fetchone()
                if key == 'jobsProfileChoices':
                    raw = self._live_choices(c, raw, old)
                    checked[index] = (key, raw, rev)
                before = self._contexts(key, json.loads(old['value']) if old else None)
                after = self._contexts(key, json.loads(raw))
                removals = (context_removals or {}).get(key, {})
                if not isinstance(removals, dict): raise ValueError('Invalid context migration')
                for path, digest in removals.items():
                    if path not in before or path in after or self._context_hash(before[path]) != digest:
                        raise ProfileConflict('旧补充说明发生变化，请重新核对迁移')
                if {path: value for path, value in before.items() if path not in removals} != after:
                    raise ProfileConflict('旧补充说明需要先完成资料迁移，当前设置未保存')
                if old and old['value']==raw: continue
                if (old['revision'] if old else 0)!=rev:
                    raise ProfileConflict('内容已在另一处修改；当前修改已保留，请刷新同步后重试')
            for key,raw,rev in checked:
                old=c.execute('SELECT * FROM management_documents WHERE key=?',(key,)).fetchone()
                if old and old['value']==raw: continue
                if key == 'jobsKindProfiles':
                    # Applied as the tags' defaults; the stored document is then
                    # rewritten from them, so it never disagrees with the Profiles.
                    from .profiles import _set_tag, normalize_tags
                    for kind, pid in json.loads(raw).items():
                        _set_tag(c, pid, TAG_OF_KIND[kind], True)
                    normalize_tags(c)
                    continue
                if old:
                    management_history.save(c,key,old['revision'],old['value'])
                c.execute('INSERT INTO management_documents VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=excluded.revision',(key,raw,rev+1))
        return self.snapshot(include_applications=include_applications) if return_snapshot else {'written': [key for key, _, _ in checked]}

    def history(self, key):
        if not self.valid_key(key): raise ValueError('Invalid management key')
        with self.store.connect(read_only=True) as c:
            return [{'revision':r['revision'],'created':r['created'],'value':management_history.unpack(c,r['value'])}
                    for r in c.execute('SELECT * FROM management_revisions WHERE key=? ORDER BY revision', (key,))]

    def compact_history(self, limit=100, after=None):
        with self.store.connect(True) as c:
            return management_history.compact(c,limit,after)
