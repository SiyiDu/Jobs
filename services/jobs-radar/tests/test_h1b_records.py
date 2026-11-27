import csv
import io
import json
import re

import httpx
import pytest

from jobs_radar import board_query, h1b_records, title_levels
from jobs_radar.board import Board
from jobs_radar.company_directions import set_direction
from jobs_radar.job_priority import CROWDED_COMPANY, order
from jobs_radar.luna_screening import ScreeningError
from jobs_radar.store import Store
from judged import judge_families
from test_store import observation

HEADER = ['Employer (Petitioner) Name', 'Fiscal Year   ', 'Industry (NAICS) Code', 'Measure Names', 'Petitioner City',
          'Petitioner State', 'Petitioner Zip Code', 'Tax ID', 'Line by line', 'Measure Values']
# Synthetic employers, each with one or more locations and its approvals.
FILED = {
    'LEDGERLY, INC.': [{'New Employment Approval': 4, 'Continuation Approval': 9}],
    'ORBITAL LAUNCH SYSTEMS CORP': [{'New Employment Approval': 30}, {'Change of Employer Approval': '1,200'}],
    'NORTHWIND TRADING TECHNOLOGIES LLC': [{'Continuation Approval': 2}],
    'QUILLSOFT LLC DBA QUILL LABS': [{'New Concurrent Approval': 1}],
    'PALE ARCHIVE LLC': [{'New Employment Denial': 3}],
}


def export(year, filed=FILED, stated_year=None):
    """The hub's long format: one row per employer, location and measure, with a BOM."""
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(HEADER)
    for line, (name, places) in enumerate(filed.items(), 1):
        for place in places:
            for measure in ('New Employment Approval', 'New Employment Denial', 'Continuation Approval',
                            'Change of Employer Approval', 'New Concurrent Approval'):
                writer.writerow([name, stated_year or year, '54 - Professional', measure, 'AUSTIN', 'TX', '78701', '1234',
                                 line, place.get(measure, 0)])
    return '﻿' + out.getvalue()


def hub(exports, requested=None):
    def handler(request):
        year = request.url.params[h1b_records.YEAR]
        if requested is not None: requested.append((str(request.url.copy_with(query=None)), year))
        body = exports.get(int(year))
        return httpx.Response(200, text=body) if isinstance(body, str) else httpx.Response(body or 404)
    return httpx.Client(transport=httpx.MockTransport(handler))


def load(store, *years, filed=FILED):
    with hub({year: export(year, filed) for year in years}) as client:
        return [h1b_records.fetch(store, client, year) for year in years]


def provider(names=None, picks=None, calls=None):
    """Legal names the model knows by company, and which filed name it picks."""
    names, picks = names or {}, picks or {}

    def handler(request):
        body = json.loads(request.content)
        if request.url.path.endswith('/responses'):
            rows = json.loads(body['input'])
            if calls is not None: calls.append(('names', sorted(row['company'] for row in rows)))
            out = {'companies': {row['id']: {'legal_names': names.get(row['company'], [])} for row in rows}}
            return httpx.Response(200, json={'status': 'completed', 'usage': {}, 'output': [
                {'content': [{'type': 'output_text', 'text': json.dumps(out)}]}]})
        replies = []
        for question in body['questions']:
            company = json.loads(re.match(r'Company name: ("(?:[^"\\]|\\.)*")', question['instructions']).group(1))
            offered = {choice['description']: choice['value'] for choice in question['choices']}
            if calls is not None: calls.append(('match', company, list(offered)))
            pick = picks.get(company)
            replies.append({'name': question['name'], 'type': 'refusal'} if pick == 'refuse' else
                           {'name': question['name'], 'type': 'choice', 'choice': offered.get(pick, 'none'), 'confidence': 0.9})
        return httpx.Response(200, json={'answers': replies})
    return httpx.Client(transport=httpx.MockTransport(handler))


def seed(tmp_path, companies):
    store = Store(tmp_path / 'h1b.sqlite')
    store.ingest('simplify:newgrad', [{**observation(company=company, url=f'https://example.org/newgrad/{index}'),
                                       'source_id': f'newgrad-{index}', 'title': 'Software Engineer, New Grad'}
                                      for index, company in enumerate(companies)], 'seed', scoped_only=True)
    judge_families(store)
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES('title_level',?,'Software Engineer, New Grad','new_grad',0.99,0)",
                  (title_levels.POLICY,))
    return store


