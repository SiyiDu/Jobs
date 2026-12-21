"""Read-path regressions: indexed browsing, current writes, bounded hydration."""
import json
import sqlite3
import time
from datetime import datetime, timezone
from contextlib import contextmanager

import pytest
from jobs_radar.board import Board
from jobs_radar.store import Store
from jobs_radar.management import Management
from jobs_radar.application_records import counts
from test_store import observation


def source(i=0, **changes):
    return {**observation(url=f'https://example.org/role/{i}'), 'source_id':str(i),
            'kind':'newgrad','posted_at':time.time()-1000, **changes}


def test_first_collection_survives_source_cleanup_and_rediscovery(tmp_path, monkeypatch):
    now=time.time();first=now;monkeypatch.setattr(time,'time',lambda:now)
    store=Store(tmp_path/'rediscovery.sqlite');board=Board(store)
    row=source();store.ingest('simplify:newgrad',[row],'first')
    jid=board.list()['jobs'][0]['id']
    with store.connect(True) as c:
        c.execute('DELETE FROM search_index WHERE job_id=?',(jid,))
        c.execute('DELETE FROM observations WHERE job_id=?',(jid,))
    now+=2*86400
    store.ingest('simplify:newgrad',[{**row,'posted_at':now-10}],'rediscovered')
    assert board.list()['jobs'][0]['added_at']==first
    assert board.list(added_since=first+86400)['total']==0
    # A full version-triggered index rebuild must retain the same timestamp.
    with store.connect(True) as c:
        c.execute('DELETE FROM board_index_version')
    assert Board(Store(store.path)).list()['jobs'][0]['added_at']==first


@pytest.mark.parametrize('stream,kind',[
    ('simplify:newgrad','newgrad'),
    ('simplify:internship','internship'),
    ('jobright:newgrad:us:swe','newgrad'),
])
def test_first_collection_uses_all_sources_even_outside_current_kind_or_scope(tmp_path,stream,kind):
    store=Store(tmp_path/'earliest.sqlite');board=Board(store)
    row=source();store.ingest('simplify:newgrad',[row],'current')
    rows=[{**row,'source_id':'older','kind':kind}]
    if stream=='simplify:newgrad': rows.append(row)
    store.ingest(stream,rows,'other')
    earliest=time.time()-7*86400
    with store.connect(True) as c:
        c.execute("UPDATE observations SET first_seen=?,present=0 WHERE source_id='older'",(earliest,))
    assert board.list()['jobs'][0]['added_at']==earliest


def test_collection_order_is_identical_with_without_range_and_across_pages(tmp_path,monkeypatch):
    now=time.time();start=now;monkeypatch.setattr(time,'time',lambda:now)
    store=Store(tmp_path/'dates.sqlite');board=Board(store)
    earlier=source(1,posted_at=start-10)
    store.ingest('simplify:newgrad',[earlier],'earlier')
    now+=86400
    later=[source(i,posted_at=start-60*86400) for i in (2,3)]
    store.ingest('simplify:newgrad',[earlier,*later],'later')
    expected=board.list(status='unsubmitted')['jobs']
    assert [r['added_at'] for r in expected]==[now,now,start]
    assert [r['id'] for r in expected[:2]]==sorted(r['id'] for r in expected[:2])
    for filters in ({},{'added_since':start},{'added_before':now+1},
                    {'added_since':start,'added_before':now+1}):
        rows=[board.list(status='unsubmitted',page=p,page_size=1,**filters)['jobs'][0] for p in (1,2,3)]
        assert [r['id'] for r in rows]==[r['id'] for r in expected]
    assert board.list(added_since=now,added_before=now+1)['total']==2
    assert board.list(added_since=start,added_before=now)['total']==1
    # Updating the publisher's date must not move a previously collected job.
    store.ingest('simplify:newgrad',[{**earlier,'posted_at':now-1},*later],'publication-updated')
    assert [r['id'] for r in board.list()['jobs']]==[r['id'] for r in expected]


