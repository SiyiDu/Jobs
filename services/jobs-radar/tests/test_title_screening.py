import json
import time

import httpx
import pytest

from jobs_radar.board import Board
from jobs_radar.identity import identity, stable_id
from jobs_radar.luna_provider import MODEL
from jobs_radar.luna_screening import run
from jobs_radar.screening_progress import ScreeningProgress
from jobs_radar.store import Store
from test_store import observation

# Titles the removed title patterns deleted at sync, and rewordings they missed.
TITLE_RULES = ['Data Science Intern', 'Data Analyst Intern - Summer 2027', 'Software PhD Internships',
               'Postdoctoral Researcher', 'Software Engineer - U.S. Citizenship Required']
REWORDED = ['Analyst, Data & Insights', 'Scientist (Data), New Grad', 'Doctoral Research Intern',
            'Software Engineer (US Citizens Only)']


def row(key,title,kind='internship',**changes):
    return {**observation(url='https://example.org/'+key),'source_id':key,'title':title,'kind':kind,
            'source_url':'https://example.org/source',**changes}


def luna(removed, calls=None):
    """Initial screening that removes the titles in `removed`, quoting each title."""
    def handler(request):
        rows=json.loads(json.loads(request.content)['input'])
        if calls is not None: calls.extend(r['title'] for r in rows)
        jobs={r['id']:{'decision':'trash' if r['title'] in removed else 'keep',
                       'reason':'标题所述岗位属于初筛排除类别' if r['title'] in removed else '岗位方向符合',
                       'evidence_index':r['evidence_choices'].index(r['title'])} for r in rows}
        return httpx.Response(200,json={'status':'completed','output':[{'content':[
            {'type':'output_text','text':json.dumps({'jobs':jobs})}]}]})
    return httpx.Client(transport=httpx.MockTransport(handler))


def seed(tmp_path,titles,kind='internship'):
    store=Store(tmp_path/'titles.sqlite')
    store.ingest('simplify:'+kind,[row(f'r{index}',title,kind) for index,title in enumerate(titles)],'sync',scoped_only=True)
    return store,Board(store)


def test_titles_are_left_to_initial_screening_at_sync(tmp_path):
    store,board=seed(tmp_path,TITLE_RULES+['Machine Learning Engineer'])
    listed=board.list(kind='internship')['jobs']
    assert {j['title'] for j in listed}==set(TITLE_RULES)|{'Machine Learning Engineer'}
    assert {j['screening'] for j in listed}=={'pending'}
    assert board.list(kind='internship',view='trash')['total']==0
    assert store.screen_titles()=={'newgrad':0,'internship':0}


def test_initial_screening_removes_title_rule_roles_with_a_quote_whatever_the_wording(tmp_path):
    store,board=seed(tmp_path,TITLE_RULES+REWORDED+['Machine Learning Engineer'])
    ScreeningProgress(store).initialize(time.time()-10)
    calls=[]
    with luna(set(TITLE_RULES+REWORDED),calls) as client:
        result=run(store,client=client)
    assert result['trash']==len(TITLE_RULES+REWORDED) and result['changed']==0
    assert sorted(calls)==sorted(TITLE_RULES+REWORDED+['Machine Learning Engineer'])
    assert [j['title'] for j in board.list(kind='internship')['jobs']]==['Machine Learning Engineer']
    trash=board.list(kind='internship',view='trash')['jobs']
    assert {j['title'] for j in trash}==set(TITLE_RULES+REWORDED)
    for job in trash:
        assert job['review']['evidence'][0]['quote']==job['title'] and job['review']['reason']=='off_target_role'
        with store.connect() as c:
            assert c.execute("SELECT actor FROM audit WHERE job_id=? AND event='screening' ORDER BY id DESC",
                             (job['id'],)).fetchone()[0]==MODEL


@pytest.mark.parametrize('reason,title',[('data_analyst','Analyst, Data & Insights'),('data_science','Scientist (Data)'),
    ('phd','Doctoral Research Intern'),('citizenship','Software Engineer (US Citizens Only)')])
def test_a_reviewer_removal_needs_a_current_source_quote_not_a_title_pattern(tmp_path,reason,title):
    store,board=seed(tmp_path,[title])
    job=board.list(kind='internship')['jobs'][0]
    def remove(quote,url,key):
        return board.review(job['id'],'internship','trash',reason,'Reviewed title',
            [{'url':url,'quote':quote,'observed_at':'2026-11-13T00:00:00Z'}],job['fingerprint'],0,key)
    with pytest.raises(ValueError):
        remove('Invented wording',job['source_url'],'invented-'+reason)
    with pytest.raises(ValueError):
        remove(title,'https://unrelated.example.org/job','elsewhere-'+reason)
    assert remove(title,job['source_url'],'quoted-'+reason)['state']=='trash'


