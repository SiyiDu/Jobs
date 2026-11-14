"""Profile tags, one default per tag, explicit per-job choices and the history snapshot."""
import json
import re
import uuid
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from jobs_radar.application_records import ApplicationRecords, read
from jobs_radar.board import Board
from jobs_radar.client_protocol import CURRENT_HEADERS
from jobs_radar.management import Management
from jobs_radar.profiles import Profiles
from jobs_radar.store import Store
from test_application_model_v2 import model as model, receipt
from test_store import observation

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT.parents[1] / 'extensions' / 'speedyapply-local' / 'src' / 'custom'


def profile(name, resume=None):
    return {'profileName': name, 'nameData': {'firstName': 'Test', 'lastName': 'Person'}, 'addressData': {}, 'contactData': {},
            'jobData': [], 'educationData': [], 'languageData': [], 'websiteData': {}, 'employmentData': {},
            'resumeData': {'fileName': resume, 'resumeBase64': 'c3ludGhldGlj'} if resume else {}}


def old_image(path, names, bindings=None, deleted=()):
    """A database written by the previous image: Profiles and kind bindings, no tags yet."""
    store = Store(path)
    ids = {name: str(uuid.uuid4()) for name in names}
    with store.connect(True) as c:
        c.executescript('''
          CREATE TABLE owner_profiles(id TEXT PRIMARY KEY,profile TEXT NOT NULL,last_sync TEXT NOT NULL,deleted INTEGER DEFAULT 0);
          CREATE TABLE management_documents(key TEXT PRIMARY KEY,value TEXT NOT NULL,revision INTEGER NOT NULL);
          CREATE TABLE management_revisions(key TEXT,revision INTEGER,value TEXT NOT NULL,created REAL,PRIMARY KEY(key,revision));
        ''')
        for name, pid in ids.items():
            c.execute('INSERT INTO owner_profiles VALUES(?,?,?,?)',
                      (pid, json.dumps(profile(name)), '2026-01-01T00:00:00+00:00', int(name in deleted)))
        if bindings is not None:
            c.execute("INSERT INTO management_documents VALUES('jobsKindProfiles',?,3)",
                      (json.dumps({kind: ids[name] for kind, name in bindings.items()}),))
    return store, ids


def tags(profiles):
    return {row['profileName']: (row['tag'], row['isDefault']) for row in profiles.list()}


def kind_document(store):
    with store.connect() as c:
        row = c.execute("SELECT value,revision FROM management_documents WHERE key='jobsKindProfiles'").fetchone()
    return (json.loads(row['value']), row['revision']) if row else (None, 0)


def test_migration_uses_explicit_bindings_then_unambiguous_names_and_earliest_default(tmp_path):
    store, ids = old_image(tmp_path / 'a.sqlite', ['Main', 'Summer', 'Intern', 'NG', 'Research', 'Gone'],
                           {'newgrad': 'Main', 'intern': 'Summer'}, deleted={'Gone'})
    profiles = Profiles(store)
    assert tags(profiles) == {'Main': ('newgrad', True), 'Summer': ('internship', True), 'Intern': ('internship', False),
                              'NG': ('newgrad', False), 'Research': (None, False)}
    with store.connect() as c:
        report = json.loads(c.execute("SELECT report FROM schema_migrations WHERE name='profile-tags-v1'").fetchone()[0])
    assert report['explicit'] == 2 and report['named'] == 2 and report['untagged'] == 1 and report['both_kinds'] == []
    # The binding document is now the projection of the defaults; it is unchanged here.
    assert kind_document(store) == ({'newgrad': ids['Main'], 'intern': ids['Summer']}, 3)
    # One run only: a later tag change is not undone by restarting the service.
    profiles.set_meta(ids['Research'], tag='internship', make_default=True)
    assert tags(Profiles(Store(store.path)))['Research'] == ('internship', True)