def test_location_tie_breaker_preserves_membership_and_classes(tmp_path):
    store = Store(tmp_path/'location.sqlite')
    store.ingest('simplify:newgrad', [source(i, locations=[f'City {i}']) for i in range(3)], 'fixture')
    board = Board(store)
    original = board.list()['jobs']
    preferred = board.list(preferred_location=original[-1]['locations'][0].lower())['jobs']
    assert preferred[0]['id'] == original[-1]['id']
    assert {(j['id'],j['tier']) for j in original} == {(j['id'],j['tier']) for j in preferred}


def test_repeated_lists_and_counts_do_not_rebuild_sources_or_query_each_progress(tmp_path, monkeypatch):
    store=Store(tmp_path/'indexed.sqlite');board=Board(store)
    sources=[source(i) for i in range(170)]
    store.ingest('simplify:newgrad',sources,'seed')
    def unexpected(*args,**kwargs):
        pytest.fail('Browsing and unchanged ingestion must reuse stored job fields')
    monkeypatch.setattr('jobs_radar.board.fingerprint',unexpected)
    statements=[];changes=[];connect=store.connect
    @contextmanager
    def traced(*args,**kwargs):
        with connect(*args,**kwargs) as c:
            c.set_trace_callback(statements.append)
            yield c
            changes.append(c.total_changes)
    monkeypatch.setattr(store,'connect',traced)
    store.ingest('simplify:newgrad',sources,'unchanged')
    assert sum(changes) <= 2*len(sources)+1  # job and source last_seen, plus stream health
    statements.clear()
    first=board.list(status='recent',page_size=7)
    first['jobs'][0]['locations'].append('Never retained')
    second=board.list(status='recent',page_size=7,page=2)
    assert first['total']==second['total']==170
    assert len(first['jobs'])==len(second['jobs'])==7
    assert not {r['id'] for r in first['jobs']} & {r['id'] for r in second['jobs']}
    assert all('Never retained' not in r['locations'] for r in board.list(status='recent',page_size=7)['jobs'])
    assert not any('SELECT progress FROM applications WHERE job_id=' in sql for sql in statements)
    assert len([sql for sql in statements if sql.lstrip().upper().startswith(('SELECT','WITH'))])<70


def test_source_changes_from_another_connection_and_rollback_are_immediate(tmp_path):
    store=Store(tmp_path/'writes.sqlite');board=Board(store)
    row=source();store.ingest('simplify:newgrad',[row],'seed')
    jid=board.list()['jobs'][0]['id']
    with sqlite3.connect(store.path) as c:
        c.execute('UPDATE observations SET payload=? WHERE job_id=?',(json.dumps({**row,'title':'Backend Developer'}),jid))
    assert board.list(text='Backend')['total']==1
    assert board.list(text='Software')['total']==0
    with pytest.raises(RuntimeError):
        with store.connect(True) as c:
            c.execute('UPDATE observations SET payload=? WHERE job_id=?',(json.dumps({**row,'title':'Rolled back'}),jid))
            raise RuntimeError('abort writer')
    assert board.list(text='Backend')['total']==1
    other=Store(store.path)
    with other.connect(True) as c:
        c.execute("UPDATE applications SET status='submitted',version=version+1 WHERE job_id=?",(jid,))
    assert board.list(status='unsubmitted')['total']==0
    assert board.list(status='submitted')['total']==1


