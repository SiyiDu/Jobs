import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

BASH = shutil.which('bash') if os.name != 'nt' else 'C:/Program Files/Git/bin/bash.exe'
pytestmark = pytest.mark.skipif(not BASH or not Path(BASH).exists(), reason='Bash is required for the release transaction')
SCRIPT = Path(__file__).parents[1] / 'deploy' / 'switch_release.sh'
STUB = Path(__file__).parent / 'fixtures' / 'release_commands.py'


def setup(tmp_path, failure=None, changes_data=False):
    live, stage, archive = [tmp_path / name for name in ('live', 'stage', 'archive')]
    for path in [live / 'data', stage, archive, tmp_path / 'bin']:
        path.mkdir(parents=True)
    (live / 'RELEASE').write_text('aaaaaaaaaaaa')
    (live / 'website.js').write_text('old website')
    (live / 'data' / 'jobs.sqlite').write_text('old schema with data')
    (stage / 'RELEASE').write_text('bbbbbbbbbbbb')
    (stage / 'website.js').write_text('new website')
    state = {'images': {'jobs-radar:0.1.0': 'aaaaaaaaaaaa', 'jobs-radar:bbbbbbbbbbbb': 'bbbbbbbbbbbb'},
             'active': 'aaaaaaaaaaaa', 'running': True, 'calls': [], 'fail': failure,
             'changes_data': ['bbbbbbbbbbbb'] if changes_data else []}
    (tmp_path / 'state.json').write_text(json.dumps(state))
    for name in ['docker', 'systemctl', 'sudo', 'flock', 'sleep', 'curl', 'tar', 'rsync']:
        wrapper = tmp_path / 'bin' / name
        wrapper.write_text('#!/bin/bash\nexec "' + Path(sys.executable).as_posix() + '" -S "' + STUB.as_posix() + '" ' + name + ' "$@"\n')
        wrapper.chmod(0o755)
    python = tmp_path / 'bin' / 'python3'
    converter = 'script=$(cygpath -w "$1")' if os.name == 'nt' else 'script=$1'
    python.write_text('#!/bin/bash\nif [[ "$1" = */release_helpers.py ]]; then\n' + converter
        + '\nshift\nexec "' + Path(sys.executable).as_posix() + '" -S "' + STUB.with_name('release_helper_host.py').as_posix()
        + '" "$script" "$@"\nfi\nexec "' + Path(sys.executable).as_posix() + '" "$@"\n')
    python.chmod(0o755)
    return live, stage, archive


def run(tmp_path, target='bbbbbbbbbbbb', overrides=None, stage=None, image_id=None, option=None):
    env = dict(os.environ, RELEASE_TEST_ROOT=str(tmp_path), MSYS_NO_PATHCONV='1')
    env.update(overrides or {})
    bin_path = (tmp_path / 'bin').as_posix()
    if os.name == 'nt':
        bin_path = '/' + bin_path[0].lower() + bin_path[2:]
    # Bash expands its existing PATH after importing the Windows environment.
    command = 'export PATH="' + bin_path + ':$PATH"; exec bash "$@"'
    result = subprocess.run([BASH, '-c', command, 'release-test', str(SCRIPT), target,
                             str(tmp_path / 'live'), str(stage or tmp_path / 'stage'), str(tmp_path / 'archive'),
                             *([] if target == '--rollback' else [image_id or 'sha256:' + hashlib.sha256(target.encode()).hexdigest()]),
                             *([option] if option else [])],
                            env=env, capture_output=True, text=True, timeout=45)
    state = json.loads((tmp_path / 'state.json').read_text())
    return result, state


def index(calls, prefix):
    return next(i for i, call in enumerate(calls) if call[:len(prefix)] == prefix)


def timer_calls(state, action):
    return [call for call in state['calls'] if call[:2] == ['systemctl', action]]


def test_candidate_serving_wrong_website_is_rejected_before_downtime(tmp_path):
    live, _, _ = setup(tmp_path, 'website_mismatch')
    (live / '.web').mkdir()
    (live / '.web/state.json').write_text('{}')
    wrapper = tmp_path / 'bin/python3'
    wrapper.write_text(wrapper.read_text().replace('#!/bin/bash', '''#!/bin/bash
if [[ "$1" = */web_release.py && "$2" = prepare-service ]]; then
  echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  exit 0
fi'''))
    result, state = run(tmp_path)
    assert result.returncode != 0 and 'Injected website_mismatch' in result.stderr
    assert state['running'] and state['active'] == 'aaaaaaaaaaaa'
    assert not any(call[:3] == ['docker', 'compose', 'stop'] for call in state['calls'])
    assert not timer_calls(state, 'stop')