def test_migration_without_bindings_takes_names_and_marks_a_double_binding(tmp_path):
    store, ids = old_image(tmp_path / 'b.sqlite', ['Both', 'intern', 'Newgrad', 'Other'], {'newgrad': 'Both', 'intern': 'Both'})
    profiles = Profiles(store)
    assert tags(profiles) == {'Both': ('newgrad', True), 'intern': ('internship', True), 'Newgrad': ('newgrad', False),
                              'Other': (None, False)}
    with store.connect() as c:
        report = json.loads(c.execute("SELECT report FROM schema_migrations WHERE name='profile-tags-v1'").fetchone()[0])
    assert report['both_kinds'] == [ids['Both']]
    value, revision = kind_document(store)
    assert value == {'newgrad': ids['Both'], 'intern': ids['intern']} and revision == 4

    store, ids = old_image(tmp_path / 'c.sqlite', ['Intern', 'Plain'])
    assert tags(Profiles(store)) == {'Intern': ('internship', True), 'Plain': (None, False)}
    assert kind_document(store) == ({'intern': ids['Intern']}, 1)


def test_meta_moves_defaults_and_delete_promotes_and_prunes_choices(tmp_path):
    store = Store(tmp_path / 'd.sqlite')
    profiles, management = Profiles(store), Management(store)
    first = profiles.save(profile('A', 'a.pdf'), tag='newgrad')['id']
    second = profiles.save(profile('B'), tag='newgrad')['id']
    third = profiles.save(profile('C'), tag='internship', make_default=True)['id']
    rows = {row['id']: row for row in profiles.list()}
    assert rows[first]['isDefault'] and not rows[second]['isDefault'] and rows[third]['isDefault']
    assert rows[first]['resumeFileName'] == 'a.pdf' and rows[second]['resumeFileName'] is None
    before = profiles.get(first)['last_sync']
    profiles.set_meta(second, make_default=True)
    assert tags(profiles) == {'A': ('newgrad', False), 'B': ('newgrad', True), 'C': ('internship', True)}
    # Tags are not Profile content: no new version, no revision.
    assert profiles.get(first)['last_sync'] == before
    assert kind_document(store)[0] == {'newgrad': second, 'intern': third}
    # Moving the default to the other tag hands the old tag's role to its earliest Profile.
    profiles.set_meta(second, tag='internship')
    assert tags(profiles) == {'A': ('newgrad', True), 'B': ('internship', False), 'C': ('internship', True)}
    profiles.set_meta(first, tag=None)
    assert tags(profiles)['A'] == (None, False) and 'newgrad' not in kind_document(store)[0]
    with pytest.raises(ValueError):
        profiles.set_meta(first, make_default=True)
    job = 'a' * 24
    management.write([{'key': 'jobsProfileChoices', 'value': {job: third, 'b' * 24: second}, 'revision': 0}])
    profiles.delete(third, expected_sync=profiles.get(third)['last_sync'])
    assert tags(profiles) == {'A': (None, False), 'B': ('internship', True)}
    assert management.snapshot(include_applications=False)['jobsProfileChoices'] == {'value': {'b' * 24: second}, 'revision': 2}
    assert kind_document(store)[0] == {'intern': second}


def test_documents_validate_choices_and_apply_old_client_bindings_as_defaults(tmp_path):
    store = Store(tmp_path / 'e.sqlite')
    profiles, management = Profiles(store), Management(store)
    ng = profiles.save(profile('Full'), tag='newgrad')['id']
    plain = profiles.save(profile('Plain'))['id']
    deleted = profiles.save(profile('Deleted'))['id']
    profiles.delete(deleted, expected_sync=profiles.get(deleted)['last_sync'])
    revision = kind_document(store)[1]
    for value in ({'intern': ng}, {'newgrad': plain, 'intern': plain}, {'intern': deleted}, {'other': plain}):
        with pytest.raises(ValueError):
            management.write([{'key': 'jobsKindProfiles', 'value': value, 'revision': revision}])
    # An older website choosing the intern Profile tags it and makes it the default.
    result = management.write([{'key': 'jobsKindProfiles', 'value': {'intern': plain}, 'revision': revision}], include_applications=False)
    assert result['jobsKindProfiles']['value'] == {'newgrad': ng, 'intern': plain}
    assert tags(profiles) == {'Full': ('newgrad', True), 'Plain': ('internship', True)}
    for value in ({'bad': ng}, {'a' * 24: deleted}, {'a' * 24: 7}, ['a' * 24]):
        with pytest.raises(ValueError):
            management.write([{'key': 'jobsProfileChoices', 'value': value, 'revision': 0}])
    with pytest.raises(ValueError):
        management.write([{'key': 'jobsProfileChoices', 'value': {f'{i:024x}': ng for i in range(2001)}, 'revision': 0}])