def test_future_source_and_expired_undo_are_rechecked_without_a_write(tmp_path,monkeypatch):
    from jobs_radar.board_query import schedule
    from jobs_radar.request_budget import DEADLINE
    now=time.time();monkeypatch.setattr(time,'time',lambda:now)
    store=Store(tmp_path/'clock.sqlite');board=Board(store)
    store.ingest('simplify:newgrad',[source(posted_at=now+20)],'future')
    assert board.list(status='recent')['total']==0
    with store.connect(True) as writer:
        now+=21
        token=DEADLINE.set(time.monotonic()+1)
        try:
            assert board.list(status='unsubmitted')['jobs']==[]
            assert board.list(count_only=True)['total']==0
            assert schedule(store,kind='newgrad',tiers=None,status='unsubmitted',limit=1,cursor=None)['total']==0
            assert writer.execute('SELECT 1 FROM board_refresh WHERE due<=?',(now,)).fetchone()
        finally:
            DEADLINE.reset(token)
    row=board.list(status='recent')['jobs'][0]
    board.mark_submitted(row['id'],0,'Synthetic successful application','clock-receipt')
    assert board.list(status='submitted')['jobs'][0]['can_undo_submission']
    now+=86400
    assert not board.list(status='submitted')['jobs'][0]['can_undo_submission']


def test_header_counts_do_not_build_records_and_light_snapshot_omits_progress(tmp_path,monkeypatch):
    store=Store(tmp_path/'totals.sqlite');management=Management(store)
    now=time.time();today=now-3600;week=today-3*86400
    store.ingest('simplify:newgrad',[source(i) for i in range(5)],'seed')
    with store.connect(True) as c:
        ids=[r[0] for r in c.execute('SELECT job_id FROM applications ORDER BY job_id')]
        for jid,stamp,deleted in zip(ids,[now-10,today-10,week-10,now+100,now-10],[0,0,0,0,1]):
            c.execute('UPDATE applications SET record=?,deleted=? WHERE job_id=?',
                (json.dumps({'date':datetime.fromtimestamp(stamp,timezone.utc).isoformat()}),deleted,jid))
    monkeypatch.setattr('jobs_radar.application_records.read',lambda *args:pytest.fail('No full application history'))
    assert counts(store,today,week)=={'today':1,'week':2}
    assert 'appliedList' not in management.snapshot(include_applications=False)
    for start in (float('nan'),float('inf'),now+86400):
        with pytest.raises(ValueError):counts(store,start,week)


@pytest.mark.parametrize('path,method',[('/api/jobs','list')])
def test_slow_board_reads_do_not_block_session_requests(tmp_path,monkeypatch,path,method):
    from threading import Event
    from concurrent.futures import ThreadPoolExecutor
    from starlette.testclient import TestClient
    from jobs_radar.server import create_server
    from jobs_radar.web import WebAccess
    store=Store(tmp_path/'threads.sqlite');origin='https://radar.test'
    server=create_server(store,origin)
    entered=Event();release=Event();original=getattr(Board,method)
    def slow(self,*args,**kwargs):
        entered.set()
        assert release.wait(5)
        return original(self,*args,**kwargs)
    with TestClient(server.streamable_http_app(),base_url=origin,headers={'X-Jobs-Protocol':'2'}) as client:
        rid=client.get('/api/session').json()['request_id'];WebAccess(store,origin).approve(rid)
        monkeypatch.setattr(Board,method,slow)
        with ThreadPoolExecutor(max_workers=2) as pool:
            request=pool.submit(client.get,path)
            try:
                assert entered.wait(2)
                session=pool.submit(client.get,'/api/session').result(timeout=1)
                assert session.json()['authenticated']
            finally:
                release.set()
            assert request.result(timeout=2).status_code==200


def test_summary_endpoint_keeps_auth_and_does_not_serialize_application_records(tmp_path,monkeypatch):
    from starlette.testclient import TestClient
    from jobs_radar.server import create_server
    from jobs_radar.web import WebAccess
    store=Store(tmp_path/'api.sqlite');origin='https://radar.test'
    server=create_server(store,origin)
    with TestClient(server.streamable_http_app(),base_url=origin,headers={'X-Jobs-Protocol':'2'}) as client:
        path='/api/application-counts?today=1&week=0'
        assert client.get(path).status_code==401
        assert client.get('/api/manage/state?applications=0').status_code==401
        rid=client.get('/api/session').json()['request_id'];WebAccess(store,origin).approve(rid)
        assert client.get(path).json()=={'today':0,'week':0}
        monkeypatch.setattr('jobs_radar.application_records.read',lambda *args:pytest.fail('Full history on a lightweight read'))
        assert 'appliedList' not in client.get('/api/manage/state?applications=0').json()
        assert client.get('/api/application-counts?today=nan&week=0').status_code==400