@pytest.mark.parametrize('failure', ['snapshot', 'format', 'probe'])
@pytest.mark.parametrize('changes_data', [False, True])
def test_failure_before_the_switch_never_stops_the_website_or_pauses_writers(tmp_path, failure, changes_data):
    live, _, _ = setup(tmp_path, failure, changes_data)
    result, state = run(tmp_path)
    assert result.returncode != 0, result.stdout + result.stderr
    assert state.get('failed') and 'Injected ' + failure in result.stderr
    assert state['active'] == 'aaaaaaaaaaaa' and state['running']
    assert not any(call[:2] == ['docker', 'compose'] and call[2] in ('stop', 'up') for call in state['calls'])
    assert not timer_calls(state, 'stop') and not timer_calls(state, 'start')
    assert (live / 'RELEASE').read_text() == 'aaaaaaaaaaaa'
    assert (live / 'website.js').read_text() == 'old website'
    assert (live / 'data' / 'jobs.sqlite').read_text() == 'old schema with data'
    assert not (live / 'data' / '.release-maintenance').exists()
    assert not list((live / 'data').rglob('trial.sqlite'))
    assert 'probe' not in state


@pytest.mark.parametrize('changes_data, failure', [(False, 'code_copy'), (True, 'fresh_snapshot'), (True, 'code_copy'), (True, 'probe_live')])
def test_failure_during_the_switch_restores_matching_website_code_and_data(tmp_path, changes_data, failure):
    live, _, _ = setup(tmp_path, failure, changes_data)
    result, state = run(tmp_path)
    assert result.returncode != 0, result.stdout + result.stderr
    assert 'previous code, website and database are restored' in result.stderr
    assert state.get('failed') and 'Injected ' + failure in result.stderr
    assert state['active'] == 'aaaaaaaaaaaa' and state['running']
    assert (live / 'RELEASE').read_text() == 'aaaaaaaaaaaa'
    assert (live / 'website.js').read_text() == 'old website'
    assert (live / 'data' / 'jobs.sqlite').read_text() == 'old schema with data'
    assert not (live / 'data' / '.release-maintenance').exists()
    for call in state['calls']:
        if call[0] == 'curl':
            assert '--connect-timeout' in call and '--max-time' in call
    assert 'probe' not in state
    assert len(timer_calls(state, 'start')) == (2 if changes_data else 0)


def test_unchanged_data_takes_the_snapshot_while_serving_and_keeps_writers_running(tmp_path):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'writers: kept' in result.stdout
    assert state['active'] == 'bbbbbbbbbbbb' and state['running']
    assert state['snapshots'] == [{'running': True, 'replace': False}]
    [trial] = state['probes']
    assert trial['image'] == 'bbbbbbbbbbbb' and trial['database'].endswith('/trial.sqlite')
    calls = state['calls']
    assert index(calls, ['docker', 'exec']) < index(calls, ['docker', 'compose', 'stop'])
    assert not timer_calls(state, 'stop') and not timer_calls(state, 'start')
    assert not any(call[:2] == ['systemctl', 'is-active'] for call in calls)
    assert (live / 'data/jobs.sqlite').read_text() == 'old schema with data'
    [snapshot] = (live / 'data/migrations').rglob('pre-change.sqlite')
    assert snapshot.read_text() == 'old schema with data'
    assert not list((live / 'data').rglob('trial.sqlite'))
    assert not (live / 'data/.release-maintenance').exists()


