import asyncio
import uuid

import pytest
from mcp.server.mcpserver.exceptions import ToolError

from jobs_radar.browser_control import BrowserControl
from jobs_radar.event_log import Diagnostics, RETENTION_DAYS
from jobs_radar.server import create_server
from jobs_radar.store import Store

NOW = 1_800_000_000_000


def packet(job=1, at=NOW):
    return {'schemaVersion': 2, 'runId': 'run-1', 'build': 'test', 'url': f'https://example.wd1.myworkdayjobs.com/en-US/careers/job/role_R{job}/apply',
            'ats': 'QV', 'firstSeen': at, 'lastSeen': at, 'truncated': False,
            'snapshots': [{'at': at, 'document': 'doc-1', 'phase': 'complete-manually',
                           'step': 'myExperiencePage', 'fields': [
                               {'id': 'field-1', 'question': 'Company', 'kind': 'text',
                                'hasValue': False, 'invalid': True, 'required': True,
                                'status': 'validation_error', 'attempts': 1}]}],
            'events': [{'at': at, 'document': 'doc-1', 'type': 'phase', 'phase': 'complete-manually'}]}


def fields_of(detail):
    return [event['field'] for event in detail['events'] if event['type'] == 'field_observed']


def actions_of(detail):
    return [event for event in detail['events'] if event['type'] != 'field_observed']


@pytest.fixture
def history(tmp_path):
    store = Store(tmp_path / 'history.sqlite')
    control = BrowserControl(store, lambda: NOW + 100_000, allow_commands=False)
    device = str(uuid.uuid4())
    def send(items):
        return Diagnostics(store, lambda: NOW + 100_000).receive(device, {'protocolVersion': 1, 'history': items})
    return store, control, send


def test_history_survives_closed_tabs_restart_and_merges_workday_steps(history):
    store, control, send = history
    first = packet()
    send([first])
    second = packet(at=NOW + 100)
    second['url'] += '/applicationQuestions'
    second['snapshots'][0]['phase'] = 'ai-filling'
    second['events'][0]['phase'] = 'ai-filling'
    send([second]); send([second]); send([])
    restarted = BrowserControl(store, allow_commands=False)
    index = restarted.history()['applications']
    assert len(index) == 1
    detail = restarted.history(index[0]['id'])
    assert [e['phase'] for e in actions_of(detail)] == ['complete-manually', 'ai-filling']
    assert detail['snapshots'] == []
    assert len(fields_of(detail)) == 2
    assert detail['executable'] is False
    assert control.pages()['pages'] == []


def test_runs_retained_for_thirty_days_and_exact_reuploads_are_deduplicated(history):
    _, control, send = history
    for job in range(1, 5):
        send([packet(job, NOW + job)])
    send([packet(1, NOW + 1)])
    rows = control.history()['applications']
    assert len(rows) == 4
    assert len({r['id'] for r in rows}) == 4


def test_platform_stats_use_last_decider_per_document_and_keep_legacy_decisions(history):
    _, control, send = history
    item = packet()
    field = item['snapshots'].pop()['fields'][0]

    def observed(doc, field_id, source, decider=None, invalid=False):
        row = dict(field, id=field_id, decision={'source': source}, invalid=invalid,
                   status='validation_error' if invalid else 'value_observed')
        if decider:
            row['trace'] = {'source': decider, 'result': 'decided'}
        item['events'].append(dict(at=NOW + len(item['events']), type='field_observed',
                                   document=doc, fieldId=field_id, field=row))

    observed('first', '1', 'none', 'ai', invalid=True)
    observed('second', '1', 'none', 'ai')
    observed('second', '1', 'none', 'user')
    observed('second', '2', 'model')
    observed('second', '3', 'manual')
    send([item])
    assert control.history()['platformStats']['QV'] == {
        'runs': 1, 'aiFields': 2, 'manualFields': 2, 'failedFields': 1}