def stored(store):
    with store.connect() as c:
        return {row['name']: (row['basis'], row['employer_name']) for row in c.execute('SELECT * FROM company_h1b')}


def test_a_year_is_stored_by_filed_name_with_its_new_hires_and_approvals(tmp_path):
    store = Store(tmp_path / 'h1b.sqlite')
    requested = []
    with hub({2026: export(2026)}, requested) as client:
        assert h1b_records.fetch(store, client, 2026) == 6
    assert requested == [(h1b_records.SOURCE, '2026')]
    with store.connect() as c:
        rows = {row['key']: (row['name'], row['new_hires'], row['approvals']) for row in c.execute('SELECT * FROM h1b_employers')}
        assert [tuple(row) for row in c.execute('SELECT fiscal_year,employers FROM h1b_years')] == [(2026, 6)]
    assert rows == {
        'ledgerly': ('LEDGERLY, INC.', 4, 13),
        # Locations add up; thousands separators are read.
        'orbital launch systems': ('ORBITAL LAUNCH SYSTEMS CORP', 1230, 1230),
        'northwind trading technologies': ('NORTHWIND TRADING TECHNOLOGIES LLC', 0, 2),
        # A name it does business as is a second key of the same filing.
        'quillsoft': ('QUILLSOFT LLC DBA QUILL LABS', 1, 1), 'quill labs': ('QUILLSOFT LLC DBA QUILL LABS', 1, 1),
        # Denials only: filed, nothing approved.
        'pale archive': ('PALE ARCHIVE LLC', 0, 0)}
    # Loading the year again replaces it.
    load(store, 2026, filed={'LEDGERLY INC': [{'New Employment Approval': 1}]})
    with store.connect() as c:
        assert [tuple(row) for row in c.execute('SELECT key,new_hires FROM h1b_employers')] == [('ledgerly', 1)]


@pytest.mark.parametrize('body,message', [(export(2025, stated_year=2026), 'another fiscal year'),
                                          ('Employer,Year\nA,2025\n', 'columns changed'),
                                          (export(2025, filed={}), 'no employers'), (503, 'HTTP 503')])
def test_an_unexpected_export_stores_nothing(tmp_path, body, message):
    store = Store(tmp_path / 'h1b.sqlite')
    with hub({2025: body}) as client, pytest.raises(ValueError, match=message):
        h1b_records.fetch(store, client, 2025)
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM h1b_employers').fetchone()[0] == 0
        assert c.execute('SELECT count(*) FROM h1b_years').fetchone()[0] == 0


def test_names_match_without_case_punctuation_or_legal_form():
    assert h1b_records.key('Ledgerly, Inc.') == h1b_records.key('LEDGERLY INC') == 'ledgerly'
    assert h1b_records.key('The Voleon Group') == 'voleon group'
    assert h1b_records.key('C3.ai') == h1b_records.key('C3 AI INC') == 'c3 ai'
    assert h1b_records.key('M&T Bank') == h1b_records.key('M AND T BANK') == 'm and t bank'
    assert h1b_records.key('PricewaterhouseCoopers (PwC)') == h1b_records.key('PRICEWATERHOUSECOOPERS LLP')
    assert h1b_records.key('Société Générale') == 'societe generale'
    assert h1b_records.key('Company') == 'company'
    assert h1b_records.filed_keys('ACME HOLDINGS L L C D B A ACME') == {'acme holdings', 'acme'}


def test_nothing_is_asked_while_no_year_is_loaded(tmp_path):
    store = seed(tmp_path, ['Ledgerly'])
    calls = []
    with provider(calls=calls) as client:
        assert h1b_records.read(store, client, max_batches=5) == 0
    assert calls == [] and stored(store) == {}
    assert Board(store).list()['jobs'][0]['company_h1b'] is None


