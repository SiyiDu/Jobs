import pytest

from jobs_radar.board import Board
from jobs_radar.store import Store
from test_store import observation


@pytest.mark.parametrize('retired', [
    {'region': 'ca'}, {'region': 'focus_remote'}, {'region': 'unknown'}, {'compact': '1'},
    {'intern_companies': '1'}, {'company_filter': '1'}, {'company_newgrad': '1'},
    {'company_internship': '1'}, {'exclude_data_engineering': '1'},
])
def test_retired_filters_from_older_pages_no_longer_narrow_the_list(tmp_path, retired):
    s=Store(tmp_path/'geo.sqlite');b=Board(s)
    jobs=[{**observation(url='https://example.org/'+str(i)),'source_id':str(i),'locations':loc}
          for i,loc in enumerate([['SF'],['Boston, MA'],['Remote - USA'],['Miami, FL']])]
    for kind in ['newgrad','internship']:
        s.ingest('simplify:'+kind,[{**j,'kind':kind} for j in jobs],'fixture')
        assert b.list(kind=kind,status='recent',**retired)['total']==4
    assert b.filter_counts(status='recent',**retired)['total']==8