def test_compact_board_counts_equal_filtered_rows_across_views_and_pages(tmp_path):
    from collections import Counter
    from itertools import product

    store = Store(tmp_path / 'membership.sqlite')
    board = Board(store)
    rows = [source(i, title=f'Engineer {i % 2}', company=f'Team {i % 3}',
                   locations=['Toronto, Canada'] if i % 4 == 0 else ['New York, NY'])
            for i in range(16)]
    store.ingest('simplify:newgrad', rows, 'seed')
    with store.connect(True) as c:
        ids = {int(r[0]): r[1] for r in c.execute('SELECT source_id,job_id FROM observations')}
        states = ('not_started', 'submitted', 'needs_input', 'submitted_unconfirmed')
        for i, jid in ids.items():
            c.execute('UPDATE applications SET status=?,version=? WHERE job_id=?', (states[i % 4], i % 3, jid))
    for status, text, exclude in product(('not_started', 'recent', 'submitted', 'unsubmitted', 'needs_input'),
                                         ('', 'Engineer 1'), ('', 'Team 2')):
        filters = dict(status=status, text=text, exclude_companies=exclude)
        all_rows = board.list(**filters, page_size=100)['jobs']
        counts = dict(submitted=0, not_started=0)
        counts.update(Counter(r['status'] for r in all_rows))
        assert board.list(**filters, count_only=True) == {'total': len(all_rows), 'application_counts': counts}
        for page in (1, 2):
            result = board.list(**filters, page=page, page_size=2)
            assert result['total'] == len(all_rows)
            assert result['application_counts'] == counts
            assert result['jobs'] == all_rows[(page - 1) * 2:page * 2]


def test_count_route_uses_normal_access_and_filters_without_ranking(tmp_path, monkeypatch):
    from starlette.testclient import TestClient
    from jobs_radar import board_query
    from jobs_radar.server import create_server
    from jobs_radar.web import WebAccess
    store = Store(tmp_path / 'counts.sqlite')
    store.ingest('simplify:newgrad', [source()], 'seed')
    origin = 'https://radar.test'
    with TestClient(create_server(store, origin).streamable_http_app(), base_url=origin) as client:
        path = '/api/jobs?status=unsubmitted'
        assert client.get(path + '&count_only=1').status_code == 401
        rid = client.get('/api/session').json()['request_id']
        WebAccess(store, origin).approve(rid)
        page = client.get(path).json()
        assert page == client.get(path + '&count_only=0').json()
        assert client.get(path + '&count_only=false').status_code == 400
        def unexpected(*args, **kwargs):
            pytest.fail('A count query tried to rank or hydrate a page')
        monkeypatch.setattr(board_query, 'hydrate', unexpected)
        monkeypatch.setattr(board_query, 'recent_by_company', unexpected)
        assert client.get(path + '&count_only=1').json() == {
            'total': page['total'], 'application_counts': page['application_counts']}