def test_each_company_is_looked_up_once_by_name_then_by_the_model(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Orbitly', 'Northwind Trading', 'Zentrix', 'Pale Archive', 'Quill Labs', 'Refusing Co'])
    load(store, 2024, 2025, 2026)
    calls = []
    names = {'Orbitly': ['Orbital Launch Systems Corp.'], 'Refusing Co': ['Northwind Trading Technologies LLC']}
    picks = {'Orbitly': 'ORBITAL LAUNCH SYSTEMS CORP', 'Northwind Trading': 'NORTHWIND TRADING TECHNOLOGIES LLC',
             'Refusing Co': 'refuse'}
    with provider(names, picks, calls) as client:
        assert h1b_records.read(store, client, max_batches=5) == 7
        assert h1b_records.read(store, client, max_batches=5) == 0
    # Exact filed names (Ledgerly, Pale Archive, Quill Labs) are matched in code; the model is asked for the rest at once.
    assert calls[0] == ('names', ['Northwind Trading', 'Orbitly', 'Refusing Co', 'Zentrix'])
    # Zentrix shares no distinctive word with any filed name, so it is not asked to choose.
    assert sorted(call[1:] for call in calls[1:]) == [
        ('Northwind Trading', ['NORTHWIND TRADING TECHNOLOGIES LLC', h1b_records.NONE]),
        ('Orbitly', ['ORBITAL LAUNCH SYSTEMS CORP', h1b_records.NONE]),
        ('Refusing Co', ['NORTHWIND TRADING TECHNOLOGIES LLC', h1b_records.NONE])]
    assert stored(store) == {
        'Ledgerly': ('name', 'LEDGERLY, INC.'), 'Pale Archive': ('name', 'PALE ARCHIVE LLC'),
        'Quill Labs': ('name', 'QUILLSOFT LLC DBA QUILL LABS'), 'Orbitly': ('judged', 'ORBITAL LAUNCH SYSTEMS CORP'),
        'Northwind Trading': ('judged', 'NORTHWIND TRADING TECHNOLOGIES LLC'), 'Zentrix': ('none', None),
        'Refusing Co': ('unknown', None)}
    with store.connect() as c:
        assert json.loads(c.execute("SELECT named FROM company_h1b WHERE name='Orbitly'").fetchone()[0]) == ['Orbital Launch Systems Corp.']


def test_a_filed_name_beginning_with_the_company_name_is_offered_when_its_words_are_common(tmp_path, monkeypatch):
    # Every word of "Granite Bridge" is in more filed names than counts as distinctive.
    monkeypatch.setattr(h1b_records, 'COMMON', 1)
    store = seed(tmp_path, ['Granite Bridge'])
    load(store, 2026, filed={'GRANITE BRIDGE BANK AND TRUST COMPANY': [{'New Employment Approval': 40}],
                             'GRANITE BRIDGEWATER LLC': [{'New Employment Approval': 90}],
                             'GRANITE PEAK LLC': [{'New Employment Approval': 5}],
                             'BRIDGE WORKS INC': [{'New Employment Approval': 5}]})
    calls = []
    with provider({'Granite Bridge': ['Granite Bridge Corporation']},
                  {'Granite Bridge': 'GRANITE BRIDGE BANK AND TRUST COMPANY'}, calls) as client:
        assert h1b_records.read(store, client, max_batches=5) == 1
    # Whole words only: Granite Bridgewater is another name and is not offered.
    assert calls[1:] == [('match', 'Granite Bridge', ['GRANITE BRIDGE BANK AND TRUST COMPANY', h1b_records.NONE])]
    assert stored(store) == {'Granite Bridge': ('judged', 'GRANITE BRIDGE BANK AND TRUST COMPANY')}


def test_a_company_without_a_filed_employer_is_looked_up_again_when_a_year_is_loaded(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Zentrix', 'Orbitly', 'Refusing Co'])
    load(store, 2025)
    with provider({'Orbitly': ['Orbital Launch Systems Corp.'], 'Refusing Co': ['Orbital Launch Systems']},
                  {'Orbitly': 'ORBITAL LAUNCH SYSTEMS CORP', 'Refusing Co': 'refuse'}) as client:
        assert h1b_records.read(store, client, max_batches=5) == 4
    calls = []
    load(store, 2026, filed={**FILED, 'ZENTRIX LABS INC': [{'New Employment Approval': 2}]})
    with provider(picks={'Zentrix': 'ZENTRIX LABS INC'}, calls=calls) as client:
        assert h1b_records.read(store, client, max_batches=5) == 2
    assert calls[0] == ('names', ['Refusing Co', 'Zentrix'])
    assert stored(store)['Zentrix'] == ('judged', 'ZENTRIX LABS INC') and stored(store)['Refusing Co'] == ('none', None)
    # A changed judgment asks again; a name matched in code needs no model.
    calls.clear()
    with store.connect(True) as c:
        c.execute("UPDATE company_h1b SET policy='older'")
    with provider({'Orbitly': ['Orbital Launch Systems Corp.']}, {'Orbitly': 'ORBITAL LAUNCH SYSTEMS CORP'}, calls) as client:
        assert h1b_records.read(store, client, max_batches=5) == 4
    assert calls[0] == ('names', ['Orbitly', 'Refusing Co', 'Zentrix'])


def test_a_provider_failure_stores_nothing(tmp_path):
    store = seed(tmp_path, ['Orbitly'])
    load(store, 2026)
    failing = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={
        'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': json.dumps({'companies': {}})}]}]})))
    with failing, pytest.raises(ScreeningError):
        h1b_records.read(store, failing, max_batches=5)
    assert stored(store) == {}


