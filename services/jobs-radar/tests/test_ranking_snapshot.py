import json
import time

from jobs_radar import title_levels
from jobs_radar.application_progress import ApplicationProgress
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.application_state import write_state
from jobs_radar.board import Board
from jobs_radar.company_directions import set_direction
from jobs_radar.store import Store
from judged import judge_families
from test_store import observation

POSTING = 'https://jobs.lever.co/ledgerly/{:08d}-2222-3333-4444-555555555555'


def seed(tmp_path, count=2):
    store = Store(tmp_path / 'snapshot.sqlite')
    store.ingest('simplify:newgrad', [{**observation(company='Ledgerly', url=POSTING.format(index)), 'source_id': str(index),
                                       'title': 'Software Engineer, New Grad'} for index in range(count)], 'seed', scoped_only=True)
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES('title_level',?,'Software Engineer, New Grad','new_grad',0.99,0)", (title_levels.POLICY,))
    set_direction(store, 'Ledgerly', 'fintech_payments', 0)
    judge_families(store)
    return store, Board(store)


def snapshots(store):
    with store.connect() as c:
        return {row['job_id']: json.loads(row['ranking_snapshot']) if row['ranking_snapshot'] else None
                for row in c.execute('SELECT job_id,ranking_snapshot FROM applications')}


def test_the_ranking_is_recorded_when_an_application_first_starts_and_never_rewritten(tmp_path):
    store, board = seed(tmp_path)
    job = board.list()['jobs'][0]
    assert job['tier'] == 1
    board.mark_submitted(job['id'], 0, key='snapshot-submit')
    saved = snapshots(store)[job['id']]
    assert saved['tier'] == 1 and saved['reasons'] == [] and saved['kind'] == 'newgrad'
    assert saved['company_direction'] == {'direction': 'fintech_payments', 'label': '金融科技或支付', 'target': True,
                                          'ai': False, 'set_by': 'owner'}
    assert saved['recorded_at'] <= time.time() and saved['company_h1b'] is None
    # Later changes to the company or the application never rewrite it.
    set_direction(store, 'Ledgerly', 'other', 1)
    board.undo_submitted(job['id'], 1, key='snapshot-undo')
    board.mark_submitted(job['id'], 2, key='snapshot-again')
    assert snapshots(store)[job['id']] == saved
    # Both readers of application records return it.
    record = next(row for row in ApplicationRecords(store).list()['applications'] if row['job_id'] == job['id'])
    assert record['ranking_snapshot'] == saved
    assert saved['development_scope'] == saved['hiring_scope'] == 'unknown'
    assert not saved['general_hire'] and saved['policy'] == 'priority-v3' and 'fit_tier' not in saved
    assert record['submission']['label'] == '本人已确认'
    listed = ApplicationProgress(store).list()['applications']
    assert [row['ranking_snapshot'] for row in listed] == [saved]


def test_a_record_created_for_a_board_posting_keeps_the_ranking_of_that_moment(tmp_path):
    store, board = seed(tmp_path)
    target = next(row for row in board.list()['jobs'] if row['apply_url'] == POSTING.format(1))
    ApplicationRecords(store).mutate([{'action': 'create', 'value': dict(
        jobTitle='Software Engineer, New Grad', jobLink=POSTING.format(1), companyName='Ledgerly', companyLink='',
        date='2026-11-13T12:00:00Z', status='applied', profileName='Newgrad')}], 'snapshot-create')
    assert snapshots(store)[target['id']]['tier'] == 1
    untouched = next(row for row in board._rows('newgrad') if row['id'] != target['id'])
    assert snapshots(store)[untouched['id']] is None


def test_existing_records_stay_empty_and_records_off_the_board_have_no_ranking(tmp_path):
    store, board = seed(tmp_path)
    job = board.list()['jobs'][0]
    board.mark_submitted(job['id'], 0, key='existing-submit')
    with store.connect(True) as c:
        # A record made before this change.
        c.execute('UPDATE applications SET ranking_snapshot=NULL WHERE job_id=?', (job['id'],))
        write_state(c, job['id'], {'detail': 'Later progress'}, reason='progress')
    assert snapshots(store)[job['id']] is None
    ApplicationRecords(store).mutate([{'action': 'create', 'value': dict(
        jobTitle='Engineer', jobLink='https://jobs.lever.co/elsewhere/99999999-2222-3333-4444-555555555555',
        companyName='Elsewhere', companyLink='', date='2026-11-13T12:00:00Z', status='applied', profileName='Newgrad')}], 'external')
    external = next(row for row in ApplicationRecords(store).list()['applications'] if row['companyName'] == 'Elsewhere')
    assert external['job_id'].startswith('external:') and external['ranking_snapshot'] is None


def test_the_recorded_tier_is_the_waiting_list_tier_with_its_reasons(tmp_path):
    store, board = seed(tmp_path)
    job = board.list()['jobs'][0]
    with store.connect(True) as c:
        c.execute("INSERT INTO job_details(job_id,url,status,fetched_at,facts,facts_policy) VALUES(?,?,'ok',0,?,'test')",
                  (job['id'], job['apply_url'], json.dumps({'min_years': 4, 'min_years_quote': '4 years required'})))
    assert {row['id']: row['tier'] for row in board.list()['jobs']}[job['id']] == 3
    board.mark_submitted(job['id'], 0, key='reasons-submit')
    saved = snapshots(store)[job['id']]
    assert saved['tier'] == 3 and saved['reasons'] == [{'label': '本科路径要求 4 年全职经验', 'quote': '4 years required'}]