def test_the_two_pools_of_one_posting_keep_their_own_profile_choices(tmp_path):
    # Regression: one slot per job id, so a choice on the 全职 board erased the
    # 实习 board's choice for a posting listed in both.
    from jobs_radar.profiles import effective_profile
    store = Store(tmp_path / 'w.sqlite')
    profiles, management = Profiles(store), Management(store)
    ng = profiles.save(profile('NG'), tag='newgrad')['id']
    ng2 = profiles.save(profile('NG B'), tag='newgrad')['id']
    intern = profiles.save(profile('IN'), tag='internship')['id']
    intern2 = profiles.save(profile('IN B'), tag='internship')['id']
    job, old = 'a' * 24, 'b' * 24
    name = lambda job_id, kind: json.loads(effective_profile(c, job_id, kind)['profile'])['profileName']
    management.write([{'key': 'jobsProfileChoices', 'revision': 0,
                       'value': {job + ':internship': intern2, job + ':newgrad': ng2, old: intern2}}])
    with store.connect() as c:
        assert (name(job, 'internship'), name(job, 'newgrad')) == ('IN B', 'NG B')
        # An older one-slot choice applies to its Profile's own pool only.
        assert (name(old, 'internship'), name(old, 'newgrad')) == ('IN B', 'NG')
        assert name(old, None) == 'IN B' and effective_profile(c, job, None) is None
    # A pool's slot holds a Profile of that pool only.
    for value in ({job + ':newgrad': intern}, {job + ':other': ng}, {job + ':': ng}):
        with pytest.raises(ValueError):
            management.write([{'key': 'jobsProfileChoices', 'value': value, 'revision': 1}])
    # Retagged since: that slot falls back to the pool's default and the next write drops it.
    profiles.set_meta(ng2, tag='internship')
    with store.connect() as c:
        assert name(job, 'newgrad') == 'NG'
    doc = management.snapshot(include_applications=False, keys=['jobsProfileChoices'])['jobsProfileChoices']
    written = management.write([{'key': 'jobsProfileChoices', 'value': doc['value'], 'revision': doc['revision']}],
                               include_applications=False)['jobsProfileChoices']
    assert written['value'] == {job + ':internship': intern2, old: intern2}


def test_dead_profile_choices_are_dropped_and_never_block_later_choices(tmp_path):
    store = Store(tmp_path / 'g.sqlite')
    profiles, management = Profiles(store), Management(store)
    a = profiles.save(profile('A'), tag='newgrad')['id']
    b = profiles.save(profile('B'), tag='newgrad')['id']
    management.write([{'key': 'jobsProfileChoices', 'value': {'a' * 24: b}, 'revision': 0}])
    # An older image deletes B without pruning the choices it does not know.
    with store.connect(True) as c:
        c.execute('UPDATE owner_profiles SET deleted=1 WHERE id=?', (b,))
    doc = management.snapshot(include_applications=False, keys=['jobsProfileChoices'])['jobsProfileChoices']
    # The website writes the whole document with a new choice; the dead entry goes.
    written = management.write([{'key': 'jobsProfileChoices', 'value': {**doc['value'], 'b' * 24: a},
                                 'revision': doc['revision']}], include_applications=False)['jobsProfileChoices']
    assert written['value'] == {'b' * 24: a}
    # A new choice of a deleted Profile is still refused.
    with pytest.raises(ValueError):
        management.write([{'key': 'jobsProfileChoices', 'value': {'b' * 24: a, 'c' * 24: b},
                           'revision': written['revision']}])
    # A restart after a rollback prunes what the older image left.
    with store.connect(True) as c:
        c.execute("UPDATE management_documents SET value=? WHERE key='jobsProfileChoices'",
                  (json.dumps({'b' * 24: a, 'd' * 24: b}),))
    Profiles(Store(store.path))
    assert management.snapshot(include_applications=False)['jobsProfileChoices']['value'] == {'b' * 24: a}


