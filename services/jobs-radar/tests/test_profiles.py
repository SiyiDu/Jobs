import asyncio
import sqlite3
import threading
import uuid
from contextlib import closing
from itertools import permutations
import httpx
import pytest
from starlette.testclient import TestClient
from jobs_radar.store import Store
from jobs_radar.extension_sync import ExtensionSync,EXTENSION_ID
from jobs_radar.profiles import Profiles,ProfileConflict
from jobs_radar.server import create_server
from jobs_radar.web import WebAccess
from jobs_radar.client_protocol import CURRENT_HEADERS

def profile(name='SWE'):
    return {'profileName':name,'nameData':{'firstName':'Test','lastName':'Person'},'addressData':{},'contactData':{},'jobData':[],
            'educationData':[],'languageData':[],'resumeData':{},'websiteData':{},'employmentData':{}}

@pytest.fixture
def subject(tmp_path):
    s=Store(tmp_path/'profiles.sqlite');e=ExtensionSync(s);p=Profiles(s)
    return s,e,p


@pytest.mark.parametrize('order', tuple(permutations(('listing', 'detail', 'saved'))))
def test_extension_can_read_profile_and_saved_answers_while_all_ordinary_workers_wait_for_sqlite(subject, order):
    from jobs_radar.async_work import run_sync

    store, extension, profiles = subject
    device = str(uuid.uuid4())
    extension.pair(device, EXTENSION_ID)
    headers = {'authorization': 'Bearer ' + profiles.grant(device)}
    record = profiles.get(profiles.save(profile())['id'])
    origin = 'https://jobs.siyidu.com'
    app = create_server(store, origin).streamable_http_app()
    # A due board refresh would turn an ordinary store connection into a writer.
    with closing(sqlite3.connect(store.path)) as db:
        db.execute("INSERT INTO board_refresh VALUES('synthetic-pending',0)")
        db.commit()
        db.execute('BEGIN IMMEDIATE')

        async def exercise():
            loop = asyncio.get_running_loop()
            all_started = asyncio.Event()
            barrier = threading.Barrier(8, action=lambda: loop.call_soon_threadsafe(all_started.set), timeout=8)

            def queued_writer():
                barrier.wait()
                with closing(sqlite3.connect(store.path, timeout=10)) as waiter:
                    waiter.execute('BEGIN IMMEDIATE')

            writers = [asyncio.create_task(run_sync(queued_writer)) for _ in range(8)]
            try:
                await asyncio.wait_for(all_started.wait(), 8)
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=origin, headers=headers) as client:
                    path = '/api/extension/profiles'
                    endpoints = {'listing': path, 'detail': path + '/' + record['id'],
                                 'saved': '/api/manage/state?applications=0&keys=settings'}
                    requests = (*order, order[0])  # A second tab starts the same read.
                    results = await asyncio.wait_for(asyncio.gather(
                        *(client.get(endpoints[name]) for name in requests)), timeout=3)
                assert all(r.status_code == 200 for r in results)
                assert results[-1].json() == results[0].json()
                responses = dict(zip(requests, (r.json() for r in results)))
                assert responses['listing'][0]['id'] == record['id']
                assert responses['detail']['last_sync'] == record['last_sync']
                assert responses['detail']['profile'] == record['profile']
                assert db.execute("SELECT count(*) FROM board_refresh WHERE job_id='synthetic-pending'").fetchone()[0] == 1
            finally:
                db.rollback()
                await asyncio.gather(*writers)

        asyncio.run(exercise())

def test_crud_contract_and_restart(subject):
    s,_,p=subject
    first=p.save(profile())
    second=p.save(profile('ML'))
    p=Profiles(Store(s.path))
    assert [{k:row[k] for k in ('id','profileName','tag','isDefault','resumeFileName')} for row in p.list()]==[
        {'id':first['id'],'profileName':'SWE','tag':None,'isDefault':False,'resumeFileName':None},
        {'id':second['id'],'profileName':'ML','tag':None,'isDefault':False,'resumeFileName':None}]
    assert [row['last_sync'] for row in p.list()]==[first['last_sync'],second['last_sync']]
    assert p.get(first['id'])['profile']==profile()
    assert p.get(first['id'])['last_sync']==first['last_sync']
    deleted=p.delete(second['id'],expected_sync=second['last_sync'])
    assert deleted['id']==first['id'] and deleted['profile']==profile()
    with s.connect() as c:assert c.execute('SELECT deleted FROM owner_profiles WHERE id=?',(second['id'],)).fetchone()[0]==1
    with pytest.raises(ValueError):p.delete(first['id'],expected_sync=first['last_sync'])

def test_idempotent_migration_and_conflict_preserve_both_versions(subject):
    s,_,p=subject;pid=str(uuid.uuid4())
    initial=p.save(profile(),profile_id=pid,allow_create=True)
    assert p.save(profile(),profile_id=pid,allow_create=True)==initial
    updated=p.save(profile('Updated'),profile_id=pid,expected_sync=initial['last_sync'])
    assert updated['last_sync']!=initial['last_sync']
    with pytest.raises(ProfileConflict):p.save(profile('Stale'),profile_id=pid,expected_sync=initial['last_sync'])
    assert p.get(pid)['profile']['profileName']=='Updated'
    with s.connect() as c:assert c.execute('SELECT count(*) FROM owner_profile_revisions').fetchone()[0]==1

def test_no_passwords_or_bad_ids(subject):
    _,_,p=subject
    for value in [{**profile(),'accountPassword':'secret'},{**profile(),'contactData':{'password':'secret'}},{}]:
        with pytest.raises(ValueError):p.save(value)
    with pytest.raises(ValueError):p.get('bad')
    with pytest.raises(ValueError):p.save([])
    assert not hasattr(p,'request')