def test_entry_timeouts_count_observed_runs_only_and_survive_replay(history):
    _, control, send = history
    legacy = {**packet(), 'build': 'legacy', 'ats': 'old'}
    form = {**packet(), 'runId': 'form'}
    form['events'] += [
        {'at': NOW, 'document': 'doc-1', 'type': 'auto_wait_expired'},
        {'at': NOW, 'document': 'doc-1', 'type': 'auto_run_timing', 'timing': {'entryToFormMs': 15000}},
    ]
    send([legacy, form])
    index = control.history()
    assert all('entryTimeouts' not in stats for stats in index['platformStats'].values())
    assert all('entryTimeout' not in row for row in index['applications'])

    event = {'at': NOW + 10000, 'document': 'entry', 'type': 'auto_entry_wait_expired', 'sequence': 1}
    timeout = {**packet(), 'runId': 'entry-1', 'lastSeen': event['at'], 'snapshots': [], 'events': [event]}
    send([timeout])
    send([timeout, {**timeout, 'runId': 'entry-2'}])
    index = control.history()
    stats = index['platformStats']['QV']
    assert stats['runs'] == 3 and stats['entryTimeouts'] == 2
    assert stats['failedFields'] == 1
    assert 'entryTimeouts' not in index['platformStats']['old']
    flagged = {row['runId']: row for row in index['applications'] if row.get('entryTimeout')}
    assert set(flagged) == {'entry-1', 'entry-2'}
    detail = control.history(flagged['entry-1']['id'])
    assert detail['events'] == [event] and detail['snapshots'] == []
    assert detail['executable'] is False


def test_unresolved_corpus_failure_retains_related_events_until_resolved(history):
    from jobs_radar.question_corpus import QuestionCorpus, encoded
    from jobs_radar.event_log import cleanup
    store, control, send = history
    corpus = QuestionCorpus(store)
    send([packet()])
    with store.connect(True) as c:
        c.execute('INSERT INTO corpus_failures VALUES(?,?,?,?,?,?,?,?)',
                  ('failure-1', 'page-1', 'run-1', 'doc-1', encoded(['field-1']).decode(), 'site_error', NOW / 1000, 0))
        cleanup(c, NOW + (RETENTION_DAYS + 1) * 86400000)
    assert len(control.history()['applications']) == 1
    corpus.resolve_failure('failure-1', True)
    with store.connect(True) as c:
        cleanup(c, NOW + (RETENTION_DAYS + 1) * 86400000)
        assert c.execute('SELECT COUNT(*) FROM browser_diagnostic_history').fetchone()[0] == 0


def test_history_unique_run_id_returns_the_same_redacted_archive(history):
    _, control, send = history
    data = {**packet(), 'runId': str(uuid.uuid4())}
    data['snapshots'][0]['fields'][0]['value'] = 'Synthetic fixture answer'
    send([data])
    archive = control.history()['applications'][0]
    detail = control.history(archive['id'])
    assert control.history(data['runId']) == detail
    assert detail['id'] == archive['id']
    assert fields_of(detail)[0]['value'].startswith('Synthetic value ')
    assert detail['valuePolicy'] == 'synthetic_values_only' and detail['executable'] is False


def test_history_archive_id_takes_priority_over_another_rows_run_id(history):
    _, control, send = history
    send([packet()])
    archive_id = control.history()['applications'][0]['id']
    send([{**packet(job=2), 'runId': archive_id}])
    detail = control.history(archive_id)
    assert detail['id'] == archive_id and detail['runId'] == 'run-1'
    assert detail['url'] == packet()['url']


@pytest.mark.parametrize('second_device,second_job', [('device-a', 2), ('device-b', 1)])
def test_history_ambiguous_run_id_requires_an_archive_id(tmp_path, second_device, second_job):
    diagnostics = Diagnostics(Store(tmp_path / 'ambiguous.sqlite'), lambda: NOW)
    diagnostics.receive('device-a', {'protocolVersion': 1, 'history': [packet()]})
    diagnostics.receive(second_device, {'protocolVersion': 1, 'history': [packet(second_job)]})
    index = diagnostics.history()['applications']
    assert len(index) == 2
    with pytest.raises(ValueError, match=r'ambiguous.*applications\[\]\.id'):
        diagnostics.history('run-1')
    for row in index:
        assert diagnostics.history(row['id'])['id'] == row['id']


