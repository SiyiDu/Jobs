"""Explicit, versioned owner correction of a recorded successful submission."""
import json
import time

from .profiles import ProfileConflict


def manual_placeholder(c, target):
    """Only an unchanged board attestation can be folded into its ATS record."""
    from .application_state import manual_id, seed_progress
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
    from .application_state import matching_applications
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


def scoped_posting_key(c, url):
    """A provider's posting route or an already verified alias, without URL hints."""
    from .cross_platform_identity import endpoint as cross_platform_endpoint
    from .dover_identity import disputed
    from .posting_keys import job_key
    from .public_job_url import public_job_url
    from .public_posting_identity import target
    from .verified_postings import canonical_key
    from .posting_keys import workday_endpoint

    if not isinstance(url, str):
        return None
    url = public_job_url(url)
    raw = job_key(url)
    key = canonical_key(raw, c)
    public = target(url)
    if public and public['kind'] == 'dover' and disputed(c, public['number']):
        return None
    if (key != raw or workday_endpoint(url) or cross_platform_endpoint(url)
            or json.loads(raw)[1] in {'comeet', 'smartrecruiters'}
            or public and public['kind'] in {'apple', 'icims'}):
        return key
    return None


def check_bound_attempt(c, app, source, old_url, source_url, observed):
    from .application_state import receipt_application
    from .job_match import job_index, posting_key
    from .verified_postings import canonical_key

    jid = app['job_id']
    key = scoped_posting_key(c, source_url)
    if (not key or key != scoped_posting_key(c, old_url)
            or key != canonical_key(source, c) or key != canonical_key(app['job_key'], c)):
        raise ValueError('Source and application must identify the same scoped official posting')
    source_keys = {posting_key(row[0], c) for row in c.execute(
        "SELECT json_extract(payload,'$.apply_url') FROM observations WHERE job_id=?", (jid,))}
    if (source_keys != {key} or job_index(c).get(key) != {jid}
            or receipt_application(c, jid, key)['application_id'] != app['application_id']):
        raise ValueError('Conflicting posting or application identity requires separate review')
    if app['status'] not in {'submitted', 'submitted_unconfirmed'} or app['confirmed_at'] is not None:
        raise ValueError('Confirmation correction requires an unconfirmed submission')
    attempts = {scoped_posting_key(c, item.get('reference')) for item in json.loads(app['evidence'] or '[]')
                if item.get('type') == 'submit_attempt'}
    if attempts != {key} or observed < app['attempted_at']:
        raise ValueError('Confirmation requires a recorded submit attempt for this posting before the observed receipt')


def confirm(c, app, value):
    from .application_state import write_state
    from .comeet_binding import bind
    from .comeet_identity import posting as comeet_posting
    from .posting_keys import job_key
    from .submission_events import observed_timestamp
    if not isinstance(value, dict) or set(value) != {
        'job_id', 'expected_job_version', 'source_url', 'reference', 'observed_at'
    }:
        raise ValueError('Confirmation requires exact source, versions and observed evidence')
    reference = value['reference']
    if not isinstance(reference, str) or not 1 <= len(reference.strip()) <= 1000:
        raise ValueError('Confirmation evidence is required')
    source_url = value['source_url']
    if not isinstance(source_url, str):
        raise ValueError('Confirmation requires the public posting URL')
    observed = observed_timestamp(value['observed_at'])
    if not 1577836800 <= observed <= time.time() + 600:
        raise ValueError('Use the actual timezone-aware confirmation timestamp')
    target = c.execute('SELECT * FROM applications WHERE job_id=?', (value['job_id'],)).fetchone()
    source = c.execute('SELECT job_key FROM jobs WHERE id=?', (value['job_id'],)).fetchone()
    if (not target or not source or type(value['expected_job_version']) is not int
            or target['version'] != value['expected_job_version']):
        raise ProfileConflict('Target posting changed; read it again')
    if not app['record'] or app['attempted_at'] is None:
        raise ValueError('Confirmation correction requires an existing submission record')
    old_url = json.loads(app['record'])['jobLink']
    same_job = app['job_id'] == target['job_id']
    embedded_comeet = comeet_posting(old_url) and not comeet_posting(source_url)
    if same_job and not embedded_comeet:
        check_bound_attempt(c, app, source[0], old_url, source_url, observed)
        fresh = app
    else:
        if job_key(source_url) != source[0]:
            raise ValueError('Source URL does not identify the requested posting')
        merge = not same_job and manual_placeholder(c, target)
        if not same_job and (not app['job_id'].startswith('external:') or not merge and (
            target['record'] or target['status'] != 'not_started' or target['version'] != 0)
        ):
            raise ValueError('Only an untouched posting or unchanged board confirmation can be attached')
        bind(c, old_url, source_url, evidence={'owner': reference, 'observed_at': value['observed_at']})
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
