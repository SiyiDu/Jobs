from starlette.testclient import TestClient
from jobs_radar.server import create_server
from jobs_radar.web import WebAccess
from jobs_radar.company_directions import set_direction
from judged import judge_families
from test_compact_screening import seed, mark


def test_target_direction_companies_rank_first_without_narrowing_the_list(tmp_path):
    store,board=seed(tmp_path)
    judge_families(store)
    for kind in ('newgrad','internship'):
        for row in board._rows(kind): mark(board,row,row['company']=='General Motors')
    # The selection list no longer ranks roles; the companies' directions do.
    set_direction(store,'Duolingo','consumer_internet',0)
    set_direction(store,'xAI','ai_products_infrastructure',0)
    jobs=board.list(kind='internship')['jobs']
    assert len(jobs)==4
    assert [(r['company'],r['tier']) for r in jobs[:2]]==[('Duolingo',1),('xAI',2)]
    assert [r['tier'] for r in jobs[2:]]==[2,2]
    assert jobs[0]['company_direction']=={'direction':'consumer_internet','label':'消费互联网','target':True,'ai':False,'set_by':'owner'}
    assert all(r['company_direction'] is None for r in jobs[2:])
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
