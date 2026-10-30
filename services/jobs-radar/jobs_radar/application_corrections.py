"""Explicit, versioned owner correction of a recorded successful submission."""
import json
import time

from .profiles import ProfileConflict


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
    if app['job_id'] != target['job_id'] and (
        not app['job_id'].startswith('external:') or target['record']
        or target['status'] != 'not_started' or target['version'] != 0
    ):
        raise ValueError('Only an unlinked record and untouched posting can be attached')
    old = json.loads(app['record'])
    if app['attempted_at'] is None:
        raise ValueError('Confirmation correction requires an existing submission record')
    bind(c, old['jobLink'], value['source_url'], evidence={'owner': reference, 'observed_at': value['observed_at']})
    fresh = c.execute('SELECT * FROM applications WHERE application_id=?', (app['application_id'],)).fetchone()
    if fresh['job_id'] != target['job_id']:
        raise ValueError('Application could not be uniquely attached')
    evidence = json.loads(fresh['evidence'] or '[]')
    evidence.append({'type': 'official_success', 'reference': reference,
                     'observed_at': value['observed_at'], 'reported_by': 'owner'})
    write_state(c, fresh['job_id'], dict(status='submitted', confirmed_at=fresh['confirmed_at'] or observed,
        submission_error=None, detail='网站已确认', evidence=json.dumps(evidence), updated=time.time()),
        version_step=1, record_step=1, reason='owner_confirmation_correction')
