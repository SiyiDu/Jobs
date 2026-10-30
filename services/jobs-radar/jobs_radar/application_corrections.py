"""Explicit, versioned owner correction of a recorded successful submission."""
import json
import time

from .profiles import ProfileConflict


def manual_placeholder(c, target):
    """Only an unchanged board attestation can be folded into its ATS record."""
    from .application_records import manual_id, seed_progress
    snapshot = c.execute('SELECT * FROM owner_submission_undo WHERE job_id=?', (target['job_id'],)).fetchone()
    before = json.loads(snapshot['application']) if snapshot else {}
    return bool(target['application_id'] == manual_id(target['job_id'])
        and target['record_version'] == 1 and target['status'] == 'submitted'
        and not target['deleted'] and snapshot and snapshot['version'] == target['version']
        and before.get('status') == 'not_started' and before.get('version') == 0
        and not before.get('record') and before.get('attempted_at') is None
        and before.get('confirmed_at') is None
        and json.loads(target['progress'] or '{}') == seed_progress(target['application_id']))


def merge_placeholder(c, app, target):
    from .application_records import matching_applications
    from .comeet_identity import posting
    key = posting(json.loads(app['record'])['jobLink'])
    identities = {r['application_id'] for r in matching_applications(c, key) if r['record']}
    if identities != {app['application_id'], target['application_id']}:
        raise ValueError('Additional application identities require separate review')
    c.execute('DELETE FROM applications WHERE job_id=?', (target['job_id'],))
    c.execute('UPDATE applications SET job_id=?,job_key=?,version=?,evidence=? WHERE job_id=?',
        (target['job_id'], key, max(app['version'], target['version']),
         json.dumps(json.loads(app['evidence']) + json.loads(target['evidence'])), app['job_id']))
    c.execute('UPDATE application_events SET application_id=?,job_id=? WHERE application_id=? OR job_id IN (?,?)',
        (app['application_id'], target['job_id'], target['application_id'], app['job_id'], target['job_id']))
    # The board undo predates the official receipt and must not erase it.
    c.execute('DELETE FROM owner_submission_undo WHERE job_id=?', (target['job_id'],))
    c.execute("INSERT INTO application_events(event_key,application_id,job_id,kind,payload,created) VALUES(?,?,?,'identity_merge',?,?)",
        ('merge:'+target['application_id'], app['application_id'], target['job_id'],
         json.dumps({'retired_application_id': target['application_id'], 'previous': dict(target)}), time.time()))


def confirm(c, app, value):
    from .application_records import write_state
    from .comeet_identity import bind
    from .job_match import job_key
    from .submission_events import observed_timestamp
    if not isinstance(value, dict) or set(value) != {
        'job_id', 'expected_job_version', 'source_url', 'reference', 'observed_at'
    }:
        raise ValueError('Confirmation requires exact source, versions and observed evidence')
    reference = value['reference']
    if not isinstance(reference, str) or not 1 <= len(reference.strip()) <= 1000:
        raise ValueError('Confirmation evidence is required')
    observed = observed_timestamp(value['observed_at'])
    if not 1577836800 <= observed <= time.time() + 600:
        raise ValueError('Use the actual timezone-aware confirmation timestamp')
    target = c.execute('SELECT * FROM applications WHERE job_id=?', (value['job_id'],)).fetchone()
    source = c.execute('SELECT job_key FROM jobs WHERE id=?', (value['job_id'],)).fetchone()
    if (not target or not source or type(value['expected_job_version']) is not int
            or target['version'] != value['expected_job_version']):
        raise ProfileConflict('Target posting changed; read it again')
    if job_key(value['source_url']) != source[0]:
        raise ValueError('Source URL does not identify the requested posting')
    merge = app['job_id'] != target['job_id'] and manual_placeholder(c, target)
    if app['job_id'] != target['job_id'] and (
        not app['job_id'].startswith('external:') or not merge and (
            target['record'] or target['status'] != 'not_started' or target['version'] != 0)
    ):
        raise ValueError('Only an untouched posting or unchanged board confirmation can be attached')
    old = json.loads(app['record'])
    if app['attempted_at'] is None:
        raise ValueError('Confirmation correction requires an existing submission record')
    bind(c, old['jobLink'], value['source_url'], evidence={'owner': reference, 'observed_at': value['observed_at']})
    if merge:
        merge_placeholder(c, app, target)
    fresh = c.execute('SELECT * FROM applications WHERE application_id=?', (app['application_id'],)).fetchone()
    if fresh['job_id'] != target['job_id']:
        raise ValueError('Application could not be uniquely attached')
    evidence = json.loads(fresh['evidence'] or '[]')
    evidence.append({'type': 'official_success', 'reference': reference,
                     'observed_at': value['observed_at'], 'reported_by': 'owner'})
    write_state(c, fresh['job_id'], dict(status='submitted', confirmed_at=fresh['confirmed_at'] or observed,
        submission_error=None, detail='网站已确认', evidence=json.dumps(evidence), updated=time.time()),
        version_step=1, record_step=1, reason='owner_confirmation_correction')
