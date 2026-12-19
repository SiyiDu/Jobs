import time

from starlette.testclient import TestClient

from jobs_radar import role_scope, title_levels
from jobs_radar.board import Board
from jobs_radar.company_directions import set_direction
from jobs_radar.server import create_server
from jobs_radar.store import Store
from jobs_radar.web import WebAccess
from judged import judge_families
from test_auth_mcp import ORIGIN, connect, rpc
from test_store import observation


def test_native_board_matches_web_membership_tiers_and_order(tmp_path):
    store = Store(tmp_path / 'schedule.sqlite')
    now = time.time()

    def job(key, posted_at, **overrides):
        return {**observation(url=f'https://example.org/fixture/{key}'),
                'source_id': key, 'posted_at': posted_at, 'title': 'Software Engineer, New Grad',
                'source_url': f'https://example.org/list/{key}', **overrides}

    visible = [
        job('target', now - 60, company='Fixture Payments'),
        job('peer', now - 60),
        job('older', now - 90 * 86400),
        job('unknown-one', None, title='Hardware Engineer'),
        job('unknown-two', None, title='Hardware Engineer'),
        job('started', now - 90, company='Fixture Payments'),
        job('reopened', now - 120),
    ]
    store.ingest('simplify:newgrad', [*visible,
        job('submitted', now - 20),
        job('uncertain', now - 20),
        job('trash', now - 20),
        job('future', now + 86400),
        job('inactive', now - 20, active=False),
        job('foreign', now - 20, locations=['Toronto, Canada']),
    ], 'seed')
    store.ingest('simplify:internship', [job('intern', now - 10, kind='internship')], 'seed')
    store.ingest('jobright:newgrad:us:swe', [job('outside', now - 10, source='jobright')], 'seed')
    set_direction(store, 'Fixture Payments', 'fintech_payments', 0)
    judge_families(store, {'Hardware Engineer': 'hardware'})
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES('title_level',?,'Software Engineer, New Grad','new_grad',0.99,0)",
                  (title_levels.POLICY,))
        ids = {row['source_id']: row['job_id'] for row in c.execute('SELECT source_id,job_id FROM observations')}
        for key, state in [('started','needs_input'), ('reopened','not_started'), ('submitted','submitted'),
                           ('uncertain','submitted_unconfirmed')]:
            c.execute('UPDATE applications SET status=?,version=1 WHERE job_id=?', (state, ids[key]))
    trashed = next(row for row in Board(store).list(status='unsubmitted')['jobs'] if row['id'] == ids['trash'])
    evidence = [{'url': trashed['apply_url'], 'quote': trashed['title'], 'observed_at': '2026-01-01T00:00:00Z'}]
    Board(store).review(ids['trash'], 'newgrad', 'trash', 'manual', 'Synthetic removal', evidence,
                        trashed['fingerprint'], trashed['review_version'], 'fixture-trash', actor='web-owner')

    with TestClient(create_server(store, ORIGIN).streamable_http_app(), base_url=ORIGIN) as client:
        assert client.post('/mcp').status_code == 401
        token, _ = connect(client, store, scopes='jobs:read')
        access = token['access_token']
        tools = rpc(client, access, 'tools/list').json()['result']['tools']
        tool = next(row for row in tools if row['name'] == 'list_board_jobs')
        assert tool['annotations']['readOnlyHint'] is True
        sid = client.get('/api/session').json()['request_id']
        WebAccess(store, ORIGIN).approve(sid)
        web = client.get('/api/jobs?kind=newgrad&status=unsubmitted').json()

        def call(**filters):
            return rpc(client, access, 'tools/call', {
                'name': 'list_board_jobs', 'arguments': {'kind': 'newgrad', **filters},
            }).json()['result']

        def listing(**filters):
            result = call(**filters)
            assert not result.get('isError'), result
            return result['structuredContent']

        page = listing()
        expected = {ids[row['source_id']] for row in visible}
        web_tiers = {row['id']: row['tier'] for row in web['jobs']}
        assert {row['id']: row['tier'] for row in page['jobs']} == web_tiers
        assert set(web_tiers) == expected and page['total'] == len(expected)
        assert [web_tiers[ids[key]] for key in ('target','peer','unknown-one')] == [1, 2, 3]
        assert [row['id'] for row in page['jobs']] == [row['id'] for row in web['jobs']]
        assert [row['tier'] for row in page['jobs']] == [1, 1, 2, 2, 2, 3, 3]
        assert page['jobs'][0]['apply_url'].startswith('https://example.org/fixture/')
        assert page['jobs'][0]['source_url'].startswith('https://example.org/list/')
        assert 'all_sources' not in page['jobs'][0] and 'application_detail' not in page['jobs'][0]
        overview = client.get('/api/jobs?kind=newgrad&view=week').json()
        # The initial 90-day backlog posting predates this discovery window.
        recent = listing(added_since=overview['added_since'])
        assert overview['destinations']['待投'] == recent['total'] == len(expected) - 1
        assert overview['destinations']['已尝试待确认'] == 2
        assert overview['destinations']['已删除'] == 1
        assert sum(overview['destinations'].values()) == overview['unique'] <= overview['source_rows']
        assert sum(overview['analysis'].values()) == sum(overview['tiers']) == recent['total']
        assert listing(weekly=True, limit=1)['week']['tiers'] == overview['tiers']
        assert listing(added_since=now+100)['total'] == 0
        assert 'ranking' not in tool['inputSchema']['properties']
        assert call(cursor=listing(limit=1)['next_cursor'], added_since=now)['isError']
        started = listing(tiers=[2, 1, 1], status='started')['jobs']
        assert [(row['id'], row['status'], row['started']) for row in started] == [
            (ids['started'], 'needs_input', True), (ids['reopened'], 'not_started', True),
        ]
        assert [row['id'] for row in listing(tiers=[1], status='not_started')['jobs']] == [ids['target']]
        assert [row['id'] for row in listing(kind='internship')['jobs']] == [ids['intern']]
        assert listing(tiers=[3])['total'] == 2
        assert call(limit=0)['isError'] and call(tiers=[])['isError']

        first = listing(limit=1)
        cursor = first['next_cursor']
        assert call(cursor=cursor, tiers=[3])['isError']
        assert call(cursor='bad')['isError']
        visited = [first['jobs'][0]['id']]
        # Progress can remove a previously fetched row between calls.
        Board(store).mark_submitted(visited[0], 0, 'Synthetic receipt', 'fixture-receipt', kind='newgrad')
        while cursor:
            following = listing(limit=1, cursor=cursor)
            assert following['total'] == len(expected) - 1
            visited.extend(row['id'] for row in following['jobs'])
            cursor = following['next_cursor']
        assert visited == [row['id'] for row in page['jobs']]