def test_history_run_id_lookup_keeps_unknown_expiry_and_pin_semantics(tmp_path):
    clock = [NOW]
    diagnostics = Diagnostics(Store(tmp_path / 'retention.sqlite'), lambda: clock[0])
    unknown = 'Diagnostic run is unknown or its retention period ended'
    with pytest.raises(ValueError, match=unknown):
        diagnostics.history('absent')
    diagnostics.receive('device', {'protocolVersion': 1, 'history': [packet()]})
    archive_id = diagnostics.history()['applications'][0]['id']
    diagnostics.retain(archive_id, 'notes/cases/synthetic-retained.md')
    clock[0] += (RETENTION_DAYS + 1) * 86400000
    assert diagnostics.history('run-1')['id'] == archive_id
    diagnostics.retain(archive_id)
    for identity in (archive_id, 'run-1'):
        with pytest.raises(ValueError, match=unknown):
            diagnostics.history(identity)
    assert diagnostics.history()['applications'] == []


def test_history_tool_documents_archive_id_and_unique_run_id(tmp_path):
    server = create_server(Store(tmp_path / 'tool-lookup.sqlite'), 'https://radar.test')
    tool = next(t for t in asyncio.run(server.list_tools()) if t.name == 'get_browser_history')
    assert 'applications[].id' in tool.description and 'unique runId' in tool.description


@pytest.mark.parametrize('where,key,value', [
    ('field', 'value', 'x' * 121), ('field', 'options', []),
    ('field', 'trace', {'answer': 'ok', 'html': '<b>'}), ('field', 'decision', {'status': 'answered', 'detail': 'x'}),
    ('event', 'detail', 'private answer'), ('event', 'answer', 'private answer'),
])
def test_history_rejects_unbounded_values_or_freeform_details(history, where, key, value):
    _, control, send = history
    p = packet()
    target = p['snapshots'][0]['fields'][0] if where == 'field' else p['events'][0]
    target[key] = value
    with pytest.raises(ValueError):
        send([p])
    assert control.history()['applications'] == []


def test_history_bounds_accumulation_and_marks_truncation(history):
    _, control, send = history
    for offset in range(65):
        send([packet(at=NOW + offset)])
    index = control.history()['applications'][0]
    assert index['snapshots'] == 0
    assert index['events'] <= 1500
    bad = packet(); bad['events'] *= 1501
    with pytest.raises(ValueError):
        send([bad])


def test_history_read_tool_is_read_only_and_requires_owner_scope(tmp_path, monkeypatch):
    monkeypatch.setenv('JOBS_BROWSER_OBSERVE_ENABLED', '1')
    monkeypatch.setenv('JOBS_BROWSER_CONTROL_ENABLED', '0')
    server = create_server(Store(tmp_path / 'mcp.sqlite'), 'https://radar.test')
    tool = next(t for t in asyncio.run(server.list_tools()) if t.name == 'get_browser_history')
    assert tool.annotations.read_only_hint is True
    with pytest.raises(ToolError):
        asyncio.run(server.call_tool('get_browser_history', {}))


def test_history_keeps_each_fields_value_decision_and_last_choice(history):
    _, control, send = history
    p = packet()
    p['snapshots'][0]['fields'][0].update(
        hasValue=True, value="Bachelor's Degree",
        decision={'status': 'answered', 'source': 'profile', 'reason': 'profile', 'field': 'educationData.degree'},
        trace={'source': 'adapter', 'topic': 'degree', 'answer': 'Bachelor of Arts', 'result': 'committed',
               'chosen': "Bachelor's Degree", 'method': 'exact', 'optionCount': 8, 'options': ['High School', "Bachelor's Degree"]})
    send([p])
    index = control.history()['applications']
    field = fields_of(control.history(index[0]['id']))[0]
    assert field['value'].startswith('Synthetic value ') and field['decision']['field'] == 'educationData.degree'
    assert field['trace']['chosen'] == field['value']
    assert field['trace']['options'][1] == field['value']
    assert field['trace']['options'][0] != field['value']


