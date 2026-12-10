import json
import time

import httpx

from jobs_radar.board import Board
from jobs_radar.luna_screening import run
from jobs_radar.screening_progress import ScreeningProgress
from jobs_radar.store import Store
from test_store import observation


def seed(tmp_path):
    store=Store(tmp_path/'compact.sqlite')
    for kind in ('internship','newgrad'):
        store.ingest('simplify:'+kind,[{
            **observation(company=company,url=f'https://example.org/{kind}/{i}'),
            'source_id':str(i),'kind':kind,'source_url':'https://example.org/source',
            'title':'Software Engineer','locations':[location], 'section':section,
        } for i,(company,location,section) in enumerate([
            ('xAI','Palo Alto, CA','Other'),('Duolingo','Pittsburgh, PA','Other'),
            ('General Motors','Austin, TX','FAANG+'),('Unfamiliar Company','Seattle, WA',''),
        ])],'seed',scoped_only=True)
    ScreeningProgress(store).initialize(time.time()-10)
    return store,Board(store)


def model(request):
    payload=json.loads(request.content);rows=json.loads(payload['input'])
    result={'jobs':{r['id']:{'decision':'keep','reason':'岗位方向符合',
                             'evidence_index':r['evidence_choices'].index(r['title'])} for r in rows}}
    return httpx.Response(200,json={'status':'completed','output':[{'content':[
        {'type':'output_text','text':json.dumps(result)}]}]})


def test_scheduled_screening_no_longer_asks_for_the_company_selection(tmp_path):
    store,board=seed(tmp_path)
    calls=[]
    def handler(request):
        calls.append(json.loads(json.loads(request.content)['input']));return model(request)
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result=run(store,client=client)
    assert 'companies' not in result and result['status']=='complete'
    assert len(calls)==1 and len(calls[0])==8 and not any(r['id'].startswith('company_') for r in calls[0])


def mark(board,row):
    board.review(row['id'],row['kind'],'keep','eligible','Matching occupation',[],row['fingerprint'],row['review_version'],'tag-'+row['id']+'-'+row['kind'])