def test_unfiltered_schedule_equals_union_of_all_tiers_in_board_order(tmp_path):
    from jobs_radar import board_query
    store = Store(tmp_path/'tiers.sqlite')
    titles = ['Software Engineer', 'Machine Learning Engineer', 'Other', 'Software Engineer, Graphics']
    rows = [{**observation(url=f'https://example.org/{i}', company='Fixture Payments'), 'title': titles[i % 4], 'source_id': str(i), 'posted_at': None if i % 3 == 0 else 100 + i % 2}
            for i in range(11)]
    store.ingest('simplify:newgrad', rows, 'seed')
    def all_pages(tiers, limit):
        jobs = []
        cursor = None
        while True:
            result = board_query.schedule(store, kind='newgrad', tiers=tiers, status='unsubmitted', limit=limit, cursor=cursor)
            jobs.extend(result['jobs'])
            cursor = result['next_cursor']
            if cursor is None:
                assert len(jobs) == result['total']
                return jobs
            assert len(jobs) < result['total']
    set_direction(store, 'Fixture Payments', 'fintech_payments', 0)
    judge_families(store, {titles[1]: 'ai_ml', titles[2]: 'hardware'})
    with store.connect(True) as c:
        c.executemany("INSERT INTO decisions VALUES('title_level',?,?,'new_grad',0.99,0)",
                      [(title_levels.POLICY, t) for t in titles])
        c.execute("INSERT INTO decisions VALUES('development_scope',?,json_array(?,NULL),'general',0.99,0)",
                  (role_scope.POLICY, titles[0]))
    parts = [job for tier in (1,2,3) for job in all_pages([tier], 2)]
    assert {job['tier'] for job in parts} == {1,2,3}
    ordered = sorted(parts, key=lambda job: (job['tier'], job['title'] != titles[0], -job['added_at'], job['id']))
    assert parts == ordered
    assert [job['id'] for job in ordered] == [job['id'] for job in Board(store).list()['jobs']]
    for tiers in (None, [1,2,3], [3,1,3,2]):
        for limit in (1,3,11):
            assert all_pages(tiers,limit) == ordered
