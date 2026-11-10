from jobs_radar.intern_companies import normalize_company
from test_compact_screening import seed


def test_company_normalization_is_not_a_company_whitelist():
    assert normalize_company('  ＧＯＯＧＬＥ  ') == 'google'
    assert normalize_company('Google Contractor') != normalize_company('Google')


def test_listing_never_mutates_or_hides_trash_history(tmp_path):
    store,board=seed(tmp_path)
    row=board._rows('internship')[0]
    board.review(row['id'],'internship','trash','manual','Owner removal',[
        {'url':row['apply_url'],'quote':row['title'],'observed_at':'2026-10-05T00:00:00Z'}],
        row['fingerprint'],0,'owner-remove',actor='web-owner')
    assert board.list(kind='internship',view='trash')['total']==1
    row=board._rows('newgrad')[0]
    board.mark_submitted(row['id'],0,key='submit-test')
    assert board.list(kind='newgrad',status='submitted')['total']==1
    before=store.progress()
    board.list(kind='newgrad',status='submitted')
    assert store.progress()==before