def test_kind_bindings_written_during_a_rollback_become_the_tags_defaults_at_startup(tmp_path):
    store = Store(tmp_path / 'i.sqlite')
    profiles, _ = Profiles(store), Management(store)
    full = profiles.save(profile('Full'), tag='newgrad')['id']
    summer = profiles.save(profile('Summer'))['id']
    # The older image's 投递资料对应 card binds the untagged Profile to 实习, and
    # tries to bind the full-time Profile to 实习 as well (never moved).
    with store.connect(True) as c:
        c.execute("UPDATE management_documents SET value=? WHERE key='jobsKindProfiles'",
                  (json.dumps({'newgrad': full, 'intern': summer}),))
    assert tags(Profiles(Store(store.path))) == {'Full': ('newgrad', True), 'Summer': ('internship', True)}
    assert kind_document(store)[0] == {'newgrad': full, 'intern': summer}
    with store.connect(True) as c:
        c.execute("UPDATE management_documents SET value=? WHERE key='jobsKindProfiles'",
                  (json.dumps({'newgrad': full, 'intern': full}),))
    assert tags(Profiles(Store(store.path))) == {'Full': ('newgrad', True), 'Summer': ('internship', True)}
    assert kind_document(store)[0] == {'newgrad': full, 'intern': summer}


def test_tag_migration_names_a_profile_that_served_both_kinds_until_an_internship_profile_exists(tmp_path):
    store, ids = old_image(tmp_path / 'j.sqlite', ['Both', 'Other'], {'newgrad': 'Both', 'intern': 'Both'})
    profiles = Profiles(store)
    report = profiles.tag_migration()
    assert report['migratedAt'] and report['bothKinds'] == [{'id': ids['Both'], 'profileName': 'Both'}]
    profiles.set_meta(ids['Other'], tag='internship', make_default=True)
    assert profiles.tag_migration()['bothKinds'] == []
    fresh = Profiles(Store(tmp_path / 'k.sqlite'))
    assert fresh.tag_migration()['bothKinds'] == []


def test_meta_and_create_routes_are_strict(tmp_path):
    from starlette.applications import Starlette
    from jobs_radar.http_routes import RouteAPI
    from jobs_radar.profile_routes import register_profile_routes
    from test_profile_rest import Server
    server = Server()
    register_profile_routes(RouteAPI(server), Profiles(Store(tmp_path / 'f.sqlite')), lambda request: True)
    with TestClient(Starlette(routes=server.routes), headers=CURRENT_HEADERS) as client:
        path = '/api/manage/profiles'
        created = client.post(path, json={'profile': profile('New'), 'tag': 'internship', 'default': True})
        assert created.status_code == 200
        pid = created.json()['id']
        assert client.post(path, json={'profile': profile('Bad'), 'default': True}).status_code == 400
        assert client.post(path, json={'profile': profile('Bad'), 'tag': 'intern'}).status_code == 400
        listed = client.get(path).json()
        assert [(row['tag'], row['isDefault']) for row in listed] == [('internship', True)]
        other = client.post(path, json={'profile': profile('Other')}).json()['id']
        assert client.put(f'{path}/{other}/meta', json={'tag': 'internship', 'default': True}).status_code == 200
        assert client.put(f'{path}/{other}/meta', json={'default': False}).status_code == 400
        assert client.put(f'{path}/{other}/meta', json={'tag': 'newgrad', 'extra': 1}).status_code == 400
        assert client.put(f'{path}/{uuid.uuid4()}/meta', json={'default': True}).status_code == 404
        listed = client.put(f'{path}/{pid}/meta', json={'tag': None}).json()
        assert {row['id']: (row['tag'], row['isDefault']) for row in listed} == {pid: (None, False), other: ('internship', True)}


def test_tag_migration_route_reports_the_outcome(tmp_path):
    from starlette.applications import Starlette
    from jobs_radar.http_routes import RouteAPI
    from jobs_radar.profile_routes import register_profile_routes
    from test_profile_rest import Server
    store, ids = old_image(tmp_path / 'm.sqlite', ['Both'], {'newgrad': 'Both', 'intern': 'Both'})
    server = Server()
    register_profile_routes(RouteAPI(server), Profiles(store), lambda request: True)
    with TestClient(Starlette(routes=server.routes), headers=CURRENT_HEADERS) as client:
        reply = client.get('/api/manage/profiles/tag-migration')
    assert reply.status_code == 200
    assert reply.json()['bothKinds'] == [{'id': ids['Both'], 'profileName': 'Both'}]


