"""Owner-paired extension receipts; exact URL identity, durable deduplication."""
import hashlib
import json
import re
import secrets
import time
from urllib.parse import urlsplit

from .identity import identity
from .submission_events import blocked_by_owner_undo

EXTENSION_ID = 'ccohapahbamkcbgkpegidkpknoeikiko'


def receipt_snapshot(payload):
    """The Profile a receipt's page was filled with; old extensions send only its ID and name."""
    from .profiles import Profiles
    try:
        profile_id = Profiles.identifier(payload.get('profile_id'))
    except ValueError:
        return None
    names = {'profile_name': ('profileName', 200), 'profile_version': ('profileVersion', 100),
             'resume_name': ('resumeName', 300), 'resume_sha256': ('resumeSha256', 64)}
    return {'profileId': profile_id, **{field: payload[name][:limit] for name, (field, limit) in names.items() if payload.get(name)}}


class ExtensionSync:
    def __init__(self, store):
        self.store = store
        if store.ready:
            return
        with store.connect() as c:
            c.executescript('''
              CREATE TABLE IF NOT EXISTS extension_devices(
                device_id TEXT PRIMARY KEY, token_hash TEXT UNIQUE, created REAL,
                expires REAL, last_seen REAL, revoked INTEGER DEFAULT 0);
            ''')

    def pair(self, device_id, extension_id):
        if extension_id != EXTENSION_ID or not isinstance(device_id, str) or not re.fullmatch(r'[a-zA-Z0-9-]{20,80}', device_id):
            raise ValueError('Invalid extension identity')
        token = secrets.token_urlsafe(48)
        now = time.time()
        with self.store.connect(True) as c:
            c.execute('''INSERT INTO extension_devices VALUES(?,?,?,?,?,0)
              ON CONFLICT(device_id) DO UPDATE SET token_hash=excluded.token_hash,
              expires=excluded.expires,last_seen=excluded.last_seen,revoked=0''',
              (device_id, hashlib.sha256(token.encode()).hexdigest(), now, now+180*86400, now))
        return {'token': token, 'device_id': device_id}

    def authenticate(self, token):
        if not isinstance(token, str) or not 40 <= len(token) <= 100:
            return None
        with self.store.connect(read_only=True) as c:
            row = c.execute('SELECT device_id FROM extension_devices WHERE token_hash=? AND revoked=0 AND expires>?',
                            (hashlib.sha256(token.encode()).hexdigest(), time.time())).fetchone()
            return row['device_id'] if row else None

    def disconnect(self, device_id):
        if not isinstance(device_id, str) or not re.fullmatch(r'[a-zA-Z0-9-]{20,80}', device_id):
            raise ValueError('Invalid device')
        with self.store.connect(True) as c:
            c.execute('UPDATE extension_devices SET revoked=1 WHERE device_id=?', (device_id,))
        return {'ok': True}

    @staticmethod
    def validate(payload):
        if not isinstance(payload, dict):
            raise ValueError('Invalid receipt')
        allowed = {'event_id', 'job_url', 'job_title', 'company', 'observed_at', 'proof', 'website_job_id', 'profile_id', 'profile_name', 'run_id', 'detail', 'embedded_source_url',
                   'profile_version', 'resume_name', 'resume_sha256'}
        if set(payload) - allowed:
            raise ValueError('Unexpected receipt fields')
        for name, limit in [('event_id', 80), ('job_url', 2000), ('job_title', 500), ('company', 250), ('observed_at', 80), ('proof', 40)]:
            if not isinstance(payload.get(name, ''), str) or len(payload.get(name, '')) > limit:
                raise ValueError('Invalid ' + name)
        if not re.fullmatch(r'[a-zA-Z0-9-]{20,80}', payload.get('event_id', '')):
            raise ValueError('Invalid event ID')
        if payload.get('proof') not in {'ats_confirmation', 'tracker_record', 'submit_attempt', 'submit_validation_error'}:
            raise ValueError('Invalid receipt proof')
        if 'website_job_id' in payload and (not isinstance(payload['website_job_id'],str) or not re.fullmatch(r'[a-f0-9]{24}',payload['website_job_id'])):
            raise ValueError('Invalid website job ID')
        if 'embedded_source_url' in payload and (not isinstance(payload['embedded_source_url'], str) or len(payload['embedded_source_url']) > 2000):
            raise ValueError('Invalid embedded source URL')
        # The submitted-with Profile version and resume identity (history snapshot).
        for name, limit in [('profile_version', 100), ('resume_name', 300)]:
            if name in payload and (not isinstance(payload[name], str) or len(payload[name]) > limit):
                raise ValueError('Invalid ' + name)
        if 'resume_sha256' in payload and (not isinstance(payload['resume_sha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', payload['resume_sha256'])):
            raise ValueError('Invalid resume_sha256')
        canonical = identity(payload.get('job_url', ''))
        parsed = urlsplit(payload['job_url'])
        if parsed.hostname in {'localhost', '127.0.0.1', '::1'}:
            raise ValueError('Invalid job URL')
        return canonical

    def receive(self, device_id, payload):
        if isinstance(payload, dict) and payload.get('proof') in {'ats_unavailable', 'manual_remove', 'undo_unavailable'}:
            from .job_availability import JobAvailability
            return JobAvailability(self.store).receive(device_id, payload)
        self.validate(payload)
        from .application_records import upsert, replace_assumed
        from .application_state import write_state, receipt_application, matching_applications
        from . import dover_identity
        from .submission_events import observed_timestamp
        observed=observed_timestamp(payload.get('observed_at'))
        if not 1577836800 <= observed <= time.time()+600:
            raise ValueError('Use the actual timezone-aware event timestamp')
        for name in ('profile_id','profile_name','run_id','detail'):
            if name in payload and (not isinstance(payload[name],str) or len(payload[name])>1000):
                raise ValueError('Invalid '+name)
        raw=json.dumps(payload,sort_keys=True,separators=(',',':'))
        checksum=hashlib.sha256(raw.encode()).hexdigest();now=time.time()
        with self.store.connect(True) as c:
            previous=c.execute('SELECT * FROM application_events WHERE event_key=?',(payload['event_id'],)).fetchone()
            if previous:
                if previous['device_id']!=device_id or previous['checksum']!=checksum:
                    raise ValueError('Receipt ID already used for different content')
                # Migrated transport holds must be resolved through the current
                # matching and owner-undo checks; terminal receipts remain immutable.
                if previous['state'] not in {'unmatched','held','needs_confirmation','recorded'}:
                    return json.loads(previous['result'])
            if not c.execute('SELECT 1 FROM extension_devices WHERE device_id=? AND revoked=0 AND expires>?',(device_id,now)).fetchone():
                raise ValueError('Device authorization expired')
            c.execute('UPDATE extension_devices SET last_seen=? WHERE device_id=?',(now,device_id))
            if payload.get('embedded_source_url'):
                from .comeet_binding import observe
                observe(c, payload['job_url'], payload['embedded_source_url'])
            from .ashby_identity import link
            link(c, payload['job_url'])
            from .job_match import posting_key, resolve
            ids,method=resolve(c,payload['job_url'],payload.get('website_job_id'))
            dover=dover_identity.route(payload['job_url'])
            key=posting_key(payload['job_url'], c)
            undo_ids = set(ids) | {row['job_id'] for row in matching_applications(c, key) if row['application_id']}
            undone = next((jid for jid in sorted(undo_ids) if blocked_by_owner_undo(c,jid,payload['observed_at'])), None)
            def acknowledge(result, application_id):
                c.execute("INSERT INTO application_events(event_key,application_id,job_id,kind,payload,created,device_id,checksum,updated,state,result) VALUES(?,?,?,'extension',?,?,?,?,?,?,?) ON CONFLICT(event_key) DO UPDATE SET application_id=excluded.application_id,job_id=excluded.job_id,updated=excluded.updated,state=excluded.state,result=excluded.result",
                    (payload['event_id'],application_id,result['job_id'],raw,now,device_id,checksum,now,result['state'],json.dumps(result)))
                return result

            if undone:
                result={'event_id':payload['event_id'],'state':'ignored_after_undo','job_id':undone,'job_ids':ids,'retryable':False,'matched_by':method}
                application_id=None
            elif dover and (dover_identity.disputed(c, dover[1]) or len({
                    r['application_id'] for r in matching_applications(c, key) if r['application_id']}) > 1):
                # Keep the original event until its employer and application
                # can both be identified without rewriting independent history.
                result={'event_id':payload['event_id'],'state':'held','reason':'dover_identity_conflict',
                        'job_id':None,'job_ids':[],'retryable':False,'matched_by':None}
                application_id=None
            else:
                jid=payload.get('website_job_id') if payload.get('website_job_id') in ids else ids[0] if ids else None
                before=receipt_application(c,jid,key)
                if before is not None:jid=before['job_id']
                # Multiple devices may independently verify the same receipt. Decide
                # under the write transaction, before touching the owner's record.
                if (payload['proof'] == 'ats_confirmation' and before is not None
                        and before['application_id'] and before['record'] and before['confirmed_at'] is not None):
                    # A user-marked default Profile can be corrected by the actual
                    # form binding. A historical page observation has no snapshot.
                    snapshot = receipt_snapshot(payload)
                    if snapshot:
                        replace_assumed(c, before, {'profileSnapshot': snapshot})
                    aid = before['application_id']
                    return acknowledge(dict(event_id=payload['event_id'], state='already_submitted',
                        job_id=jid, job_ids=ids, application_id=aid, retryable=False, matched_by=method), aid)
                value=upsert(c,dict(job_id=jid,jobTitle=payload.get('job_title',''),jobLink=payload['job_url'],companyName=payload.get('company',''),
                    companyLink='',date=payload['observed_at'],status='applied',profileName=payload.get('profile_name',''),
                    **({'profileSnapshot':receipt_snapshot(payload)} if receipt_snapshot(payload) else {})),receipt_proof=payload['proof'])
                application_id=value['id'];jid=value['job_id']
                app=c.execute('SELECT * FROM applications WHERE job_id=?',(jid,)).fetchone()
                if payload['proof']=='submit_validation_error' and app['attempted_at'] is None:
                    raise ValueError('A validation error must follow a recorded submit action')
                wrong_brand=dover and dover_identity.invalid_brand(c, *dover)
                confirmed=payload['proof']=='ats_confirmation' and not wrong_brand
                provisional=wrong_brand or dover and payload['proof']=='submit_attempt'
                # The owner's native Applied record is the board's source of
                # truth. A receipt enriches provenance; it is not a second gate.
                error=(payload.get('detail') or '提交后报错，待核实') if payload['proof']=='submit_validation_error' else (
                    None if payload['proof'] in {'tracker_record','ats_confirmation'} else app['submission_error'])
                receipt_error=error
                has_confirmation=confirmed or app['confirmed_at'] is not None
                # Out-of-order receipts remain evidence, but cannot replace
                # the displayed result of an authoritative ATS confirmation.
                if has_confirmation:error=None
                new_status='submitted_unconfirmed' if not has_confirmation and (error or provisional) else 'submitted'
                evidence=json.loads(app['evidence'] or '[]')
                evidence_type='extension_confirmation' if confirmed else (
                    'dover_identity_unresolved' if wrong_brand and payload['proof']=='ats_confirmation' else payload['proof'])
                evidence.append(dict(type=evidence_type,reference=payload['job_url'],
                    observed_at=payload['observed_at'],reported_by='jobs-extension',event_id=payload['event_id']))
                if app['attempted_at'] is None:
                    c.execute('INSERT OR REPLACE INTO owner_submission_undo VALUES(?,?,?,?,?)',
                        (jid,app['version']+1,now+86400,json.dumps(dict(before or app)),'[]'))
                unchanged=bool(app['status']==new_status and app['submission_error']==error and (
                    app['confirmed_at'] is not None or app['attempted_at'] is not None and payload['proof'] in {'submit_attempt','tracker_record'}))
                write_state(c,jid,dict(status=new_status,updated=now,evidence=json.dumps(evidence),
                    attempted_at=app['attempted_at'] or observed,confirmed_at=app['confirmed_at'] or (observed if confirmed else None),
                    submission_error=error,detail='网站已确认' if has_confirmation else error or (
                        'Dover 申请的雇主归属待核对' if wrong_brand else '插件已记录投递')),
                    version_step=0 if unchanged else 1,reason='extension')
                if not unchanged:
                    # Attempt, validation and confirmation are evidence for the
                    # same submission. Keep its original owner-undo snapshot,
                    # advancing the guard only if no other operation intervened.
                    c.execute('UPDATE owner_submission_undo SET version=? WHERE job_id=? AND version=?',
                        (app['version']+1,jid,app['version']))
                for alias in ids:
                    if alias==jid:continue
                    link = c.execute('SELECT entry_id FROM application_links WHERE job_id=?',(alias,)).fetchone()
                    if link['entry_id'] is None:
                        c.execute('''UPDATE application_links SET submission_source=(
                            SELECT entry_id FROM application_links WHERE job_id=?) WHERE job_id=?''',(jid,alias))
                        continue
                    alias_app=c.execute('SELECT * FROM applications WHERE job_id=?',(alias,)).fetchone()
                    if alias_app['application_id'] and alias_app['application_id'] != application_id:
                        continue
                    alias_confirmed=confirmed or alias_app['confirmed_at'] is not None
                    alias_error=None if alias_confirmed else receipt_error
                    write_state(c,alias,dict(status='submitted_unconfirmed' if not alias_confirmed and
                        (alias_error or provisional) else 'submitted',
                        attempted_at=alias_app['attempted_at'] or observed,
                        confirmed_at=alias_app['confirmed_at'] or (observed if confirmed else None),evidence=json.dumps(evidence),
                        submission_error=alias_error,
                        detail='网站已确认' if alias_confirmed else alias_error or '插件已记录投递'),
                        version_step=1,reason='extension_alias')
                result={'event_id':payload['event_id'],'state':'already_submitted' if unchanged and app['confirmed_at'] is not None else new_status,'job_id':jid,'job_ids':ids,
                        'application_id':application_id,'retryable':False,'matched_by':method}
            return acknowledge(result, application_id)

    def resolve(self, payload, *, reading=False):
        """Which listed job (and employment kind) a page belongs to.

        The extension binds the matching Profile for pages opened outside the
        website (agent tools, bookmarks, a reloaded extension).

        Most pages show nothing new about their posting, so the answer is only
        read. With reading, a page that does have something to record returns
        None instead: it needs a writer's turn, which the caller then takes."""
        import sqlite3
        def learning():
            return self.store.connect(read_only=True) if reading else self.store.connect(True)
        looking = (lambda: self.store.connect(read_only=True)) if reading else self.store.connect
        try:
            return self._resolve(payload, learning, looking, reading)
        except sqlite3.OperationalError as error:
            if reading and 'readonly' in str(error):
                return None
            raise

    def _resolve(self, payload, learning, looking, reading):
        if not isinstance(payload, dict) or set(payload) - {'url', 'website_job_id', 'embedded_source_url'}:
            raise ValueError('Invalid resolve request')
        url, hint = payload.get('url'), payload.get('website_job_id')
        if not isinstance(url, str) or len(url) > 2000 or (hint is not None and not isinstance(hint, str)):
            raise ValueError('Invalid resolve request')
        identity(url)
        from .job_match import resolve, posting_key, identity_job_keys
        from .application_records import submission_state
        from .application_state import matching_applications
        from . import dover_identity
        def application_state(rows):
            held = sorted(rows, key=lambda row: (row['confirmed_at'] is not None,
                bool(row['submission_error']), row['attempted_at'] is not None or row['status'] in {'submitted', 'submitted_unconfirmed'},
                bool(row['application_id'] and row['record']), row['updated']), reverse=True)
            return ({'id': held[0]['application_id'], 'version': held[0]['record_version'],
                     **submission_state(held[0])} if held else None)
        if payload.get('embedded_source_url'):
            if not isinstance(payload['embedded_source_url'], str) or len(payload['embedded_source_url']) > 2000:
                raise ValueError('Invalid embedded source URL')
            from .comeet_binding import observe
            with learning() as c:
                observe(c, url, payload['embedded_source_url'])
        from .comeet_identity import source_parts, remember_source_variant
        from .job_match import job_key
        raw = job_key(url)
        if source_parts(raw):
            with learning() as c:
                remember_source_variant(c, url)
        from .ashby_identity import link, plan, posting_id
        linking = ()
        if posting_id(raw):
            with looking() as c:
                linking = (plan(c, raw) or (None, ()))[1]
        if linking:
            if reading:
                return None
            with self.store.connect(True) as c:
                link(c, url)
        with looking() as c:
            # Read aliases, listing and submission history from one snapshot.
            # An alias learned concurrently must not split a guard lookup.
            if not c.in_transaction:
                c.execute('BEGIN')
            ids, method = resolve(c, url, hint)
            dover = dover_identity.route(url)
            possible_attempt = bool(dover and dover_identity.attempted(c).get(dover[1], set()) - set(ids))
            guard = None
            if not ids:
                from .greenhouse_identity import guarded_posting
                from .job_match import posting_ids
                external = matching_applications(c, posting_key(url, c))
                # Never write through this fallback or export it as an alias.
                # The site refused the redirect, but the ATS still identifies
                # the board directory, requisition and complete role title.
                if not external and (guard := guarded_posting(c, url)):
                    prior = application_state(matching_applications(c, guard))
                    owners = posting_ids(c, guard)
                    if prior and prior['submitted'] and len(owners) == 1:
                        owner, = owners
                        if not hint or hint == owner or c.execute(
                                'SELECT 1 FROM job_aliases WHERE alias_id=? AND canonical_id=?', (hint, owner)).fetchone():
                            ids, method = [owner], 'hint'
                if not ids:
                    return {'state': 'unmatched', 'application': application_state(external) or (
                        dover_identity.submission_hold() if possible_attempt else None)}
            identity_keys = None if guard else identity_job_keys(c, ids, url)
            marks = ','.join('?' for _ in ids)
            rows = [json.loads(r[0]) for r in c.execute(f'SELECT payload FROM observations WHERE job_id IN ({marks})', ids)]
            # Read-only queue eligibility uses the board's discovery boundary
            # and all matching aliases. It creates no second application ledger
            # or lease, and never interprets an uncertain attempt as retryable.
            from .scope import discovery_scope
            scope, scope_values = discovery_scope()
            visible = c.execute(f'''SELECT 1 FROM search_index s JOIN observations o USING(stream,source_id)
                WHERE {scope} AND s.job_id IN ({marks}) AND s.active=1 AND s.visible=1 AND o.present=1
                AND NOT EXISTS (SELECT 1 FROM job_screening q WHERE q.job_id=s.job_id AND q.kind=s.kind AND q.state='trash') LIMIT 1''',
                [*scope_values, *ids]).fetchone()
            applications = list({r['job_id']:r for r in [
                *c.execute(f'SELECT * FROM applications WHERE job_id IN ({marks})', ids).fetchall(),
                *matching_applications(c, guard or posting_key(url, c))]}.values())
            removed = c.execute(f"SELECT 1 FROM job_screening WHERE job_id IN ({marks}) AND state='trash' LIMIT 1", ids).fetchone() is not None
            removal = {'allowed': bool(ids) and not guard, 'removed': removed}
            pending_screening = c.execute(f"SELECT 1 FROM job_screening WHERE job_id IN ({marks}) AND state='pending' LIMIT 1", ids).fetchone()
            missing_application = set(ids) - {r['job_id'] for r in applications}
            pending_identity = possible_attempt or dover and (
                dover_identity.disputed(c, dover[1]) or dover_identity.invalid_brand(c, *dover))
            reason = ('not_in_current_list' if not visible else 'application_history' if missing_application or any(
                r['status'] != 'not_started' or r['attempted_at'] is not None or r['confirmed_at'] is not None
                or r['record'] or r['submission_error'] or r['job_id'] not in ids and r['version'] > 0
                for r in applications) else 'dover_identity_pending' if pending_identity
                else 'screening_required' if pending_screening else '')
            queue = {'version': 1, 'allowed': not reason, 'reason': reason, 'checked_at': int(time.time() * 1000)}
            application = application_state(applications)
            if possible_attempt and not (application and application['submitted']):
                application = dover_identity.submission_hold()
            selected_id = hint if hint in ids else ids[0]
            title_override = c.execute('SELECT title FROM job_title_overrides WHERE job_id=?',(selected_id,)).fetchone()
        kinds = sorted({{'internship': 'intern'}.get(r.get('kind'), r.get('kind')) for r in rows} & {'intern', 'newgrad'})
        first = rows[0] if rows else {}
        # A pool filename is discovery metadata. An explicit internship title
        # identifies employment type even when a source put it in Newgrad.
        titles = [str(row.get('title', '')) for row in rows]
        if titles and all(re.search(r'\b(?:intern(?:ship)?|co[ -]?op)\b', title, re.I) for title in titles):
            kinds = ['intern']
        return {'state': 'matched', 'job_id': selected_id, 'job_ids': ids, 'kinds': kinds,
                **({'identity_job_keys': identity_keys} if identity_keys is not None else {}),
                'matched_by': method, 'company': str(first.get('company', ''))[:250], 'title': title_override['title'] if title_override else str(first.get('title', ''))[:500],
                'queue': queue, 'application': application, 'removal': removal}

    def status(self):
        with self.store.connect() as c:
            return {
                'connected_devices': c.execute('SELECT count(*) FROM extension_devices WHERE revoked=0 AND expires>?', (time.time(),)).fetchone()[0],
                'last_received': c.execute("SELECT max(created) FROM application_events WHERE kind='extension'").fetchone()[0],
                'pending': 0,
            }
