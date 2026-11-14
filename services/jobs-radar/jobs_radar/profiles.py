"""Private, owner-wide Profile storage under the server-owned schema."""
import hashlib
import copy
import json
import re
import secrets
import time
import uuid
from datetime import datetime, timezone


class ProfileConflict(ValueError):
    pass


# A Profile's tag says which kind of job it applies to (board vocabulary). The
# tag and the one default per tag live beside the Profile, never in its JSON:
# a tag change is not a Profile version and never reaches answers.
TAGS = ('newgrad', 'internship')
# The retired jobsKindProfiles document names the kinds in the extension's words.
KIND_KEYS = {'newgrad': 'newgrad', 'internship': 'intern'}
INTERN_NAME = re.compile(r'^(intern|internship|实习)$', re.I)
NEWGRAD_NAME = re.compile(r'^(new[ -]?grad|ng|全职)$', re.I)
MAX_CHOICES = 2000
UNSET = object()


def _table(c, name):
    return c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _document(c, key):
    if not _table(c, 'management_documents'):
        return None
    row = c.execute('SELECT value FROM management_documents WHERE key=?', (key,)).fetchone()
    return json.loads(row['value']) if row else None


def _write_document(c, key, value):
    """Server-side rewrite of a management document, with history, in the caller's transaction."""
    if not _table(c, 'management_documents') or not _table(c, 'management_revisions'):
        return
    from . import management_history
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    old = c.execute('SELECT * FROM management_documents WHERE key=?', (key,)).fetchone()
    if old and json.loads(old['value']) == value or not old and not value:
        return
    if old:
        management_history.initialize(c)
        management_history.save(c, key, old['revision'], old['value'])
    c.execute('INSERT INTO management_documents VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=excluded.revision',
              (key, raw, (old['revision'] if old else 0) + 1))


def live_defaults(c):
    """{tag: Profile id} for each tag's default among live Profiles."""
    if not _table(c, 'profile_tags'):
        return {}
    return {row['tag']: row['id'] for row in c.execute('''SELECT t.tag,t.id FROM profile_tags t
        JOIN owner_profiles p ON p.id=t.id WHERE p.deleted=0 AND t.is_default=1 AND t.tag IS NOT NULL''')}


def normalize_tags(c):
    """Each tag that has live Profiles keeps exactly one default: its earliest Profile when none is set.

    Deleted or untagged Profiles hold no default. The compatibility document
    jobsKindProfiles is rewritten from the defaults (older clients read it)."""
    now = time.time()
    c.execute('''UPDATE profile_tags SET is_default=0,updated=? WHERE is_default=1 AND (tag IS NULL
        OR id IN (SELECT id FROM owner_profiles WHERE deleted=1) OR id NOT IN (SELECT id FROM owner_profiles))''', (now,))
    for tag in TAGS:
        if c.execute('''SELECT 1 FROM profile_tags t JOIN owner_profiles p ON p.id=t.id
                WHERE t.tag=? AND t.is_default=1 AND p.deleted=0''', (tag,)).fetchone():
            continue
        first = c.execute('''SELECT p.id FROM owner_profiles p JOIN profile_tags t ON t.id=p.id
            WHERE p.deleted=0 AND t.tag=? ORDER BY p.rowid LIMIT 1''', (tag,)).fetchone()
        if first:
            c.execute('UPDATE profile_tags SET is_default=1,updated=? WHERE id=?', (now, first['id']))
    _write_document(c, 'jobsKindProfiles', {KIND_KEYS[tag]: pid for tag, pid in live_defaults(c).items()})
    prune_choices(c)


def prune_choices(c):
    """Per-job choices name live Profiles only: one deleted by an older image
    (which does not know the choices) falls back to the defaults."""
    choices = profile_choices(c)
    live = {row['id'] for row in c.execute('SELECT id FROM owner_profiles WHERE deleted=0')} if _table(c, 'owner_profiles') else set()
    kept = {job: pid for job, pid in choices.items() if pid in live}
    if kept != choices:
        _write_document(c, 'jobsProfileChoices', kept)