def test_extension_and_website_profile_lists_carry_the_same_fields(tmp_path):
    from starlette.applications import Starlette
    from jobs_radar.http_routes import RouteAPI
    from jobs_radar.profile_routes import register_profile_routes
    from test_profile_rest import Server
    server, profiles = Server(), Profiles(Store(tmp_path / 'h.sqlite'))
    # Mounted as in web.py: the website's management prefix and the extension's own prefix.
    api = RouteAPI(server)
    register_profile_routes(api, profiles, lambda request: True)
    register_profile_routes(api, profiles, lambda request: True, prefix='/api/extension/profiles')
    profiles.save(profile('Full', 'full.pdf'), tag='newgrad')
    profiles.save(profile('Plain'))
    with TestClient(Starlette(routes=server.routes), headers=CURRENT_HEADERS) as client:
        website = client.get('/api/manage/profiles').json()
        extension = client.get('/api/extension/profiles').json()
    assert website == extension
    assert [set(row) for row in website] == [{'id', 'profileName', 'tag', 'isDefault', 'resumeFileName', 'last_sync'}] * 2
    assert [(row['tag'], row['isDefault'], row['resumeFileName']) for row in website] == [('newgrad', True, 'full.pdf'), (None, False, None)]


def test_receipt_snapshot_is_written_once_and_kept_by_owner_edits(model):
    store, sync, device = model
    pid = str(uuid.uuid4())
    first = {'profile_id': pid, 'profile_name': 'First', 'profile_version': 'v1', 'resume_name': 'first.pdf', 'resume_sha256': 'a' * 64}
    sync.receive(device, {**receipt('submit_attempt'), **first})
    records = ApplicationRecords(store)
    row = records.list()['applications'][0]
    expected = {'profileId': pid, 'profileName': 'First', 'profileVersion': 'v1', 'resumeName': 'first.pdf', 'resumeSha256': 'a' * 64}
    assert row['profileSnapshot'] == expected
    sync.receive(device, {**receipt('ats_confirmation'), 'profile_id': str(uuid.uuid4()), 'profile_name': 'Later', 'profile_version': 'v9'})
    row = records.list()['applications'][0]
    assert row['profileSnapshot'] == expected
    edited = {k: v for k, v in row.items() if k in {'jobTitle', 'jobLink', 'companyName', 'companyLink', 'date', 'status', 'profileName', 'kind'}}
    records.mutate([dict(action='update', application_id=row['id'], expected_version=row['version'],
                         value={**edited, 'jobTitle': 'Owner title', 'profileSnapshot': {'profileId': str(uuid.uuid4())}})], 'owner-edit-key')
    row = records.list()['applications'][0]
    assert row['jobTitle'] == 'Owner title' and row['profileSnapshot'] == expected
    with pytest.raises(ValueError):
        sync.receive(device, {**receipt(), 'resume_sha256': 'not-a-digest'})
    with pytest.raises(ValueError):
        sync.receive(device, {**receipt(), 'profile_version': 'x' * 101})


def test_older_receipts_and_records_stay_valid_and_fill_a_missing_version(model):
    store, sync, device = model
    pid = str(uuid.uuid4())
    sync.receive(device, {**receipt('submit_attempt'), 'profile_id': pid, 'profile_name': 'Named'})
    records = ApplicationRecords(store)
    assert records.list()['applications'][0]['profileSnapshot'] == {'profileId': pid, 'profileName': 'Named'}
    sync.receive(device, {**receipt('tracker_record'), 'profile_id': pid, 'profile_name': 'Renamed', 'profile_version': 'v2'})
    assert records.list()['applications'][0]['profileSnapshot'] == {'profileId': pid, 'profileName': 'Named', 'profileVersion': 'v2'}
    with store.connect(True) as c:
        c.execute("UPDATE applications SET record=json_remove(record,'$.profileSnapshot')")
    assert 'profileSnapshot' not in records.list()['applications'][0]