def test_history_keeps_unrecognized_questions_with_structure_only(history):
    _, control, send = history
    p = packet()
    p['snapshots'][0]['unrecognized'] = [{'question': 'Preferred shift', 'reason': 'required-title-without-field',
                                          'structure': 'div.question\n  label\n  div.shift-picker[tabindex=0]'}]
    send([p])
    index = control.history()['applications']
    detail = control.history(index[0]['id'])
    assert detail['snapshots'] == []
    assert 'shift-picker' not in str(detail)
    extra = packet(job=2)
    extra['snapshots'][0]['unrecognized'] = [{'question': 'Q', 'reason': 'x', 'structure': 'div', 'value': 'secret'}]
    with pytest.raises(ValueError):
        send([extra])


def test_history_metrics_survive_storage_restart_and_empty_capability_probe(history):
    store, control, send = history
    assert send([]) == {'historyAccepted': True, 'historyEventMetrics': 1, 'fillTiming': 1, 'historyEvidence': 1, 'historyAnswerUsage': 1, 'eventLog': 1, 'historyHealth': 1}
    assert control.history()['applications'] == []
    p = packet()
    p['events'] = [
        {'at': NOW, 'document': 'doc-1', 'type': 'visibility_changed', 'visibility': 'hidden'},
        {'at': NOW + 1, 'document': 'doc-1', 'type': 'auto_write_timing', 'fieldId': 'field-1',
         'timing': {'ms': 1_234_567, 'heldMs': 20, 'scans': 2}},
        {'at': NOW + 2, 'document': 'doc-1', 'type': 'auto_run_timing',
         'timing': {'ms': 1_234_600, 'recognitionMs': 900, 'firstWriteMs': 0, 'entryToFormMs': 700, 'scans': 8, 'structuralScans': 3,
                    'writes': {'writes': 1, 'ms': 1_234_567, 'heldMs': 20, 'scans': 2},
                    'profileChecks': {'count': 2, 'fresh': 1, 'ms': 32, 'reused': 1}}},
    ]
    send([p])
    send([p])
    restarted = Diagnostics(store, lambda: NOW + 100_000)
    index = restarted.history()['applications']
    assert actions_of(restarted.history(index[0]['id'])) == p['events']


@pytest.mark.parametrize('event', [
    {'type': 'visibility_changed', 'visibility': 'private text'},
    {'type': 'phase', 'visibility': 'visible'},
    {'type': 'phase', 'timing': {'ms': 2}},
    {'type': 'auto_write_timing', 'timing': {'answer': 'private text'}},
    {'type': 'auto_write_timing', 'timing': {'ms': '123'}},
    {'type': 'auto_write_timing', 'timing': {'ms': True}},
    {'type': 'auto_write_timing', 'timing': {'ms': -1}},
    {'type': 'auto_write_timing', 'timing': {'ms': 86_400_001}},
    {'type': 'auto_write_timing', 'timing': {'scans': 1_000_001}},
    {'type': 'auto_write_timing', 'timing': {'ms': 1.5}},
    {'type': 'auto_write_timing', 'timing': []},
    {'type': 'auto_write_timing', 'timing': {}},
    {'type': 'auto_run_timing', 'timing': {'profileChecks': {'url': 'https://private.invalid'}}},
    {'type': 'auto_run_timing', 'timing': {'writes': {'count': 1}}},
    {'type': 'auto_run_timing', 'timing': {'writes': {}}},
    {'type': 'auto_run_timing', 'timing': {'recognitionMs': 'private text'}},
    {'type': 'auto_run_timing', 'timing': {'firstWriteMs': -1}},
])
def test_history_rejects_wrong_or_unbounded_metric_shapes(history, event):
    _, control, send = history
    p = packet()
    p['events'] = [{'at': NOW, 'document': 'doc-1', **event}]
    with pytest.raises(ValueError):
        send([p])
    assert control.history()['applications'] == []