def _kind_drift(c):
    """jobsKindProfiles as an older image left it. This image rewrites it from the
    tag defaults after every tag change (normalize_tags), so a difference can
    only come from a rollback-era edit on the old 投递资料对应 card."""
    saved = _document(c, 'jobsKindProfiles')
    if not isinstance(saved, dict) or not _table(c, 'profile_tags'):
        return None
    return saved if saved != {KIND_KEYS[tag]: pid for tag, pid in live_defaults(c).items()} else None


def repair_tags(c):
    """Startup repair after a rollback: the kind bindings an older image wrote
    become the tags' defaults, as an older client's write does (Management.write),
    never moving a Profile tagged with the other kind; then each tag keeps one
    live default and choices of deleted Profiles go."""
    drift = _kind_drift(c) or {}
    live = {row['id'] for row in c.execute('SELECT id FROM owner_profiles WHERE deleted=0')}
    applied = set()
    for tag in TAGS:
        pid = drift.get(KIND_KEYS[tag])
        if pid not in live or pid in applied:
            continue
        row = c.execute('SELECT tag FROM profile_tags WHERE id=?', (pid,)).fetchone()
        if row and row['tag'] not in (None, tag):
            continue
        _set_tag(c, pid, tag, make_default=True)
        applied.add(pid)
    normalize_tags(c)


def _set_tag(c, identifier, tag, make_default=False):
    now = time.time()
    old = c.execute('SELECT tag,is_default FROM profile_tags WHERE id=?', (identifier,)).fetchone()
    if old is None or old['tag'] != tag:
        # Moving to another tag hands this Profile's default role to the old
        # tag's earliest remaining Profile (normalize_tags).
        c.execute('INSERT INTO profile_tags VALUES(?,?,0,?) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag,is_default=0,updated=excluded.updated',
                  (identifier, tag, now))
    if make_default:
        if tag is None:
            raise ValueError('请先给资料设标签')
        c.execute('UPDATE profile_tags SET is_default=0,updated=? WHERE tag=? AND is_default=1 AND id!=?', (now, tag, identifier))
        c.execute('UPDATE profile_tags SET is_default=1,updated=? WHERE id=?', (now, identifier))


def migrate_tags(c):
    """One-time tags from the stored kind bindings, then unambiguous names (marker profile-tags-v1)."""
    c.execute('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY,created REAL,report TEXT NOT NULL)')
    if c.execute("SELECT 1 FROM schema_migrations WHERE name='profile-tags-v1'").fetchone():
        return None
    live = [row['id'] for row in c.execute('SELECT id FROM owner_profiles WHERE deleted=0 ORDER BY rowid')]
    tagged = {row['id'] for row in c.execute('SELECT id FROM profile_tags WHERE tag IS NOT NULL')}
    report = {'explicit': 0, 'named': 0, 'untagged': 0, 'both_kinds': []}
    saved = _document(c, 'jobsKindProfiles')
    saved = saved if isinstance(saved, dict) else {}
    newgrad, intern = saved.get('newgrad'), saved.get('intern')
    for tag, pid in (('newgrad', newgrad), ('internship', intern)):
        if pid not in live:
            continue
        if pid in tagged:
            if tag == 'internship' and pid == newgrad:
                # One Profile bound to both kinds keeps the full-time tag.
                report['both_kinds'].append(pid)
            continue
        _set_tag(c, pid, tag, make_default=True)
        tagged.add(pid)
        report['explicit'] += 1
    for row in c.execute('SELECT id,profile FROM owner_profiles WHERE deleted=0 ORDER BY rowid').fetchall():
        if row['id'] in tagged:
            continue
        name = str(json.loads(row['profile']).get('profileName', '')).strip()
        tag = 'internship' if INTERN_NAME.match(name) else 'newgrad' if NEWGRAD_NAME.match(name) else None
        if tag:
            _set_tag(c, row['id'], tag)
            tagged.add(row['id'])
            report['named'] += 1
    report['untagged'] = len([pid for pid in live if pid not in tagged])
    normalize_tags(c)
    report['defaults'] = live_defaults(c)
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', ('profile-tags-v1', time.time(), json.dumps(report)))
    return report