@pytest.mark.parametrize('reason', ['changes_data', 'requested'])
def test_changed_data_pauses_writers_and_snapshots_the_stopped_database_first(tmp_path, reason):
    live, _, _ = setup(tmp_path, changes_data=reason == 'changes_data')
    result, state = run(tmp_path, option='careful' if reason == 'requested' else None)
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'writers: paused' in result.stdout
    assert state['active'] == 'bbbbbbbbbbbb' and state['running']
    assert state['snapshots'] == [{'running': True, 'replace': False}, {'running': False, 'replace': True}]
    calls = state['calls']
    assert index(calls, ['systemctl', 'stop']) < index(calls, ['docker', 'compose', 'stop'])
    assert len(timer_calls(state, 'start')) == 2
    probes = [probe['database'].rsplit('/', 1)[-1] for probe in state['probes']]
    assert probes == ['trial.sqlite', 'jobs.sqlite'] and all(probe['image'] == 'bbbbbbbbbbbb' for probe in state['probes'])
    changed = reason == 'changes_data'
    assert (live / 'data/jobs.sqlite').read_text() == ('new schema with preserved data' if changed else 'old schema with data')
    [snapshot] = (live / 'data/migrations').rglob('pre-change.sqlite')
    assert snapshot.read_text() == 'old schema with data'
    assert not list((live / 'data').rglob('trial.sqlite'))


def test_unknown_release_option_is_refused_before_any_command(tmp_path):
    setup(tmp_path)
    result, state = run(tmp_path, option='fast')
    assert result.returncode == 2 and state['calls'] == []


@pytest.mark.parametrize('trailing_newline', [True, False])
def test_compatible_rollback_keeps_post_release_writes_and_restores_code(tmp_path, trailing_newline):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert state['active'] == 'bbbbbbbbbbbb'
    assert (live / 'website.js').read_text() == 'new website'
    if not trailing_newline:
        metadata = live / '.rollback-target'
        metadata.write_text(metadata.read_text().removesuffix('\n'))
    (live / 'data' / 'jobs.sqlite').write_text('new owner records after release')
    result, state = run(tmp_path, '--rollback')
    assert result.returncode == 0, result.stdout + result.stderr
    assert state['active'] == 'aaaaaaaaaaaa'
    assert (live / 'website.js').read_text() == 'old website'
    assert (live / 'RELEASE').read_text() == 'aaaaaaaaaaaa'
    assert (live / 'data' / 'jobs.sqlite').read_text() == 'new owner records after release'


def retention_calls(state):
    return [call for call in state['calls'] if call[0] == 'sudo' and any(value.endswith('/prune_releases.py') for value in call)]


@pytest.mark.parametrize('failure', ['probe', 'public_verify'])
def test_failed_release_retires_no_recovery_copies(tmp_path, failure):
    setup(tmp_path, failure)
    result, state = run(tmp_path)
    assert result.returncode != 0 and not retention_calls(state)


def test_release_and_rollback_do_not_run_retention(tmp_path):
    live, _, archive = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert not retention_calls(state)
    assert (live / '.rollback-target').exists()
    state['calls'] = []
    (tmp_path / 'state.json').write_text(json.dumps(state))
    result, state = run(tmp_path, '--rollback')
    assert result.returncode == 0, result.stdout + result.stderr
    assert not retention_calls(state)


def test_candidate_digest_mismatch_refuses_before_any_writer_is_paused(tmp_path):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path, image_id='sha256:' + '0' * 64)
    assert result.returncode != 0 and 'tag changed' in result.stderr
    assert (live / 'data/jobs.sqlite').read_text() == 'old schema with data'
    assert not any(call[:2] in (['docker', 'create'], ['docker', 'tag']) or call[0] == 'sudo' for call in state['calls'])


def test_same_commit_with_a_different_image_is_refused_before_retagging_or_pause(tmp_path):
    live, stage, _ = setup(tmp_path)
    state_path = tmp_path / 'state.json'
    state = json.loads(state_path.read_text())
    state['images']['jobs-radar:aaaaaaaaaaaa'] = 'aaaaaaaaaaaa'
    replacement = 'sha256:' + 'd' * 64
    state['image_ids'] = {'jobs-radar:aaaaaaaaaaaa': replacement}
    state_path.write_text(json.dumps(state))
    (stage / 'RELEASE').write_text('aaaaaaaaaaaa')
    result, state = run(tmp_path, 'aaaaaaaaaaaa', image_id=replacement)
    assert result.returncode != 0 and 'same commit' in result.stderr
    assert not any(call[:2] in (['docker', 'create'], ['docker', 'tag']) or call[0] == 'sudo' for call in state['calls'])
    assert (live / 'data/jobs.sqlite').read_text() == 'old schema with data'