def test_history_rich_reupload_replaces_legacy_shell_without_merging_distinct_metrics(history):
    _, control, send = history
    p = packet()
    shell = {'at': NOW, 'document': 'doc-1', 'type': 'auto_write_timing', 'fieldId': 'field-1'}
    p['events'] = [shell]
    send([p])
    enriched = [{**shell, 'timing': {'ms': 0}}, {**shell, 'timing': {'ms': 1}}]
    send([{**p, 'events': enriched}])
    send([p])
    row = control.history()['applications'][0]
    assert actions_of(control.history(row['id'])) == enriched

    # A first upload can already contain both shapes after an extension update.
    first = {**packet(job=2), 'events': [shell, *enriched, enriched[0]]}
    send([first])
    row = next(row for row in control.history()['applications'] if row['url'] == first['url'])
    assert actions_of(control.history(row['id'])) == enriched


def test_causal_journal_survives_restart_redaction_and_same_millisecond_events(history):
    store, control, send = history
    p = packet()
    p['events'] = [
        {'at': NOW, 'document': 'doc-1', 'type': 'causal_evidence', 'sequence': 1,
         'fieldId': 'field-1', 'evidence': {'stage': 'item', 'operation': 1, 'item': 0, 'total': 2, 'result': 'started'}},
        {'at': NOW, 'document': 'doc-1', 'type': 'fill_trace', 'sequence': 2,
         'fieldId': 'field-1', 'trace': {'answer': 'PRIVATE_FIRST', 'result': 'no-options', 'options': ['PRIVATE_FIRST']}},
        {'at': NOW, 'document': 'doc-1', 'type': 'fill_trace', 'sequence': 3,
         'fieldId': 'field-1', 'trace': {'answer': 'PRIVATE_SECOND', 'chosen': 'PRIVATE_SECOND', 'result': 'committed'}},
        {'at': NOW, 'document': 'doc-1', 'type': 'causal_evidence', 'sequence': 4,
         'evidence': {'stage': 'guard', 'reason': 'user_input', 'result': 'blocked', 'hidden': True}},
    ]
    send([p]); send([p])
    data = Diagnostics(store, lambda: NOW + 1000).history('run-1')
    data['events'] = actions_of(data)
    assert len(data['events']) == 4
    assert data['events'][1]['trace']['answer'] == data['events'][1]['trace']['options'][0]
    assert data['events'][2]['trace']['answer'] == data['events'][2]['trace']['chosen']
    assert data['findings'][0]['evidence']['reason'] == 'user_input'
    assert data['evidenceCoverage']['missingSequences'] == 0
    with store.connect() as c:
        assert 'PRIVATE_' not in c.execute('SELECT data FROM browser_diagnostic_history').fetchone()['data']


@pytest.mark.parametrize('patch', [
    {'reason': 'private answer'}, {'detail': 'secret'}, {'operation': True}, {'hidden': 'yes'},
])
def test_causal_evidence_rejects_unknown_text_and_wrong_types(history, patch):
    _, _, send = history
    p = packet()
    p['events'] = [{'at': NOW, 'document': 'doc-1', 'type': 'causal_evidence',
                    'evidence': {'stage': 'guard', **patch}}]
    with pytest.raises(ValueError):
        send([p])


def test_client_server_evidence_categories_match():
    import json, pathlib, subprocess
    from jobs_radar.diagnostic_evidence import ENUMS
    root = pathlib.Path(__file__).resolve().parents[3]
    module = root / 'extensions/speedyapply-local/src/custom/diagnostic-evidence.js'
    if not module.exists():
        pytest.skip('Extension contract is checked in the combined source checkout')
    result = subprocess.run(['node', '--input-type=module', '-e',
                             f'import {{diagnosticEnums}} from {json.dumps(module.as_uri())}; console.log(JSON.stringify(diagnosticEnums))'],
                            check=True, capture_output=True, text=True)
    assert json.loads(result.stdout) == ENUMS


