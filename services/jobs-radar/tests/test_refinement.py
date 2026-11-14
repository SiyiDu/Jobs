import pytest
from jobs_radar.board import Board
from jobs_radar.store import Store
from judged import judge_families
from test_store import observation

# Judged as the scheduled run would; every other title is software work.
FAMILIES = {'Data Engineer': 'data_engineering', 'Quantitative Developer': 'quant',
            'Engineering Intern': 'unknown', 'Machine Learning Engineer': 'ai_ml'}


def seed(tmp_path):
    s=Store(tmp_path/'refine.sqlite')
    for kind in ('newgrad','internship'):
        s.ingest('simplify:'+kind,[{**observation(url=f'https://example.org/{kind}/{i}'),
            'source_id':str(i),'title':title,'kind':kind,'locations':[loc]}
            for i,(title,loc) in enumerate([
                ('Software Engineer','Seattle, WA'),('Data Engineer','San Francisco, CA'),
                ('Quantitative Developer','NYC'),('Engineering Intern','San Francisco, CA'),
                ('Machine Learning Engineer','Chicago, IL')])],'fixture')
    judge_families(s,FAMILIES)
    return s,Board(s)


def family(b, name, **filters):
    return [r for r in b.list(**filters)['jobs'] if r['role_family']==name]


def test_judged_families_and_sync_do_not_delete(tmp_path):
    s,b=seed(tmp_path)
    assert {r['title']:r['role_family'] for r in b.list()['jobs']}=={'Software Engineer':'software',**FAMILIES}
    job=family(b,'software')[0]
    b.mark_submitted(job['id'],0,key='refine-submit')
    s.ingest('simplify:newgrad',[{**observation(url='https://example.org/new'),
        'source_id':'new','title':'Backend Developer','locations':['Seattle, WA']}],'new-sync')
    judge_families(s)
    assert [r['title'] for r in b.list()['jobs']]==['Backend Developer']
    with s.connect() as c:
        assert c.execute("SELECT count(*) FROM job_screening WHERE state='trash'").fetchone()[0]==0


def test_duty_classification_overrides_title_with_evidence_and_version(tmp_path):
    s,b=seed(tmp_path)
    job=family(b,'software')[0]
    args=(job['id'],'newgrad','keep','eligible','Read official responsibilities',[],job['fingerprint'],0,'role-test-001')
    with pytest.raises(ValueError,match='evidence'): b.review(*args,role_family='data_engineering')
    evidence=[{'url':job['apply_url'],'quote':'Build and maintain data ingestion pipelines.','observed_at':'2026-09-16T04:00:00Z'}]
    result=b.review(*args,role_family='data_engineering',role_evidence=evidence)
    assert b.review(*args,role_family='data_engineering',role_evidence=evidence)==result
    assert family(b,'software')==[]
    row=next(r for r in family(b,'data_engineering') if r['id']==job['id'])
    assert row['role_basis']=='duties' and row['tier']==3 and row['tier_reasons'][0]['label']=='数据工程岗位'
    assert len(family(b,'software',kind='internship'))==1
    with pytest.raises(ValueError): b.review(*args,role_family='hardware',role_evidence=evidence)
    # A substantive source change invalidates the previous duty classification.
    source={**observation(url=job['apply_url']),'source_id':'0','title':'Customer Support Intern','locations':['Seattle, WA']}
    s.ingest('simplify:newgrad',[source],'changed-duties')
    judge_families(s,{'Customer Support Intern':'qa_ops_support'})
    row=family(b,'qa_ops_support')[0]
    assert row['role_basis']=='title' and row['screening']=='pending'