def test_a_sponsorship_removal_still_needs_the_source_label(tmp_path):
    store,board=seed(tmp_path,['Software Engineer - Visa Sponsorship Unavailable'])
    job=board.list(kind='internship')['jobs'][0]
    with pytest.raises(ValueError,match='source restriction'):
        board.review(job['id'],'internship','trash','no_sponsorship','Title wording',
            [{'url':job['source_url'],'quote':job['title'],'observed_at':'2026-11-13T00:00:00Z'}],job['fingerprint'],0,'no-label')


def test_earlier_title_rule_removals_stay_until_their_sources_change(tmp_path):
    titles={'data_analyst':('Data Analyst Intern','sync-title-rule'),'phd':('Software PhD Internships','sync-degree-rule'),
            'citizenship':('Software Engineer - U.S. Citizenship Required','sync-sponsorship-rule')}
    store,board=seed(tmp_path,[title for title,_ in titles.values()])
    jobs={j['title']:j for j in board._rows('internship')}
    with store.connect(True) as c:
        for reason,(title,actor) in titles.items():
            job=jobs[title]
            c.execute('INSERT OR REPLACE INTO job_screening VALUES(?,?,?,?,?,?,?,?,?,?,0)',
                      (job['id'],'internship','trash',reason,'Earlier title rule','[]',job['fingerprint'],1,time.time()+86400,1))
            c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening',?,1,?)",
                      (job['id'],actor,json.dumps([job['id'],'internship'])))
    assert store.screen_titles()=={'newgrad':0,'internship':0}
    assert {j['title']:j['screening'] for j in board._rows('internship')}=={title:'trash' for title,_ in titles.values()}
    # A changed source reopens the removals whose reason sync re-checks; the
    # occupation removal stays, as before.
    store.ingest('simplify:internship',[row(f'r{index}',title,description='Updated posting')
                                        for index,(title,_) in enumerate(titles.values())],'changed',scoped_only=True)
    assert {j['title']:j['screening'] for j in board._rows('internship')}=={
        'Data Analyst Intern':'trash','Software PhD Internships':'pending','Software Engineer - U.S. Citizenship Required':'pending'}