@pytest.mark.parametrize('failure', ['writer_inventory', 'writer_unit_error', 'writer_unit_unknown'])
def test_unknown_writer_state_never_reaches_maintenance_or_database_changes(tmp_path, failure):
    live, _, _ = setup(tmp_path, failure, changes_data=True)
    result, state = run(tmp_path)
    assert result.returncode != 0 and 'Cannot confirm background writers' in result.stderr
    assert (live / 'data/jobs.sqlite').read_text() == 'old schema with data'
    assert not (live / 'data/.release-maintenance').exists()
    assert state['running'] and state['active'] == 'aaaaaaaaaaaa'
    assert not any(call[:3] == ['docker', 'compose', 'stop'] for call in state['calls'])
    creates = [call for call in state['calls'] if call[:2] == ['docker', 'create']]
    assert 'HEADROOM_BYTES' in creates[0][creates[0].index('-c') + 1]
    assert creates[0][creates[0].index('-v') + 1].endswith('/data:ro')
    assert not any(call[:2] == ['systemctl', 'start'] for call in state['calls'])


def test_tag_replacement_after_preflight_cannot_change_migration_probe_or_activation_image(tmp_path):
    setup(tmp_path)
    state_path = tmp_path / 'state.json'
    state = json.loads(state_path.read_text())
    state['mutate_candidate_tag'] = True
    state_path.write_text(json.dumps(state))
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stderr
    expected = 'sha256:' + hashlib.sha256(b'bbbbbbbbbbbb').hexdigest()
    creates = [call for call in state['calls'] if call[:2] == ['docker', 'create']]
    assert creates and all(call[call.index('--entrypoint') + 2] == expected for call in creates)
    assert state['active'] == 'bbbbbbbbbbbb'
    assert state['images']['jobs-radar:bbbbbbbbbbbb'] == 'cccccccccccc'


@pytest.mark.parametrize('failure', ['public_start', 'public_verify', 'daemon_public_start'])
def test_failed_public_rollback_keeps_accepted_writes_even_when_cli_reports_failure(tmp_path, failure):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stderr
    state.update(fail=failure, write_on_start='aaaaaaaaaaaa')
    (tmp_path / 'state.json').write_text(json.dumps(state))
    before = len(state['calls'])
    result, state = run(tmp_path, '--rollback')
    assert result.returncode != 0 and 'no database was rolled back' in result.stderr
    assert state['accepted_write'] and not state['running']
    assert (live / 'data/jobs.sqlite').read_text() == 'accepted owner write after public start'
    assert (live / 'data/.release-maintenance').exists()
    assert not (live / 'data/late-daemon-cli-write').exists()
    assert not any(any('restore_release.py' in arg for arg in call) for call in state['calls'][before:])
    assert not any(call[:2] == ['systemctl', 'start'] for call in state['calls'][before:])


def test_failed_public_release_preserves_migration_and_holds_service_for_review(tmp_path):
    live, _, _ = setup(tmp_path, 'health', changes_data=True)
    result, state = run(tmp_path)
    assert result.returncode != 0 and not state['running']
    assert state['active'] == 'bbbbbbbbbbbb'
    assert (live / 'data/jobs.sqlite').read_text() == 'new schema with preserved data'
    assert (live / 'data/.release-maintenance').exists()
    assert not any(any('restore_release.py' in arg for arg in call) for call in state['calls'])


@pytest.mark.parametrize('locked', ['8', '9'])
def test_host_and_existing_live_lock_both_refuse_before_image_or_data_operations(tmp_path, locked):
    setup(tmp_path)
    state_path = tmp_path / 'state.json'
    state = json.loads(state_path.read_text())
    state['busy_lock'] = locked
    state_path.write_text(json.dumps(state))
    result, state = run(tmp_path)
    assert result.returncode != 0
    assert state['calls'] == [['flock', '-n', '8']] + ([['flock', '-n', '9']] if locked == '9' else [])


@pytest.mark.parametrize('tamper', ['archive', 'image', 'metadata', 'metadata_extra'])
def test_rollback_refuses_unpaired_recorded_image_and_archive(tmp_path, tamper):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stderr
    metadata = (live / '.rollback-target').read_text().splitlines()
    assert len(metadata) == 4 and metadata[2].startswith('sha256:')
    if tamper == 'archive':
        Path(metadata[1]).write_text('tampered backup')
    elif tamper == 'image':
        state['images']['jobs-radar:previous'] = 'cccccccccccc'
        (tmp_path / 'state.json').write_text(json.dumps(state))
    elif tamper == 'metadata_extra':
        (live / '.rollback-target').write_text('\n'.join(metadata) + '\n\n')
    else:
        (live / '.rollback-target').write_text('\n'.join(metadata[:2]) + '\n')
    before = len(state['calls'])
    result, state = run(tmp_path, '--rollback')
    assert result.returncode != 0
    assert not any(call[:2] == ['docker', 'create'] or call[0] == 'sudo' for call in state['calls'][before:])
    assert state['active'] == 'bbbbbbbbbbbb'