def test_roles_at_a_company_without_an_approved_petition_come_last_within_their_tier(tmp_path):
    store = seed(tmp_path, ['Zentrix', 'Pale Archive', 'Ledgerly', 'Northwind Trading', 'Refusing Co', 'Unasked Co'])
    load(store, 2024, 2025, 2026)
    with provider({'Refusing Co': ['Orbital Launch Systems']},
                  {'Northwind Trading': 'NORTHWIND TRADING TECHNOLOGIES LLC', 'Refusing Co': 'refuse'}) as client:
        h1b_records.read(store, client, max_batches=5)
    with store.connect(True) as c:
        c.execute("DELETE FROM company_h1b WHERE name='Unasked Co'")
    for company in ('Zentrix', 'Pale Archive', 'Ledgerly', 'Northwind Trading', 'Refusing Co', 'Unasked Co'):
        set_direction(store, company, 'fintech_payments', 0)
    rows = Board(store).list()['jobs']
    assert {row['tier'] for row in rows} == {1}
    # Approvals of any kind keep the place; none found, or denials only, come last. Unanswered and unasked keep theirs.
    assert {row['company'] for row in rows[:4]} == {'Ledgerly', 'Northwind Trading', 'Refusing Co', 'Unasked Co'}
    assert {row['company'] for row in rows[4:]} == {'Zentrix', 'Pale Archive'}
    shown = {row['company']: row['company_h1b'] for row in rows}
    assert shown['Ledgerly'] == {'employer': 'LEDGERLY, INC.', 'new_hires': 12, 'approvals': 39, 'years': [2024, 2026]}
    assert shown['Northwind Trading'] == {'employer': 'NORTHWIND TRADING TECHNOLOGIES LLC', 'new_hires': 0, 'approvals': 6,
                                          'years': [2024, 2026]}
    assert shown['Zentrix'] == {'employer': None, 'new_hires': 0, 'approvals': 0, 'years': [2024, 2026]}
    assert shown['Pale Archive']['approvals'] == 0
    assert shown['Refusing Co'] is None and shown['Unasked Co'] is None
    # An application started now records what the board shows.
    with store.connect() as c:
        ledgerly = next(row for row in rows if row['company'] == 'Ledgerly')
        assert board_query.ranking_snapshot(c, ledgerly['id'])['company_h1b'] == shown['Ledgerly']


def test_only_the_three_most_recent_loaded_years_count(tmp_path):
    store = seed(tmp_path, ['Ledgerly'])
    load(store, 2022, filed={'LEDGERLY INC': [{'New Employment Approval': 50}]})
    load(store, 2023, 2024, 2025, filed={'LEDGERLY INC': [{'Continuation Approval': 1}]})
    with provider() as client:
        h1b_records.read(store, client, max_batches=5)
    assert Board(store).list()['jobs'][0]['company_h1b'] == {'employer': 'LEDGERLY INC', 'new_hires': 0, 'approvals': 3,
                                                             'years': [2023, 2025]}


def test_within_a_tier_no_h1b_record_comes_after_crowding():
    keys = [(1, 0, False), (1, CROWDED_COMPANY, False), (1, 0, True), (1, CROWDED_COMPANY, True), (2, 0, False), (3, 0, False)]
    assert sorted(reversed(keys), key=lambda row: order(*row)) == keys