def test_dedicated_scope_and_disconnect(subject):
    _,e,p=subject;device=str(uuid.uuid4());pair=e.pair(device,EXTENSION_ID);token=p.grant(device)
    assert p.authenticate(pair['token']) is None
    assert e.authenticate(token) is None
    assert p.authenticate(token)==device
    e.disconnect(device);assert p.authenticate(token) is None

def test_profile_http_requires_explicit_pair_scope(subject):
    s,_,_=subject;origin='https://radar.test';server=create_server(s,origin)
    with TestClient(server.streamable_http_app(),base_url=origin,headers=CURRENT_HEADERS) as c:
        body={'profile':profile()}
        assert c.post('/api/extension/profiles',json=body).status_code==401
        rid=c.get('/api/session').json()['request_id'];WebAccess(s,origin).approve(rid)
        pairing={'device_id':str(uuid.uuid4()),'extension_id':EXTENSION_ID}
        original=c.post('/api/extension/connect',json=pairing,headers={'origin':origin}).json()
        assert 'profile_token' not in original
        assert c.post('/api/extension/profiles',json=body,headers={'authorization':'Bearer '+original['token']}).status_code==401
        scoped=c.post('/api/extension/connect',json={**pairing,'profiles':True},headers={'origin':origin}).json()
        headers={'authorization':'Bearer '+scoped['profile_token']}
        assert c.get('/api/extension/profiles',headers=headers).json()==[]
        c.cookies.clear()
        created=c.post('/api/extension/profiles',json={'profile':profile()},headers=headers)
        assert created.status_code==200 and 'last_sync' in created.json()
        assert c.get('/api/jobs',headers=headers).status_code==401

def test_answer_content_begins_where_facts_or_notes_last_changed(subject):
    s,_,p=subject;first=p.save(profile())
    since=lambda record: p.answer_version(first['id'],record['last_sync'])['since']
    renamed=p.save(profile('Renamed'),profile_id=first['id'],expected_sync=first['last_sync'])
    resumed=p.save({**profile('Renamed'),'resumeData':{'fileName':'synthetic.pdf'}},profile_id=first['id'],expected_sync=renamed['last_sync'])
    assert since(renamed)==since(resumed)==first['last_sync']
    assert p.answer_version(first['id'],first['last_sync'])['digest']==p.answer_version(first['id'],resumed['last_sync'])['digest']
    noted=p.save({**profile('Renamed'),'resumeData':{'fileName':'synthetic.pdf'},'applicationData':{'aiNotes':'Synthetic note'}},
                 profile_id=first['id'],expected_sync=resumed['last_sync'])
    assert since(noted)==noted['last_sync']
    # A pinned older revision whose answer content differs keeps its own revision as the boundary.
    assert since(resumed)==resumed['last_sync']

def test_unknown_answer_history_counts_as_the_current_revision(subject):
    s,_,p=subject;first=p.save(profile())
    renamed=p.save(profile('Renamed'),profile_id=first['id'],expected_sync=first['last_sync'])
    # An older image saves without the sidecar table, or the table is new.
    with s.connect(True) as c:c.execute('DELETE FROM profile_answer_versions')
    p=Profiles(s)
    assert p.answer_version(first['id'],renamed['last_sync'])['since']==renamed['last_sync']
    with s.connect(True) as c:
        c.execute("UPDATE owner_profiles SET last_sync='rolled-back' WHERE id=?",(first['id'],))
    assert p.answer_version(first['id'],'rolled-back')['since']=='rolled-back'
    again=p.save(profile('Again'),profile_id=first['id'],expected_sync='rolled-back')
    assert p.answer_version(first['id'],again['last_sync'])['since']=='rolled-back'


@pytest.mark.parametrize('attachment', [None, '', 'old.pdf', 5, {'legacy': 'shape'}])
def test_profile_list_matches_committed_metadata_after_index_upgrade_and_external_edits(subject, attachment):
    import json

    store, _, profiles = subject
    first, second = [profiles.save(profile(name)) for name in ('First', 'Second')]
    def check():
        with store.connect(read_only=True) as c:
            expected = []
            for row in c.execute("""SELECT p.id,p.last_sync,t.tag,t.is_default,
                    json_extract(p.profile,'$.profileName') AS name,
                    json_extract(p.profile,'$.resumeData.fileName') AS filename FROM owner_profiles p NOT INDEXED
                    LEFT JOIN profile_tags t USING(id) WHERE p.deleted=0 ORDER BY p.rowid"""):
                name = row['filename']
                expected.append(dict(id=row['id'], last_sync=row['last_sync'], profileName=row['name'],
                                     tag=row['tag'], isDefault=bool(row['is_default']),
                                     resumeFileName=name if isinstance(name, str) and name else None))
        assert profiles.list() == expected
    with sqlite3.connect(store.path) as c:
        c.execute('DROP INDEX owner_profiles_list')
        c.execute('UPDATE owner_profiles SET profile=? WHERE id=?', (
            json.dumps({**profile('Imported'), 'resumeData': {'fileName': attachment}}), first['id']))
    profiles = Profiles(store)
    check()
    with sqlite3.connect(store.path) as c:
        c.execute("UPDATE owner_profiles SET profile=json_set(profile,'$.profileName','Edited') WHERE id=?", (first['id'],))
    check()
    profiles.set_meta(second['id'], tag='internship', make_default=True)
    check()
    profiles.delete(first['id'], expected_sync=first['last_sync'])
    check()