def test_marking_submitted_records_the_jobs_effective_profile(tmp_path):
    store = Store(tmp_path / 'g.sqlite')
    store.ingest('simplify:newgrad', [observation()], 'test')
    profiles, management = Profiles(store), Management(store)
    default = profiles.save(profile('Default NG', 'ng.pdf'), tag='newgrad')['id']
    other = profiles.save(profile('Other NG'), tag='newgrad')['id']
    profiles.save(profile('Intern'), tag='internship')
    with store.connect() as c:
        job = c.execute('SELECT id FROM jobs').fetchone()[0]
    management.write([{'key': 'jobsProfileChoices', 'value': {job: other}, 'revision': 0}])
    Board(store).mark_submitted(job, 0, key='mark-first', kind='newgrad')
    with store.connect() as c:
        row = read(c)[0]
    assert row['profileName'] == 'Other NG' and row['profileSnapshot']['profileId'] == other
    assert row['profileSnapshot']['profileVersion'] == profiles.get(other)['last_sync']
    Board(store).undo_submitted(job, 1, 'undo-first')
    management.write([{'key': 'jobsProfileChoices', 'value': {}, 'revision': 1}])
    with store.connect(True) as c:
        c.execute('UPDATE applications SET record=NULL,application_id=NULL')
    Board(store).mark_submitted(job, 2, key='mark-again', kind='newgrad')
    with store.connect() as c:
        snapshot = read(c)[0]['profileSnapshot']
    import hashlib
    assert snapshot == {'profileId': default, 'profileName': 'Default NG', 'profileVersion': profiles.get(default)['last_sync'],
                        'resumeName': 'ng.pdf', 'resumeSha256': hashlib.sha256(b'c3ludGhldGlj').hexdigest(),
                        'profileSource': 'marked'}
    with pytest.raises(ValueError):
        Board(store).mark_submitted(job, 3, key='bad-kind-key', kind='intern')


@pytest.mark.parametrize('proof', ['submit_attempt', 'ats_confirmation'])
def test_a_receipt_replaces_the_profile_assumed_when_the_job_was_marked_submitted(model, proof):
    # Regression: the guessed default stayed as permanent history although the
    # page was filled with another Profile.
    store, sync, device = model
    profiles = Profiles(store)
    profiles.save(profile('Default NG', 'ng.pdf'), tag='newgrad')
    chosen = profiles.save(profile('Chosen NG'), tag='newgrad')
    with store.connect() as c:
        job = c.execute('SELECT id FROM jobs').fetchone()[0]
    Board(store).mark_submitted(job, 0, key='mark-assumed', kind='newgrad')
    with store.connect() as c:
        marked = read(c)[0]
    assert marked['profileSnapshot']['profileSource'] == 'marked' and marked['profileName'] == 'Default NG'
    sync.receive(device, {**receipt(proof), 'profile_id': chosen['id'], 'profile_name': 'Chosen NG',
                          'profile_version': chosen['last_sync']})
    with store.connect() as c:
        row = read(c)[0]
    assert row['profileSnapshot'] == {'profileId': chosen['id'], 'profileName': 'Chosen NG',
                                      'profileVersion': chosen['last_sync']}
    assert row['profileName'] == 'Chosen NG'
    # A later receipt keeps the first reported snapshot.
    sync.receive(device, {**receipt('tracker_record'), 'profile_id': str(uuid.uuid4()), 'profile_name': 'Other'})
    with store.connect() as c:
        assert read(c)[0]['profileSnapshot']['profileId'] == chosen['id']


def test_management_document_allowlists_match_across_service_website_and_extension():
    keys = set(Management.KEYS)

    def listed(path, pattern):
        text = path.read_text()
        match = re.search(pattern, text, re.S)
        assert match, path
        return set(re.findall(r'"([A-Za-z]+)"', match.group(1)))

    web = ROOT / 'web' / 'src' / 'manage'
    assert listed(web / 'model.ts', r'export const allowed = .*?\[(.*?)\]') == keys
    assert listed(web / 'store.ts', r'const keys = \[\s*\.\.\.new Set\(\[(.*?)\.\.\.') == keys
    assert listed(EXTENSION / 'management-model.js', r'const keys = new Set\(\[(.*?)\]') == keys
    assert listed(EXTENSION / 'document-store.js', r'const durableKeys = \[(.*?)\]') == keys
    assert listed(EXTENSION / 'management-sync.js', r'(?:const|let) keys = \[\s*\.\.\.new Set\(\[(.*?)\.\.\.') == keys
