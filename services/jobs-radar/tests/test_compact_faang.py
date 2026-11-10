from starlette.testclient import TestClient
from jobs_radar.server import create_server
from jobs_radar.web import WebAccess
from test_compact_screening import seed, mark


def test_selected_companies_rank_first_without_narrowing_the_list(tmp_path):
    store,board=seed(tmp_path)
    selected={'xAI','Duolingo'}
    for kind in ('newgrad','internship'):
        for row in board._rows(kind): mark(board,row,row['company'] in selected)
    jobs=board.list(kind='internship')['jobs']
    assert len(jobs)==4
    assert [r['tier'] for r in jobs]==[1,1,2,2]
    assert {r['company'] for r in jobs[:2]}==selected
    assert board.list(kind='internship',group='faang')['total']==1
    assert board.list(kind='internship',exclude_companies='xAI')['total']==3
    before=store.progress()
    origin='http://127.0.0.1:8796'
    with TestClient(create_server(store,origin).streamable_http_app(),headers={'X-Jobs-Protocol':'2'},base_url=origin) as client:
        WebAccess(store,origin).approve(client.get('/api/session').json()['request_id'])
        # A page opened before this change still sends its old switches.
        params={'company_newgrad':'','company_internship':'1','region':'focus_remote','page_size':1}
        counts=client.get('/api/filter-counts',params=params).json()
        assert counts['total']==8
        for kind in ('newgrad','internship'):
            result=client.get('/api/jobs',params={**params,'kind':kind}).json()
            assert result['total']==counts[kind]['total']==4
            assert len(result['jobs'])==1
    assert store.progress()==before