def _needs_repair(c):
    """After a rollback-era edit: a default that is deleted, a tag without one,
    kind bindings that differ from the defaults, or a choice of a deleted Profile."""
    if c.execute('''SELECT 1 FROM profile_tags t LEFT JOIN owner_profiles p ON p.id=t.id
        WHERE (t.is_default=1 AND (p.id IS NULL OR p.deleted=1 OR t.tag IS NULL))
        OR (t.tag IS NOT NULL AND p.deleted=0 AND NOT EXISTS (SELECT 1 FROM profile_tags d JOIN owner_profiles q ON q.id=d.id
            WHERE d.tag=t.tag AND d.is_default=1 AND q.deleted=0)) LIMIT 1''').fetchone() is not None:
        return True
    if _kind_drift(c) is not None:
        return True
    live = {row['id'] for row in c.execute('SELECT id FROM owner_profiles WHERE deleted=0')}
    return any(pid not in live for pid in profile_choices(c).values())


def profile_choices(c):
    value = _document(c, 'jobsProfileChoices')
    return value if isinstance(value, dict) else {}


def job_choice(c, choices, job_id, tag):
    """The Profile chosen for this job in this pool: the pool's own slot
    ("<job>:<tag>"), else an older one-slot choice whose Profile has this tag.
    Without a pool, only a choice that is the same in every slot applies."""
    if not job_id:
        return None
    if not tag:
        found = {pid for key, pid in choices.items() if key == job_id or key.startswith(job_id + ':')}
        return next(iter(found)) if len(found) == 1 else None
    for pid in (choices.get(job_id + ':' + tag), choices.get(job_id)):
        if not pid:
            continue
        if not _table(c, 'profile_tags'):
            return pid
        # A choice whose Profile was later retagged to the other kind no longer applies.
        row = c.execute('SELECT tag FROM profile_tags WHERE id=?', (pid,)).fetchone()
        if row and row['tag'] == tag:
            return pid
    return None


def effective_profile(c, job_id, kind):
    """A job's own Profile choice for its pool, else the default of its kind; never the other kind's Profile."""
    if not _table(c, 'owner_profiles'):
        return None
    tag = 'internship' if kind in {'intern', 'internship'} else 'newgrad' if kind == 'newgrad' else None
    chosen = job_choice(c, profile_choices(c), job_id, tag)
    for pid in (chosen, live_defaults(c).get(tag) if tag else None):
        if not pid:
            continue
        row = c.execute('SELECT * FROM owner_profiles WHERE id=? AND deleted=0', (pid,)).fetchone()
        if row:
            return row
    return None


def snapshot(row):
    """The history snapshot of a Profile row: identity, version and the resume it held."""
    value = json.loads(row['profile'])
    resume = value.get('resumeData') or {}
    data = resume.get('resumeBase64')
    return {'profileId': row['id'], 'profileName': str(value.get('profileName', ''))[:200], 'profileVersion': row['last_sync'],
            **({'resumeName': str(resume['fileName'])[:300]} if resume.get('fileName') else {}),
            # The extension's resumeRef: SHA-256 of the stored base64 text.
            **({'resumeSha256': hashlib.sha256(data.encode()).hexdigest()} if isinstance(data, str) and data else {})}