def test_incompatible_rollback_refuses_before_touching_live_state(tmp_path):
    live, _, _ = setup(tmp_path)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    state['schemas'] = {'aaaaaaaaaaaa': 'pre-v2', 'bbbbbbbbbbbb': 'v2'}
    (tmp_path / 'state.json').write_text(json.dumps(state))
    before = (live / 'data' / 'jobs.sqlite').read_bytes()
    result, state = run(tmp_path, '--rollback')
    assert result.returncode != 0
    assert state['active'] == 'bbbbbbbbbbbb' and state['running']
    assert (live / 'data' / 'jobs.sqlite').read_bytes() == before
    assert not (live / 'data' / '.release-maintenance').exists()


def test_failed_release_preserves_the_existing_previous_version_and_rollback_record(tmp_path):
    live, _, archive = setup(tmp_path, 'probe')
    state_path = tmp_path / 'state.json'
    state = json.loads(state_path.read_text())
    state['images']['jobs-radar:previous'] = 'cccccccccccc'
    state_path.write_text(json.dumps(state))
    prior = 'cccccccccccc\n' + str(archive / 'code-cccccccccccc-original.tgz') + '\n'
    (live / '.rollback-target').write_text(prior)
    result, state = run(tmp_path)
    assert result.returncode != 0
    assert state['images']['jobs-radar:previous'] == 'cccccccccccc'
    assert (live / '.rollback-target').read_text() == prior
    assert state['active'] == 'aaaaaaaaaaaa'


def test_failed_trial_never_stops_or_reopens_the_website(tmp_path):
    setup(tmp_path, 'probe')
    result, state = run(tmp_path)
    assert result.returncode != 0
    assert state['running'] and state['active'] == 'aaaaaaaaaaaa'
    assert not any(call[:2] == ['docker', 'compose'] and call[2] in ('stop', 'up') for call in state['calls'])


def test_candidate_and_recovered_image_are_checked_before_opening_a_port(tmp_path):
    setup(tmp_path, 'code_copy')
    result, state = run(tmp_path)
    assert result.returncode != 0
    assert [probe['image'] for probe in state['probes']] == ['bbbbbbbbbbbb', 'aaaaaaaaaaaa']
    calls = state['calls']
    starts = [i for i, call in enumerate(calls) if call[:3] == ['docker', 'compose', 'up']]
    assert len(starts) == 1
    for start in starts:
        checks = calls[:start]
        probes = [call for call in checks if call[:2] == ['docker', 'create'] and '-m' in call]
        assert len(probes) == 2
        assert all(probe[probe.index('--network') + 1] == 'none' for probe in probes)
        assert not any(arg in probe for probe in probes for arg in ('-p', '--publish', '--network=host'))
        assert any(call[:2] == ['docker', 'exec'] for call in checks)
        assert any(call[:3] == ['docker', 'rm', '-f'] for call in checks)


@pytest.mark.parametrize('existing_pause', [True, False])
def test_timers_stay_paused_when_container_marker_exists_or_cannot_be_read(tmp_path, existing_pause):
    live, _, _ = setup(tmp_path, None if existing_pause else 'maintenance_check')
    if existing_pause:
        (live / 'data/.release-maintenance').write_text('interrupted release')
    result, state = run(tmp_path)
    assert 'background writers stay paused' in result.stderr
    assert not any(call[:2] == ['systemctl', 'start'] for call in state['calls'])
    checks = [call for call in state['calls'] if call[:2] == ['docker', 'create'] and '.stat()' in call[-1]]
    assert checks and all(call[call.index('--user') + 1] == '10001:10001' for call in checks)
    if existing_pause:
        assert result.returncode != 0
        assert (live / 'data/.release-maintenance').read_text() == 'interrupted release'
        assert not any(call[:3] == ['docker', 'compose', 'stop'] for call in state['calls'])
    else:
        assert state['active'] == 'bbbbbbbbbbbb'