def test_history_index_migrates_existing_large_archives_without_temporary_payload_sort(tmp_path):
    import json
    from jobs_radar.event_log import HISTORY_INDEX, MAX_BYTES

    store = Store(tmp_path / 'large-history.sqlite')
    Diagnostics(store, lambda: NOW)
    data = packet()
    data['events'] = [{'at': NOW, 'document': 'doc-1', 'type': 'phase',
                       'phase': f'synthetic-{i:04}-' + 'x' * 20} for i in range(1100)]
    payload = json.dumps(data)
    assert len(payload.encode()) < MAX_BYTES
    rows = [(f'archive-{i:04}', 'device', data['url'], NOW, NOW + i // 2, payload) for i in range(384)]
    assert len(payload.encode()) * len(rows) > 32 * 1024 * 1024
    with store.connect(True) as c:
        # Model a deployed schema created before the ordering index existed.
        c.execute('DROP INDEX IF EXISTS browser_diagnostic_recent')
        c.executemany('INSERT INTO browser_diagnostic_history VALUES(?,?,?,?,?,?)', rows)
    diagnostics = Diagnostics(store, lambda: NOW + 100_000)
    with store.connect() as c:
        c.execute('PRAGMA cache_size=-64')
        c.execute('PRAGMA temp_store=FILE')
        plan = [r['detail'] for r in c.execute('EXPLAIN QUERY PLAN ' + HISTORY_INDEX)]
        assert not any('TEMP B-TREE' in step for step in plan), plan
    index = diagnostics.history()
    assert [row['id'] for row in index['applications']] == [row[0] for row in reversed(rows)]
    assert index['platformStats']['QV']['runs'] == len(rows)
    assert all(row['events'] == 1101 and row['snapshots'] == 0 for row in index['applications'])
    assert 'data' not in index['applications'][0]
    assert diagnostics.history(rows[0][0])['id'] == rows[0][0]


def test_history_tool_reports_storage_failure_without_private_database_details(tmp_path, monkeypatch):
    import sqlite3
    from types import SimpleNamespace
    from jobs_radar.auth import OWNER

    monkeypatch.setattr('jobs_radar.server.get_access_token',
                        lambda: SimpleNamespace(subject=OWNER, scopes=['jobs:read']))
    server = create_server(Store(tmp_path / 'storage-error.sqlite'), 'https://radar.test')
    def unavailable(*args):
        raise sqlite3.OperationalError('private-database-path: database or disk is full')
    monkeypatch.setattr(Diagnostics, 'history', unavailable)
    with pytest.raises(ToolError, match='Diagnostic history storage is unavailable') as error:
        asyncio.run(server.call_tool('get_browser_history', {}))
    assert 'private-database-path' not in str(error.value)


@pytest.mark.parametrize('usage', [
    {'fieldCount':3,'cacheHits':3,'modelFields':0,'modelCalls':0},
    {'fieldCount':3,'cacheHits':1,'modelFields':2,'modelCalls':2},
    {'fieldCount':3,'cacheHits':1,'modelFields':2,'modelCalls':5},
    {'fieldCount':3,'cacheHits':1,'modelFields':0,'modelCalls':0},
    {'unavailable':True},
])
def test_answer_usage_round_trip_deduplicates_and_retains_unknown(history,usage):
    store, control, send=history
    p=packet()
    shell={'at':NOW,'document':'doc-1','type':'auto_answer_batch'}
    send([{**p,'events':[shell]}])
    event={**shell,'answerUsage':usage}
    send([{**p,'events':[event]}]); send([{**p,'events':[event]}])
    restarted=Diagnostics(store,lambda:NOW+100_000)
    row=restarted.history()['applications'][0]
    assert actions_of(restarted.history(row['id']))==[event]


@pytest.mark.parametrize('usage', [
    {}, [], {'unavailable':False}, {'unavailable':1}, {'unavailable':True,'answer':'private'},
    {'fieldCount':1,'cacheHits':0,'modelFields':1,'modelCalls':0},
    {'fieldCount':1,'cacheHits':1,'modelFields':1,'modelCalls':2},
    {'fieldCount':31,'cacheHits':31,'modelFields':0,'modelCalls':0},
    {'fieldCount':1,'cacheHits':0,'modelFields':1,'modelCalls':6},
    {'fieldCount':1,'cacheHits':True,'modelFields':0,'modelCalls':0},
    {'fieldCount':1,'cacheHits':1,'modelFields':0,'modelCalls':0,'answer':'private'},
])
def test_answer_usage_rejects_private_text_and_invalid_counts(history,usage):
    _, _, send=history
    with pytest.raises(ValueError):
        send([{**packet(),'events':[{'at':NOW,'document':'doc-1','type':'auto_answer_batch','answerUsage':usage}]}])


def test_usage_cannot_attach_to_unrelated_event(history):
    _, _, send=history
    with pytest.raises(ValueError):
        send([{**packet(),'events':[{'at':NOW,'document':'doc-1','type':'phase','answerUsage':{'unavailable':True}}]}])


def test_history_reads_while_an_upload_holds_the_write_lock(tmp_path):
    # Reading the index must not queue behind (or block) uploads and page sync.
    import sqlite3
    import time
    from jobs_radar.request_budget import DEADLINE
    store = Store(tmp_path / 'busy.sqlite')
    diagnostics = Diagnostics(store, lambda: NOW + 100_000)
    diagnostics.receive('device', {'protocolVersion': 1, 'history': [packet()]})
    writer = sqlite3.connect(store.path)
    writer.execute('BEGIN IMMEDIATE')
    token = DEADLINE.set(time.monotonic() + 1)
    try:
        index = diagnostics.history()['applications']
        assert len(index) == 1 and diagnostics.history(index[0]['id'])['id'] == index[0]['id']
    finally:
        DEADLINE.reset(token)
        writer.rollback()
        writer.close()


def test_parallel_uploads_share_one_cleanup_per_interval(tmp_path, monkeypatch):
    # Regression: every upload, even an empty probe, scanned all archives under
    # the write lock, so parallel tabs timed out and the upload queue grew.
    from jobs_radar import event_log
    calls, real = [], event_log.expired
    monkeypatch.setattr(event_log, 'expired', lambda c, now=None: (calls.append(now), real(c, now))[1])
    clock = [NOW]
    store = Store(tmp_path / 'uploads.sqlite')
    def send(items):
        return Diagnostics(store, lambda: clock[0]).receive('device', {'protocolVersion': 1, 'history': items})
    for job in range(1, 6):
        send([packet(job, NOW + job)])
        send([])
    assert len(calls) == 1
    clock[0] += event_log.CLEANUP_INTERVAL_MS
    send([])
    assert len(calls) == 2


def run(job, at):
    return {**packet(job, at), 'runId': f'run-{job}'}


def test_cleanup_chooses_without_the_writers_turn_and_takes_it_only_to_delete(tmp_path, monkeypatch):
    # Regression: the choice read every archive inside the write transaction,
    # so one cleanup kept the database's one writer for seconds every interval.
    import sqlite3
    from jobs_radar import event_log, request_budget
    monkeypatch.setattr(request_budget, 'remaining', lambda default=30.0: .05)
    clock = [NOW]
    store = Store(tmp_path / 'held.sqlite')
    diagnostics = Diagnostics(store, lambda: clock[0])
    diagnostics.receive('device', {'protocolVersion': 1, 'history': [run(1, NOW)]})
    writer = sqlite3.connect(store.path)
    writer.execute('BEGIN IMMEDIATE')
    try:
        clock[0] += event_log.CLEANUP_INTERVAL_MS
        diagnostics.maintain()  # nothing has expired, so no turn is asked for
        clock[0] += (RETENTION_DAYS + 1) * 86400000
        with pytest.raises(sqlite3.OperationalError):
            diagnostics.maintain()  # an expired run needs the turn to be deleted
    finally:
        writer.rollback()
        writer.close()
    # The interval was given back, so the next visit deletes what the last one could not.
    diagnostics.maintain()
    with store.connect(read_only=True) as c:
        assert c.execute('SELECT count(*) FROM browser_diagnostic_history').fetchone()[0] == 0
        assert c.execute('SELECT count(*) FROM browser_diagnostic_devices').fetchone()[0] == 0


def test_a_run_seen_pinned_held_or_reported_after_it_was_chosen_is_kept(history):
    from jobs_radar.event_log import expired, pin, remove
    from jobs_radar.question_corpus import QuestionCorpus, encoded
    store, control, send = history
    QuestionCorpus(store)
    for job in range(1, 6):
        send([run(job, NOW + job)])
    with store.connect(read_only=True) as c:
        runs, devices = expired(c, NOW + (RETENTION_DAYS + 1) * 86400000)
        ids = {r['run']: r['id'] for r in c.execute("SELECT id,json_extract(data,'$.runId') AS run FROM browser_diagnostic_history")}
    assert sorted(run_id for run_id, _ in runs) == sorted(ids.values())
    with store.connect(True) as c:
        pin(c, ids['run-1'], 'notes/cases/synthetic-kept.md')
        c.execute('UPDATE browser_diagnostic_history SET last_seen=last_seen+1 WHERE id=?', (ids['run-2'],))
        c.execute("""UPDATE browser_diagnostic_history SET data=json_set(data,'$.caseRetention',
            json('{"revision":1,"unresolvedCaseIds":["case-1"]}')) WHERE id=?""", (ids['run-3'],))
        c.execute('INSERT INTO corpus_failures VALUES(?,?,?,?,?,?,?,?)',
                  ('failure-4', 'page-1', 'run-4', 'doc-1', encoded(['field-1']).decode(), 'site_error', NOW / 1000, 0))
    with store.connect(True) as c:
        remove(c, runs, devices)
        kept = {r[0] for r in c.execute("SELECT json_extract(data,'$.runId') FROM browser_diagnostic_history")}
    assert kept == {'run-1', 'run-2', 'run-3', 'run-4'}


def test_the_newest_runs_are_kept_up_to_the_limit_and_a_pinned_run_does_not_count(tmp_path, monkeypatch):
    from jobs_radar import event_log
    monkeypatch.setattr(event_log, 'MAX_RUNS', 3)
    clock = [NOW + 100]
    store = Store(tmp_path / 'limit.sqlite')
    diagnostics = Diagnostics(store, lambda: clock[0])
    for job in range(1, 7):
        diagnostics.receive('device', {'protocolVersion': 1, 'history': [run(job, NOW + job)]})
    oldest = next(row['id'] for row in diagnostics.history()['applications'] if row['lastSeen'] == NOW + 1)
    diagnostics.retain(oldest, 'notes/cases/synthetic-oldest.md')
    clock[0] += event_log.CLEANUP_INTERVAL_MS
    diagnostics.maintain()
    with store.connect(read_only=True) as c:
        kept = {r[0] for r in c.execute("SELECT json_extract(data,'$.runId') FROM browser_diagnostic_history")}
    assert kept == {'run-1', 'run-4', 'run-5', 'run-6'}


def test_choosing_opens_an_archive_only_when_its_age_or_the_number_of_runs_can_expire_it(history):
    from jobs_radar.event_log import expired
    store, control, send = history
    send([run(1, NOW)])
    old = NOW - (RETENTION_DAYS + 1) * 86400000
    with store.connect(True) as c:
        # A recent archive that could not be opened at all, and an old ordinary one.
        c.execute('INSERT INTO browser_diagnostic_history VALUES(?,?,?,?,?,?)', ('recent', 'device', 'https://example.test', NOW, NOW, 'not an archive'))
        c.execute('INSERT INTO browser_diagnostic_history VALUES(?,?,?,?,?,?)', ('old', 'device', 'https://example.test', old, old, '{"runId":"run-old"}'))
    with store.connect(read_only=True) as c:
        runs, devices = expired(c, NOW)
    assert runs == [('old', old)] and devices == []