class Profiles:
    def __init__(self, store):
        self.store = store
        with store.connect() as c:
            c.executescript('''
              CREATE TABLE IF NOT EXISTS profile_grants(device_id TEXT PRIMARY KEY,token_hash TEXT UNIQUE,expires REAL);
              CREATE TABLE IF NOT EXISTS owner_profiles(id TEXT PRIMARY KEY,profile TEXT NOT NULL,last_sync TEXT NOT NULL,deleted INTEGER DEFAULT 0);
              CREATE TABLE IF NOT EXISTS owner_profile_revisions(id TEXT,last_sync TEXT,profile TEXT,created REAL,PRIMARY KEY(id,last_sync));
              CREATE TABLE IF NOT EXISTS profile_tags(id TEXT PRIMARY KEY,tag TEXT CHECK(tag IN ('newgrad','internship')),
                is_default INTEGER NOT NULL DEFAULT 0,updated REAL);
              CREATE UNIQUE INDEX IF NOT EXISTS profile_tags_one_default ON profile_tags(tag) WHERE is_default=1;
              CREATE TABLE IF NOT EXISTS profile_answer_versions(id TEXT PRIMARY KEY,last_sync TEXT NOT NULL,answer_digest TEXT NOT NULL,answer_since TEXT NOT NULL);
            ''')
            # One-time backfill: history before this table is unknown, so the
            # current revision is where its answer content last changed.
            for row in c.execute('''SELECT o.id,o.profile,o.last_sync FROM owner_profiles o
                LEFT JOIN profile_answer_versions v ON v.id=o.id WHERE v.id IS NULL AND o.deleted=0''').fetchall():
                try:
                    answer = self.answer_digest(json.loads(row['profile']))
                except ValueError:
                    continue
                c.execute('INSERT OR IGNORE INTO profile_answer_versions VALUES(?,?,?,?)',
                          (row['id'], row['last_sync'], answer, row['last_sync']))
            pending = not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").fetchone() or \
                not c.execute("SELECT 1 FROM schema_migrations WHERE name='profile-tags-v1'").fetchone() or _needs_repair(c)
        if pending:
            with store.connect(True) as c:
                if migrate_tags(c) is None and _needs_repair(c):
                    repair_tags(c)

    def grant(self, device_id):
        token = secrets.token_urlsafe(48)
        with self.store.connect(True) as c:
            c.execute('INSERT OR REPLACE INTO profile_grants VALUES(?,?,?)',
                      (device_id, hashlib.sha256(token.encode()).hexdigest(), time.time()+180*86400))
        return token

    def authenticate(self, token):
        if not isinstance(token,str) or len(token)!=64:
            return None
        with self.store.connect(read_only=True) as c:
            row=c.execute('''SELECT g.device_id FROM profile_grants g JOIN extension_devices d ON d.device_id=g.device_id
              WHERE g.token_hash=? AND g.expires>? AND d.expires>? AND d.revoked=0''',
              (hashlib.sha256(token.encode()).hexdigest(),time.time(),time.time())).fetchone()
            return row['device_id'] if row else None

    @staticmethod
    def profile(value):
        from .profile_contract import assert_profile
        return assert_profile(value)

    @staticmethod
    def answer_digest(value):
        """What answers depend on: the whole validated Profile without its name and
        resume. Renames and attachments never change it; facts, contact details
        and notes do, also those the AI never sees (a saved answer can repeat a
        phone number or email the person typed into a form)."""
        from .profile_contract import assert_profile
        content = {key: item for key, item in assert_profile(value).items() if key not in ('profileName', 'resumeData')}
        return hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def answer_version(self, profile_id, version, profile=None):
        """Answer digest of a pinned revision and the revision at which the current
        answer content began. Unknown history counts as the requested revision."""
        identifier = self.identifier(profile_id)
        answer = self.answer_digest(profile if profile is not None else self.at_version(identifier, version))
        with self.store.connect() as connection:
            row = connection.execute('''SELECT o.last_sync,v.last_sync AS tracked,v.answer_digest,v.answer_since
                FROM owner_profiles o LEFT JOIN profile_answer_versions v ON v.id=o.id WHERE o.id=?''', (identifier,)).fetchone()
        since = (row['answer_since'] if row and row['tracked'] == row['last_sync'] and row['answer_digest'] == answer
                 else version)
        return {'digest': answer, 'since': since}

    def list(self):
        # The resume name is read in SQL so attachment bytes are never parsed.
        with self.store.connect() as connection:
            return [{'id': row['id'], 'profileName': row['name'], 'tag': row['tag'], 'isDefault': bool(row['is_default']),
                     'resumeFileName': row['resume'] if isinstance(row['resume'], str) and row['resume'] else None,
                     'last_sync': row['last_sync']}
                    for row in connection.execute('''SELECT p.id,json_extract(p.profile,'$.profileName') AS name,
                        json_extract(p.profile,'$.resumeData.fileName') AS resume,p.last_sync,t.tag,coalesce(t.is_default,0) AS is_default
                        FROM owner_profiles p LEFT JOIN profile_tags t ON t.id=p.id WHERE p.deleted=0 ORDER BY p.rowid''')]

    def tag_migration(self):
        """What the one-time tag migration could not carry over, while it still
        matters: a Profile that served both kinds kept only the full-time tag, and
        no Profile is tagged 实习 yet."""
        with self.store.connect() as c:
            row = (c.execute("SELECT created,report FROM schema_migrations WHERE name='profile-tags-v1'").fetchone()
                   if _table(c, 'schema_migrations') else None)
        report = json.loads(row['report']) if row else {}
        listed = self.list()
        names = {p['id']: p['profileName'] for p in listed if p['tag'] == 'newgrad'}
        both = ([] if any(p['tag'] == 'internship' for p in listed) else
                [{'id': pid, 'profileName': names[pid]} for pid in report.get('both_kinds', []) if pid in names])
        return {'migratedAt': row['created'] if row else None, 'bothKinds': both}

    def set_meta(self, profile_id, *, tag=UNSET, make_default=False):
        """Change a Profile's tag and/or make it its tag's default, in one transaction."""
        identifier = self.identifier(profile_id)
        if tag is not UNSET and tag is not None and tag not in TAGS:
            raise ValueError('Invalid Profile tag')
        with self.store.connect(True) as c:
            if not c.execute('SELECT 1 FROM owner_profiles WHERE id=? AND deleted=0', (identifier,)).fetchone():
                raise KeyError('Profile not found')
            current = c.execute('SELECT tag FROM profile_tags WHERE id=?', (identifier,)).fetchone()
            _set_tag(c, identifier, (current['tag'] if current else None) if tag is UNSET else tag, make_default)
            normalize_tags(c)
        return self.list()

    def get(self, profile_id=None, *, include_attachment=True):
        from .profile_contract import VERSION
        identifier = self.identifier(profile_id) if profile_id else None
        with self.store.connect() as connection:
            row = (connection.execute('SELECT * FROM owner_profiles WHERE id=? AND deleted=0', (identifier,)).fetchone()
                   if identifier else connection.execute('SELECT * FROM owner_profiles WHERE deleted=0 ORDER BY rowid LIMIT 1').fetchone())
        if not row:
            raise KeyError('Profile not found')
        profile = self.profile(json.loads(row['profile']))
        if not include_attachment:
            profile.get('resumeData', {}).pop('resumeBase64', None)
        return {'id': row['id'], 'profile': profile, 'last_sync': row['last_sync'], 'schema_version': VERSION}

    def agent_read(self, profile_id=None):
        """Read-only facts; no credential-store access or binary attachment payloads."""
        from .profile_contract import VERSION
        if profile_id:
            from .profile_answers import ProfileAnswers
            from .answer_defaults import default_categories
            value = self.get(profile_id, include_attachment=False)
            return {**value, 'answer_policy': default_categories(value['profile']),
                    'saved_answers': ProfileAnswers(self.store).read(profile_id)}
        return {'schema_version': VERSION, 'profiles': self.list()}

    def at_version(self, profile_id, version):
        """Read the exact server revision selected by a page, never a newer version."""
        identifier = self.identifier(profile_id)
        if not isinstance(version, str) or not 1 <= len(version) <= 100:
            raise ValueError('A Profile version is required')
        with self.store.connect() as connection:
            current = connection.execute('SELECT * FROM owner_profiles WHERE id=? AND deleted=0', (identifier,)).fetchone()
            if not current:
                raise ValueError('本页 Profile 不可用')
            if current['last_sync'] == version:
                raw = current['profile']
            else:
                revision = connection.execute('SELECT profile FROM owner_profile_revisions WHERE id=? AND last_sync=?', (identifier, version)).fetchone()
                if not revision:
                    raise ProfileConflict('本页 Profile 版本不可用；请重新读取后继续')
                raw = revision['profile']
        return self.profile(json.loads(raw))

    def save(self, profile, *, profile_id=None, expected_sync=None, allow_create=False, create_only=False,
             tag=None, make_default=False):
        from .profile_contract import VERSION
        if tag is not None and tag not in TAGS:
            raise ValueError('Invalid Profile tag')
        value = copy.deepcopy(self.profile(profile))
        identifier = self.identifier(profile_id) if profile_id else str(uuid.uuid4())
        raw = json.dumps(value, ensure_ascii=False, sort_keys=True)
        with self.store.connect(True) as connection:
            old = connection.execute('SELECT * FROM owner_profiles WHERE id=?', (identifier,)).fetchone()
            # Legacy free-text visa values remain readable and unchanged. Only
            # a new selection must use the current enum; no fact is guessed or migrated.
            from .profile_contract import SCHEMA
            visa = value.get('applicationData', {}).get('visaStatus', '')
            choices = SCHEMA['properties']['applicationData']['properties']['visaStatus']['x-legacyEnum']
            old_visa = json.loads(old['profile']).get('applicationData', {}).get('visaStatus', '') if old else ''
            if visa not in choices and visa != old_visa:
                raise ValueError('请选择签证或身份类型；旧值已保留')
            if old:
                if old['deleted']:
                    raise ProfileConflict('此资料已删除；请重新读取资料列表')
                if old['profile'] == raw:
                    return {'id': identifier, 'last_sync': old['last_sync'], 'schema_version': VERSION}
                if create_only:
                    raise ProfileConflict('创建标识已用于另一份资料；本次未覆盖现有资料')
                if expected_sync != old['last_sync']:
                    raise ProfileConflict('另一处已修改这份资料；当前未保存的修改仍在页面中，请重新读取后处理版本冲突')
                connection.execute('INSERT OR IGNORE INTO owner_profile_revisions VALUES(?,?,?,?)',
                                   (identifier, old['last_sync'], old['profile'], time.time()))
            elif profile_id and not allow_create:
                raise KeyError('Profile not found')
            elif connection.execute('SELECT count(*) FROM owner_profiles WHERE deleted=0').fetchone()[0] >= 100:
                raise ValueError('最多保存 100 份资料')
            stamp = datetime.now(timezone.utc).isoformat()
            connection.execute('INSERT INTO owner_profiles VALUES(?,?,?,0) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,last_sync=excluded.last_sync',
                               (identifier, raw, stamp))
            if not old and (tag is not None or make_default):
                _set_tag(connection, identifier, tag, make_default)
                normalize_tags(connection)
            answer, since = self.answer_digest(value), stamp
            if old:
                tracked = connection.execute('SELECT * FROM profile_answer_versions WHERE id=?', (identifier,)).fetchone()
                if tracked and tracked['last_sync'] == old['last_sync']:
                    before, began = tracked['answer_digest'], tracked['answer_since']
                else:
                    # A revision written without this table (an older image) leaves its history unknown.
                    try:
                        before, began = self.answer_digest(json.loads(old['profile'])), old['last_sync']
                    except ValueError:
                        before = began = None
                if before == answer:
                    since = began
            connection.execute('INSERT OR REPLACE INTO profile_answer_versions VALUES(?,?,?,?)', (identifier, stamp, answer, since))
        return {'id': identifier, 'last_sync': stamp, 'schema_version': VERSION}

    def delete(self, profile_id, *, expected_sync):
        identifier = self.identifier(profile_id)
        with self.store.connect(True) as connection:
            old = connection.execute('SELECT * FROM owner_profiles WHERE id=?', (identifier,)).fetchone()
            if not old:
                raise KeyError('Profile not found')
            if old['last_sync'] != expected_sync:
                raise ProfileConflict('资料已发生变化；请重新读取后删除')
            following = connection.execute('SELECT id FROM owner_profiles WHERE id!=? AND deleted=0 ORDER BY rowid LIMIT 1', (identifier,)).fetchone()
            if not following:
                raise ValueError('保留至少一份资料')
            if not old['deleted']:
                connection.execute('INSERT OR IGNORE INTO owner_profile_revisions VALUES(?,?,?,?)',
                                   (identifier, old['last_sync'], old['profile'], time.time()))
                connection.execute('UPDATE owner_profiles SET deleted=1 WHERE id=?', (identifier,))
                # The earliest remaining Profile of the same tag becomes its default;
                # per-job choices of the deleted Profile fall back to the defaults.
                normalize_tags(connection)
                choices = profile_choices(connection)
                if identifier in choices.values():
                    _write_document(connection, 'jobsProfileChoices', {k: v for k, v in choices.items() if v != identifier})
        return self.get(following['id'])

    @staticmethod
    def identifier(value):
        try: return str(uuid.UUID(value))
        except (ValueError,TypeError,AttributeError): raise ValueError('Invalid Profile ID')