def test_timers_resume_only_after_the_container_confirms_marker_absence(tmp_path):
    setup(tmp_path, changes_data=True)
    result, state = run(tmp_path)
    assert result.returncode == 0, result.stderr
    calls = state['calls']
    checked = next(index for index, call in enumerate(calls) if call[:2] == ['docker', 'create'] and '.stat()' in call[-1])
    starts = [index for index, call in enumerate(calls) if call[:2] == ['systemctl', 'start']]
    assert len(starts) == 2 and all(index > checked for index in starts)


def rehearsal(tmp_path):
    root = tmp_path / 'jobs-radar-stage' / 'rehearsal-abc123456789abcd'
    setup(root)
    (root / 'stages').mkdir()
    stage = root / 'stages' / 'bbbbbbbbbbbb'
    (root / 'stage').rename(stage)
    namespace = 'jobs-radar-rehearsal-abc123456789abcd'
    config = dict(name=namespace, services={'mcp': dict(image=namespace + ':0.1.0', network_mode='none',
        volumes=[dict(type='bind', source=str(root / 'live' / 'data'), target='/data')])})
    (root / 'compose.yaml').write_text(json.dumps(config))
    state = json.loads((root / 'state.json').read_text())
    state['images'] = {key.replace('jobs-radar:', namespace + ':'): value for key, value in state['images'].items()}
    (root / 'state.json').write_text(json.dumps(state))
    env = dict(JOBS_RELEASE_REHEARSAL_ROOT=str(root), JOBS_RELEASE_IMAGE_PREFIX=namespace,
        JOBS_RELEASE_COMPOSE_PROJECT=namespace, JOBS_RELEASE_VERIFY_MODE='container', JOBS_RELEASE_MANAGE_TIMERS='0',
        COMPOSE_FILE=str(root / 'compose.yaml'))
    return root, stage, env


def test_isolated_release_uses_only_private_namespace_and_never_host_timers(tmp_path):
    root, stage, env = rehearsal(tmp_path)
    result, state = run(root, overrides=env, stage=stage)
    assert result.returncode == 0, result.stdout + result.stderr
    assert not any(call[0] in {'sudo', 'systemctl', 'curl'} for call in state['calls'])
    tags = [call[-1] for call in state['calls'] if call[:2] == ['docker', 'tag']]
    assert tags and all(tag.startswith(env['JOBS_RELEASE_IMAGE_PREFIX'] + ':') for tag in tags)
    assert not any('jobs-radar:0.1.0' in call or 'jobs-radar:previous' in call for call in state['calls'])


@pytest.mark.parametrize('escape', ['timers_only', 'project', 'root', 'live_mount', 'public_port', 'network', 'compose_file',
                                   'missing_stage', 'dangling_compose', 'symlink_stage'])
def test_rehearsal_overrides_cannot_disable_production_guards(tmp_path, escape):
    root, stage, env = rehearsal(tmp_path)
    if escape == 'timers_only':
        env = {'JOBS_RELEASE_MANAGE_TIMERS': '0'}
    elif escape == 'project':
        env['JOBS_RELEASE_COMPOSE_PROJECT'] = 'jobs-radar'
    elif escape == 'root':
        env['JOBS_RELEASE_REHEARSAL_ROOT'] = str(root / 'live')
    elif escape == 'compose_file':
        env['COMPOSE_FILE'] = str(root / 'outside.yaml')
    elif escape == 'missing_stage':
        stage = root / 'stages' / 'missing'
    elif escape in {'dangling_compose', 'symlink_stage'}:
        if escape == 'dangling_compose':
            link, target = root / 'compose.yaml', root / 'missing.yaml'
            link.unlink()
        else:
            link, target = stage, tmp_path / 'outside-stage'
            stage.rename(stage.with_name('retained-stage'))
            target.mkdir()
        try:
            link.symlink_to(target, target_is_directory=escape == 'symlink_stage')
        except OSError:
            pytest.skip('Host does not permit fixture symlinks')
    else:
        path = root / 'compose.yaml'
        config = json.loads(path.read_text())
        service = config['services']['mcp']
        if escape == 'live_mount': service['volumes'][0]['source'] = str(tmp_path / 'production')
        if escape == 'public_port': service['ports'] = [{'published': '8796', 'target': 8796}]
        if escape == 'network': service['network_mode'] = 'host'
        path.write_text(json.dumps(config))
    before = (root / 'live/data/jobs.sqlite').read_bytes()
    result, state = run(root, overrides=env, stage=stage)
    assert result.returncode != 0
    assert (root / 'live/data/jobs.sqlite').read_bytes() == before
    assert not any(call[0] in {'sudo', 'systemctl', 'rsync', 'tar'} or call[:2] in [['docker', 'run'], ['docker', 'tag']] for call in state['calls'])