def index_version(directory):
    """Only derivation, schema and trigger changes invalidate materialized fields."""
    import ast
    import hashlib
    from jobs_radar.scope import STREAM_IDS
    digest = hashlib.sha256()
    # Include helpers reachable from the schema or materializer. A presentation
    # helper in the same file should never invalidate every stored row.
    for name, roots in (
        ('board_index', {'initialize', 'refresh'}),
        ('posting_fields', {'fingerprint', 'safe_url'}),
        ('geography', {'non_us_only', 'screening_locations'}),
        ('intern_companies', {'normalize_company'}),
    ):
        module = ast.parse((directory / (name + '.py')).read_bytes())
        module.body = [node for node in module.body if not (
            isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'VERSION' for t in node.targets))]
        functions = {node.name: node for node in module.body if isinstance(node, ast.FunctionDef)}
        needed = roots.copy()
        # Keep imports, constants and any module-level effects conservatively.
        pending = [node for node in module.body if not isinstance(node, ast.FunctionDef)]
        pending.extend(functions[key] for key in roots)
        while pending:
            for ref in ast.walk(pending.pop()):
                if isinstance(ref, ast.Name) and ref.id in functions and ref.id not in needed:
                    pending.append(functions[ref.id])
                    needed.add(ref.id)
        for node in module.body:
            if isinstance(node, ast.FunctionDef) and node.name not in needed and not node.decorator_list:
                continue
            if isinstance(node, ast.FunctionDef) and ast.get_docstring(node):
                node.body = node.body[1:]
            digest.update(ast.dump(node, include_attributes=False).encode())
    countries = json.loads((directory / 'profile.schema.json').read_bytes())['x-uiOptions']['countries']
    digest.update(json.dumps([STREAM_IDS, countries], ensure_ascii=False).encode())
    return 'board-index-v2:' + digest.hexdigest()


def test_index_version_tracks_derivation_not_presentation(tmp_path):
    from jobs_radar import board_index
    from pathlib import Path
    import shutil
    for file in ('board_index.py', 'posting_fields.py', 'geography.py', 'intern_companies.py',
                 'profile.schema.json'):
        shutil.copy(Path(board_index.__file__).with_name(file), tmp_path)
    version = index_version(tmp_path)
    # Review the projection version when derivation changes. This fingerprint
    # is a test fixture only and must never cause a production rebuild.
    assert version == 'board-index-v2:20f34f1f0a4928a9e25f573c67b8a821053aa3c6d2304137218c81a5d8388fa6'
    (tmp_path / 'board.py').write_text('presentation = 2')
    index = tmp_path / 'board_index.py'
    index.write_text(index.read_text() + '\ndef unused_display(): return None\n')
    assert index_version(tmp_path) == version
    rules = tmp_path / 'posting_fields.py'
    rules.write_text(rules.read_text() + '\n# Documentation update\n')
    schema = tmp_path / 'profile.schema.json'
    profile = json.loads(schema.read_text())
    profile['title'] = 'New title'
    schema.write_text(json.dumps(profile))
    assert index_version(tmp_path) == version
    profile['x-uiOptions']['countries'].append('Example')
    schema.write_text(json.dumps(profile))
    assert index_version(tmp_path) != version
    profile['x-uiOptions']['countries'].pop()
    schema.write_text(json.dumps(profile))
    assert index_version(tmp_path) == version
    rules.write_text(rules.read_text().replace('sponsorship', 'eligibility'))
    assert index_version(tmp_path) != version


def test_batch_reingest_preserves_duplicate_order_and_reappearance(tmp_path):
    store = Store(tmp_path / 'feed.sqlite')
    stream = 'simplify:newgrad'
    rows = [source(i) for i in range(30)]
    store.ingest(stream, rows, 'first')
    store.ingest(stream, rows[1:], 'gone')
    earlier = dict(rows[0], posted_at=rows[0]['posted_at'] - 200, time_precision='approximate_day')
    later = dict(rows[0], title='Updated role', time_precision='approximate_day')
    store.ingest(stream, [earlier, later, later, *rows[1:]], 'back')
    with store.connect(read_only=True) as c:
        assert c.execute('SELECT count(*) FROM observations WHERE present=1').fetchone()[0] == len(rows)
        value = json.loads(c.execute("SELECT payload FROM observations WHERE source_id='0'").fetchone()[0])
        assert value['title'] == later['title']
        assert value['posted_at'] == earlier['posted_at']
        assert c.execute('SELECT count(*) FROM board_refresh').fetchone()[0] == 0