def test_sync_protects_processed_claimed_and_manually_restored_jobs(tmp_path):
    store=Store(tmp_path/'protected.sqlite');board=Board(store)
    rows=[row(k,'Software Engineer',sponsorship='Does Not Offer Sponsorship') for k in ['submitted','claimed','restored','pending']]
    store.ingest('simplify:internship',rows,'legacy')
    ids={r['source_id']:stable_id(identity(r['apply_url'])) for r in rows}
    board.mark_submitted(ids['submitted'],0,'Owner success receipt','submitted-role')
    with store.connect(True) as c:c.execute("UPDATE applications SET status='in_progress' WHERE job_id=?",(ids['claimed'],))
    j=next(j for j in board._rows('internship') if j['id']==ids['restored'])
    evidence=[{'url':j['source_url'],'quote':'Does Not Offer Sponsorship','observed_at':'2026-09-16T00:00:00Z'}]
    board.review(j['id'],'internship','trash','no_sponsorship','Source label',evidence,j['fingerprint'],0,'delete-restored')
    board.review(j['id'],'internship','restore','','Owner restored',[],j['fingerprint'],1,'restore-role',actor='web-owner')
    with store.connect() as c:
        before=[tuple(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
    assert store.screen_titles()=={'newgrad':0,'internship':1}
    assert store.screen_titles()=={'newgrad':0,'internship':0}
    store.ingest('simplify:internship',rows,'resync',scoped_only=True)
    with store.connect() as c:
        assert before==[tuple(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        assert c.execute("SELECT state FROM job_screening WHERE job_id=?",(ids['restored'],)).fetchone()[0]=='keep'


def test_new_title_gate_failure_rolls_back_source_snapshot(tmp_path,monkeypatch):
    import jobs_radar.screening as screening
    store=Store(tmp_path/'rollback.sqlite')
    def fail(*args):
        raise RuntimeError('Simulated screening failure')
    monkeypatch.setattr(screening,'screen_titles',fail)
    with pytest.raises(RuntimeError):
        store.ingest('simplify:internship',[row('ds','Data Science Intern')],'sync',scoped_only=True)
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM jobs').fetchone()[0]==0


def test_no_code_matches_title_wording_to_remove_roles():
    from pathlib import Path
    import jobs_radar.screening as screening
    import jobs_radar.sponsorship as sponsorship
    import jobs_radar.education as education
    assert not hasattr(screening,'title_reason') and not hasattr(sponsorship,'title_citizenship')
    assert not any(hasattr(education,name) for name in ('PHD','POSTDOC','LOWER_DEGREE'))
    source=Path(__file__).resolve().parents[1]/'jobs_radar'
    for name in ('screening.py','sponsorship.py'):
        assert 'import re' not in (source/name).read_text().splitlines()
    board=(source/'board.py').read_text()
    assert 'data\\s+analyst' not in board and 'data\\s+scien' not in board


def test_semantic_judgment_accepts_unlisted_occupation_and_stays_suppressed(tmp_path):
    store=Store(tmp_path/'semantic.sqlite');board=Board(store)
    source=row('unlisted','Brand Storytelling Associate','newgrad')
    store.ingest('simplify:newgrad',[source],'seed',scoped_only=True)
    assert store.screen_titles()=={'newgrad':0,'internship':0}
    job=board.list()['jobs'][0]
    evidence=[{'url':job['source_url'],'quote':job['title'],'observed_at':'2026-09-17T00:00:00Z'}]
    result=board.review(job['id'],'newgrad','trash','off_target_role',
        'This occupation creates brand communications rather than technical engineering or research.',
        evidence,job['fingerprint'],0,'semantic-unlisted-role')
    assert result['state']=='trash'
    store.ingest('simplify:newgrad',[source],'resync',scoped_only=True)
    assert not board.list()['jobs']
    assert store.get_jobs([job['id']])[0]['status']=='not_started'


@pytest.mark.parametrize('quote,url',[
    ('Invented responsibilities','https://github.com/SimplifyJobs/New-Grad-Positions'),
    ('AI Video Creator & Editor','https://unrelated.example.org/job'),
])
def test_semantic_removal_rejects_unanchored_evidence(tmp_path,quote,url):
    store=Store(tmp_path/'evidence.sqlite');board=Board(store)
    store.ingest('simplify:newgrad',[row('creator','AI Video Creator & Editor','newgrad')],'seed')
    job=board.list()['jobs'][0]
    with pytest.raises(ValueError,match='exact current title'):
        board.review(job['id'],'newgrad','trash','off_target_role','Content creation, not technical development',
            [{'url':url,'quote':quote,'observed_at':'2026-09-17T00:00:00Z'}],job['fingerprint'],0,'bad-evidence-key')
    assert board.list()['jobs'][0]['screening']=='pending'


def test_semantic_review_preserves_mixed_occupations(tmp_path):
    store=Store(tmp_path/'conflict.sqlite');board=Board(store)
    source=row('mixed','AI Video Creator & Editor','newgrad')
    store.ingest('simplify:newgrad',[source],'seed',scoped_only=True)
    store.ingest('speedyapply:AI:newgrad',[{**source,'source':'speedyapply','title':'Software Engineer - Video Editor'}],'seed',scoped_only=True)
    assert store.screen_titles()=={'newgrad':0,'internship':0}
    job=board.list()['jobs'][0]
    board.review(job['id'],'newgrad','review','uncertain','Sources disagree on content creation versus software development',
        [],job['fingerprint'],0,'conflict-review-key')
    assert board.list()['jobs'][0]['screening']=='review'


def test_content_creator_corrected_by_ai_without_sync_keyword_rule(tmp_path):
    store=Store(tmp_path/'creator.sqlite');board=Board(store)
    source=row('creator','AI Video Creator & Editor','newgrad')
    store.ingest('simplify:newgrad',[source],'seed',scoped_only=True)
    job=board.list()['jobs'][0]
    board.review(job['id'],'newgrad','keep','eligible','Previous narrow triage',[],
                 job['fingerprint'],0,'old-creator-keep')
    assert store.screen_titles()=={'newgrad':0,'internship':0}
    board.review(job['id'],'newgrad','trash','off_target_role','The role creates and edits videos; AI is a production tool, not an engineering occupation.',
        [{'url':job['source_url'],'quote':job['title'],'observed_at':'2026-09-17T00:00:00Z'}],
        job['fingerprint'],1,'ai-creator-correction')
    assert not board.list()['jobs']
    store.ingest('simplify:newgrad',[source],'resync',scoped_only=True)
    assert not board.list()['jobs']
