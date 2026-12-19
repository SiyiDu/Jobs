"""Apply one source snapshot and reconcile identities in one write transaction."""
import hashlib
import json
import time

from .database import encoded
from .identity import source_identity, stable_id
from .scope import STREAM_IDS


def ingest(connect, stream, observations, run_id, *, scoped_only=False, redirects=()):
    if scoped_only and stream not in STREAM_IDS:
        raise ValueError("Source is outside the approved repositories")
    observations = tuple(observations)
    if not observations:
        raise ValueError("Empty source snapshot; old data retained for inspection")
    from .job_match import job_key, job_index
    urls = {row.get('apply_url') for row in observations}
    raw_keys = {url: job_key(url) for url in urls}
    source_ids = json.dumps([str(row['source_id']) for row in observations])
    now = time.time()
    accepted = 0
    affected = set()
    accepted_sources = set()
    with connect(True) as c:
        from .cross_platform_identity import apply_redirects, apply_reviewed
        from .comeet_identity import remember_source_key, remember_source_variant
        from .job_duplicates import preferred_job
        from .screening_policy import POLICY
        from .verified_postings import canonical_map, canonical_key
        apply_reviewed(c, observations)
        apply_redirects(c, redirects)
        from .ashby_identity import link_rows
        link_rows(c, raw_keys.values())
        for raw in set(raw_keys.values()):
            if raw and '","exact",' in raw and 'uid=' in raw:
                remember_source_key(c, raw)
        mapping = canonical_map(c)
        for raw in set(raw_keys.values()) - mapping.keys():
            if raw and (target := canonical_key(raw, c, mapping=mapping)) != raw:
                mapping[raw] = target
        keys = {mapping.get(k, k) for k in raw_keys.values()}
        matches = job_index(c, mapping=mapping, keys=keys)
        # Resolve aliases before taking this snapshot. A duplicate ID later
        # in the feed must see the earlier row's corrected payload.
        checkpoint = c.execute('SELECT policy,completed FROM source_screening WHERE stream=?', (stream,)).fetchone()
        screened = checkpoint['completed'] if checkpoint and checkpoint['policy'] == POLICY else None
        prior = {row['source_id']: row for row in c.execute("""
            SELECT o.source_id, o.payload, o.job_id, s.job_id AS indexed, j.identity, o.present, j.job_key
              FROM observations o
              LEFT JOIN search_index s USING(stream,source_id)
              LEFT JOIN jobs j ON j.id=o.job_id
             WHERE o.stream=? AND o.source_id IN (SELECT value FROM json_each(?))
        """, (stream, source_ids))}
        unchanged = set()
        for observation in observations:
            observation = dict(observation)
            source_id = observation['source_id']
            previous = prior.get(str(source_id))
            old = json.loads(previous['payload']) if previous else {}
            if observation.get("time_precision") == "approximate_day" and old.get("posted_at") and observation.get("posted_at"):
                observation["posted_at"] = min(old["posted_at"], observation["posted_at"])
            if scoped_only and observation.get("posted_at") is not None and observation["posted_at"] > now:
                continue
            accepted += 1
            accepted_sources.add(source_id)
            url = observation.get('apply_url')
            if old.get('apply_url') and old['apply_url'] != url:
                remember_source_variant(c, old['apply_url'])
            raw = raw_keys[url]
            match_key = mapping.get(raw, raw)
            candidates = matches.get(match_key)
            if candidates:
                # Keep this source stable until reconciliation checks the
                # whole identity group's history/reset/undo constraints.
                if len(candidates) == 1:
                    jid = next(iter(candidates))
                else:
                    jid = previous['job_id'] if previous and previous['job_id'] in candidates else preferred_job(c, candidates)
                key = (previous['identity'] if previous and previous['job_id'] == jid and previous['identity']
                       else c.execute('SELECT identity FROM jobs WHERE id=?', (jid,)).fetchone()[0])
            else:
                key = raw or source_identity(observation)
                jid = stable_id(key)
                alias = c.execute('SELECT canonical_id FROM job_aliases WHERE alias_id=?', (jid,)).fetchone()
                if alias:
                    jid = alias[0]
                    key = c.execute('SELECT identity FROM jobs WHERE id=?', (jid,)).fetchone()[0]
            if match_key:
                matches.setdefault(match_key, set()).add(jid)
            if not previous or not previous['present'] or previous['job_key'] != match_key:
                affected.add(jid)
            if previous and previous['job_id'] != jid:
                affected.add(previous['job_id'])
            c.execute("""INSERT INTO jobs(id,identity,first_seen,last_seen,job_key) VALUES(?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,job_key=excluded.job_key""", (jid, key, now, now, match_key))
            c.execute("""INSERT INTO application_links(job_id,job_key,updated) VALUES(?,?,?)
                ON CONFLICT(job_id) DO UPDATE SET job_key=excluded.job_key
                WHERE application_links.entry_id IS NULL AND application_links.job_key IS NOT excluded.job_key""", (jid, match_key, now))
            payload = encoded(observation)
            # A verified alias can change the job even when the feed is identical.
            if previous and previous['job_id'] == jid == previous['indexed'] and previous['payload'] == payload:
                unchanged.add(str(source_id))
                continue
            affected.add(jid)
            unchanged.discard(str(source_id))
            prior[str(source_id)] = dict(payload=payload, job_id=jid, indexed=jid, identity=key, present=1, job_key=match_key)
            c.execute("INSERT INTO observations VALUES(?,?,?,?,?,?,1) ON CONFLICT(stream,source_id) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload,last_seen=excluded.last_seen,present=1",
                      (stream, source_id, jid, payload, now, now))
            c.execute("INSERT OR IGNORE INTO snapshots VALUES(?,?,?,?,?)", (stream, source_id, hashlib.sha256(payload.encode()).hexdigest(), now, payload))
            c.execute("""INSERT INTO search_index VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(stream,source_id)
                DO UPDATE SET job_id=excluded.job_id,source=excluded.source,kind=excluded.kind,category=excluded.category,
                title_company=excluded.title_company,locations=excluded.locations,h1b=excluded.h1b,
                active=excluded.active,visible=excluded.visible,posted_at=excluded.posted_at""",
                (stream, source_id, jid, observation["source"], observation["kind"], observation.get("category", ""),
                 (observation["title"] + " " + observation["company"] + " " + observation.get("description", "")).casefold(),
                 " ".join(observation.get("locations", [])).casefold(), observation.get("h1b"),
                 observation.get("active", True), observation.get("visible", True), observation.get("posted_at")))
        if unchanged:
            c.execute("""UPDATE observations SET last_seen=?,present=1 WHERE stream=?
                      AND source_id IN (SELECT value FROM json_each(?))""",
                      (now, stream, json.dumps(sorted(unchanged))))
        affected.update(row[0] for row in c.execute('''UPDATE observations SET present=0 WHERE stream=? AND present=1
            AND source_id NOT IN (SELECT value FROM json_each(?)) RETURNING job_id''',
            (stream, json.dumps(sorted(accepted_sources)))))
        # Reappearing sources, changed aliases and explicit user updates matter
        # even when the upstream JSON did not change. Read siblings by job id.
        if scoped_only:
            from .screening import screen_titles
            if screened is None:
                affected.update(row[0] for row in c.execute(
                    'SELECT job_id FROM observations WHERE stream=? AND present=1', (stream,)))
            else:
                affected.update(row[0] for row in c.execute('''
                    SELECT o.job_id FROM observations o JOIN applications a ON a.job_id=o.job_id
                    LEFT JOIN job_screening q ON q.job_id=o.job_id
                    WHERE o.stream=? AND o.present=1 AND (a.updated>? OR q.reviewed_at>?)''',
                    (stream, screened, screened)))
            if affected:
                screen_titles(c, affected, now)
            c.execute('INSERT OR REPLACE INTO source_screening VALUES (?,?,?)', (stream, POLICY, now))
        else:
            c.execute('DELETE FROM source_screening WHERE stream=?', (stream,))
        # A pending imported record or unresolved duplicate may now have a
        # unique owner without a feed edit. Recheck these groups explicitly.
        for ids in matches.values():
            if len(ids) > 1:
                affected.update(ids)
        for row in c.execute("""SELECT job_key FROM applications
                WHERE job_id GLOB 'external:*' OR job_id GLOB 'historical:*' """):
            affected.update(matches.get(canonical_key(row[0], c, mapping=mapping), ()))
        if affected:
            from .application_records import reconcile
            reconcile(c, affected, index=matches, mapping=mapping)
        c.execute("INSERT INTO source_health VALUES(?,?,?,?,?,?) ON CONFLICT(stream) DO UPDATE SET last_attempt=excluded.last_attempt,last_success=excluded.last_success,count=excluded.count,error=NULL,run_id=excluded.run_id", (stream, now, now, accepted, None, run_id))
    return accepted