def test_insufficient_capacity_refuses_before_any_live_writer_is_paused(tmp_path):
    live, _, _ = setup(tmp_path,'capacity')
    result, state = run(tmp_path)
    assert result.returncode != 0 and state['running'] and state['active']=='aaaaaaaaaaaa'
    assert not (live/'data/.release-maintenance').exists()
    assert not any(call[0]=='sudo' or call[:3]==['docker','compose','stop'] for call in state['calls'])
    assert not (live/'data/migrations').exists()


@pytest.mark.parametrize('failure', [None, 'incompatible_schema', 'public_start', 'stale_base'])
def test_code_switch_never_copies_or_restores_the_database(tmp_path, failure):
    live, stage, _ = setup(tmp_path, failure)
    state_path = tmp_path / 'state.json'
    state = json.loads(state_path.read_text())
    state['images']['jobs-radar:aaaaaaaaaaaa'] = 'aaaaaaaaaaaa'
    state_path.write_text(json.dumps(state))
    (live / 'compose.yaml').write_text('JOBS_DATABASE_MODE: ready')
    for name in ('compose.yaml', 'pyproject.toml', 'requirements-lock.txt'):
        (stage / name).touch()
    for name in ('jobs_radar', 'config', 'contracts'):
        (stage / name).mkdir()
    base = 'c' * 12 if failure == 'stale_base' else 'a' * 12
    result, state = run(tmp_path, option=f'code={base}:' + 'b' * 40)
    assert not state.get('snapshots') and not retention_calls(state)
    assert state['running'] and not (live / 'data/.release-maintenance').exists()
    if failure:
        assert result.returncode != 0, result.stdout + result.stderr
        assert state['active'] == 'aaaaaaaaaaaa'
        if failure != 'public_start':
            assert not any(c[:3] == ['docker', 'compose', 'stop'] for c in state['calls'])
        if failure == 'stale_base':
            assert 'Production changed' in result.stderr
        else:
            assert state.get('failed'), result.stderr
        return
    assert result.returncode == 0, result.stdout + result.stderr
    assert state['active'] == 'bbbbbbbbbbbb' and (live / 'RUNTIME').read_text().strip() == 'aaaaaaaaaaaa'
    (live / 'data/jobs.sqlite').write_text('post-deploy applications')
    result, state = run(tmp_path, '--rollback')
    assert result.returncode == 0, result.stdout + result.stderr
    assert state['active'] == 'aaaaaaaaaaaa' and not state.get('snapshots')
    assert (live / 'data/jobs.sqlite').read_text() == 'post-deploy applications'


@pytest.mark.parametrize('plan', ['current', 'additive', 'board', 'guarded', 'invalid'])
def test_full_image_uses_declared_storage_plan(tmp_path, plan):
    live, stage, _ = setup(tmp_path)
    (stage / 'deploy').mkdir()
    (stage / 'deploy/storage_plan.py').touch()
    (stage / 'compose.yaml').write_text('JOBS_DATABASE_MODE: ready')
    state = tmp_path / 'state.json'
    state.write_text(json.dumps({**json.loads(state.read_text()), 'plan': plan}))
    result, state = run(tmp_path)
    if plan == 'invalid':
        assert result.returncode and state['active'] == 'aaaaaaaaaaaa'
        assert not any(call[:3] == ['docker', 'compose', 'stop'] for call in state['calls'])
        return
    assert result.returncode == 0, result.stderr
    assert state['active'] == 'bbbbbbbbbbbb' and state['running']
    assert (live / 'data/jobs.sqlite').read_text() == 'old schema with data'
    if plan in ('current', 'additive'):
        assert bool(state.get('added')) == (plan == 'additive')
        assert not state.get('snapshots') and not timer_calls(state, 'stop')
    elif plan == 'board':
        assert state['board_tasks'][:2] == [['prepare', True], ['publish', False]]
        assert state['snapshots'] == [{'running': False, 'replace': True}]
    else:
        assert [copy['running'] for copy in state['snapshots']] == [True, False]
