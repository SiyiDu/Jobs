"""Creation and ordered migrations. Call before enabling board refresh on writes."""
import json
import time


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def initialize(store):
    """Core startup order; versioned domain migrations retain their validators.

    Feature-specific tables stay with their modules. Populated legacy
    application data still requires the explicit archived migration release.
    """
    with store.connect() as c:
        new_database = not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone()
        c.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,identity TEXT UNIQUE,first_seen REAL,last_seen REAL);
        CREATE TABLE IF NOT EXISTS job_aliases(alias_id TEXT PRIMARY KEY,canonical_id TEXT NOT NULL,created REAL);
        CREATE TABLE IF NOT EXISTS observations(stream TEXT,source_id TEXT,job_id TEXT,payload TEXT,
            first_seen REAL,last_seen REAL,present INTEGER DEFAULT 1,PRIMARY KEY(stream,source_id));
        CREATE INDEX IF NOT EXISTS observations_job ON observations(job_id);
        CREATE INDEX IF NOT EXISTS observations_posting_url
            ON observations(json_extract(payload,'$.apply_url'),first_seen)
            WHERE json_extract(payload,'$.apply_url') IS NOT NULL;
        CREATE TABLE IF NOT EXISTS search_index(stream TEXT,source_id TEXT,job_id TEXT,source TEXT,kind TEXT,
            category TEXT,title_company TEXT,locations TEXT,h1b TEXT,active INTEGER,visible INTEGER,posted_at REAL,
            PRIMARY KEY(stream,source_id));
        CREATE INDEX IF NOT EXISTS search_posted ON search_index(active,visible,posted_at);
        CREATE INDEX IF NOT EXISTS search_job ON search_index(job_id);
        CREATE INDEX IF NOT EXISTS search_active_jobs ON search_index(active,visible,job_id);
        CREATE TABLE IF NOT EXISTS snapshots(stream TEXT,source_id TEXT,hash TEXT,observed_at REAL,payload TEXT,
            PRIMARY KEY(stream,source_id,hash));
        CREATE TABLE IF NOT EXISTS source_health(stream TEXT PRIMARY KEY,last_attempt REAL,last_success REAL,
            count INTEGER,error TEXT,run_id TEXT);
        CREATE TABLE IF NOT EXISTS applications(job_id TEXT PRIMARY KEY,status TEXT,version INTEGER DEFAULT 0,
            updated REAL,detail TEXT DEFAULT '',evidence TEXT DEFAULT '[]',owner_run_id TEXT);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,job_id TEXT,event TEXT,actor TEXT,created REAL,payload TEXT);
        CREATE INDEX IF NOT EXISTS audit_screening_job ON audit(job_id,id DESC) WHERE event='screening';
        CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY,hash TEXT,result TEXT);
        CREATE TABLE IF NOT EXISTS recruiting_sync(mailbox TEXT PRIMARY KEY,last_success REAL,summary TEXT);
        CREATE TABLE IF NOT EXISTS owner_submission_undo(job_id TEXT PRIMARY KEY,version INTEGER,expires REAL,application TEXT,reviews TEXT);
        CREATE TABLE IF NOT EXISTS locks(name TEXT PRIMARY KEY,owner TEXT,expires REAL);
        CREATE TABLE IF NOT EXISTS job_role_family(job_id TEXT,kind TEXT,family TEXT,fingerprint TEXT,
            evidence TEXT,updated REAL,PRIMARY KEY(job_id,kind));
        CREATE TABLE IF NOT EXISTS job_screening(job_id TEXT,kind TEXT,state TEXT,reason TEXT,detail TEXT,
            evidence TEXT,fingerprint TEXT,reviewed_at REAL,expires_at REAL,version INTEGER DEFAULT 1,
            manual_keep INTEGER DEFAULT 0,PRIMARY KEY(job_id,kind));
        CREATE TABLE IF NOT EXISTS company_preferences(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,
            keep INTEGER NOT NULL CHECK(keep IN (0,1)),actor TEXT NOT NULL,policy TEXT NOT NULL,
            reviewed_at REAL NOT NULL,version INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS job_company_screening(job_id TEXT,kind TEXT,keep INTEGER NOT NULL CHECK(keep IN (0,1)),
            fingerprint TEXT NOT NULL,policy TEXT NOT NULL,reviewed_at REAL NOT NULL,PRIMARY KEY(job_id,kind));
        CREATE TABLE IF NOT EXISTS job_details(job_id TEXT PRIMARY KEY,url TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('ok','unsupported','missing','error')),
            fetched_at REAL NOT NULL,attempts INTEGER NOT NULL DEFAULT 1,
            facts TEXT,facts_policy TEXT,facts_at REAL,text TEXT NOT NULL DEFAULT '',reader TEXT);
        CREATE TABLE IF NOT EXISTS decisions(judgment TEXT NOT NULL,policy TEXT NOT NULL,input TEXT NOT NULL,
            choice TEXT,confidence REAL,decided_at REAL NOT NULL,PRIMARY KEY(judgment,policy,input));
        CREATE TABLE IF NOT EXISTS company_directions(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,
            choice TEXT,probabilities TEXT,basis TEXT NOT NULL CHECK(basis IN ('name','description','owner')),
            actor TEXT NOT NULL,policy TEXT NOT NULL,decided_at REAL NOT NULL,version INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS h1b_years(fiscal_year INTEGER PRIMARY KEY,employers INTEGER NOT NULL,
            fetched_at REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS h1b_employers(fiscal_year INTEGER NOT NULL,key TEXT NOT NULL,name TEXT NOT NULL,
            new_hires INTEGER NOT NULL,approvals INTEGER NOT NULL,PRIMARY KEY(fiscal_year,key));
        CREATE INDEX IF NOT EXISTS h1b_employer_key ON h1b_employers(key);
        CREATE TABLE IF NOT EXISTS company_h1b(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,employer_key TEXT,
            employer_name TEXT,basis TEXT NOT NULL CHECK(basis IN ('name','judged','none','unknown')),confidence REAL,
            named TEXT NOT NULL,years TEXT NOT NULL,policy TEXT NOT NULL,decided_at REAL NOT NULL);
        """)
        c.execute('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY,created REAL,report TEXT NOT NULL)')
        from .migrations import apply_additions
        apply_additions(c)
        # The posting reader and its version that last read a posting.
        if 'reader' not in {r[1] for r in c.execute('PRAGMA table_info(job_details)')}:
            c.execute('ALTER TABLE job_details ADD COLUMN reader TEXT')
        if not c.execute('SELECT 1 FROM schema_migrations WHERE name=?', ('search-index-backfill-v1',)).fetchone():
            fill_search_index(c)
            c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', ('search-index-backfill-v1',time.time(),'{"initialized":true}'))
    from .workday_identity import initialize as initialize_workday
    with store.connect() as c:
        initialize_workday(c)
        from .smartrecruiters_identity import initialize as initialize_posting_aliases
        initialize_posting_aliases(c)
        from .public_posting_identity import initialize as initialize_public_postings
        initialize_public_postings(c)
    from .application_schema import initialize as initialize_applications
    initialize_applications(store)
    from .posting_migrations import migrate_source_variants
    from .cross_platform_identity import initialize as initialize_cross_platform
    from .job_duplicates import migrate_verified_sources
    from .posting_migrations import migrate_oracle
    from .workday_identity import migrate_requisition_case, migrate_shared_keys
    with store.connect(True) as c:
        migrate_shared_keys(c)
        migrate_requisition_case(c)
        migrate_source_variants(c)
        migrate_verified_sources(c)
        migrate_oracle(c)
        initialize_cross_platform(c)
        from .ashby_identity import initialize as initialize_ashby
        initialize_ashby(c)
        from .job_duplicates import link_legacy_avature_keys
        link_legacy_avature_keys(c)
    if new_database:
        from .release_compatibility import SUBMISSIONS, DIAGNOSTICS
        with store.connect(True) as c:
            c.execute('INSERT OR IGNORE INTO schema_migrations VALUES(?,?,?)', (SUBMISSIONS, time.time(), '{"initialized":true}'))
            c.execute('CREATE TABLE IF NOT EXISTS diagnostic_migrations(name TEXT PRIMARY KEY,report TEXT NOT NULL)')
            c.execute('INSERT OR IGNORE INTO diagnostic_migrations VALUES(?,?)', (DIAGNOSTICS, '{"initialized":true}'))
    from .job_titles import initialize as initialize_titles
    with store.connect() as c:
        initialize_titles(c)
    from .board_index import initialize as initialize_board
    with store.connect(True) as c:
        initialize_board(c)
        # The native board seeks by publication date and job ID. This access
        # path does not change the versioned board payloads.
        c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_posted
            ON board_jobs(kind,active,json_extract(payload,'$.posted_at') DESC,job_id)""")
        c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_membership
            ON board_jobs(kind,active,job_id,foreign_only)""")
        c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_company
            ON board_jobs(kind,company_key,job_id,active)""")


def fill_search_index(c):
    c.execute("""INSERT OR IGNORE INTO search_index SELECT stream,source_id,job_id,
            json_extract(payload,'$.source'),json_extract(payload,'$.kind'),json_extract(payload,'$.category'),
            lower(json_extract(payload,'$.title') || ' ' || json_extract(payload,'$.company') || ' ' || coalesce(json_extract(payload,'$.description'),'')),
            lower(json_extract(payload,'$.locations')),json_extract(payload,'$.h1b'),
            coalesce(json_extract(payload,'$.active'),1),coalesce(json_extract(payload,'$.visible'),1),
            json_extract(payload,'$.posted_at') FROM observations
            WHERE present=1 OR stream NOT IN ('simplify:newgrad','simplify:internship')""")


def require_current(path, *, planning=False):
    """A normal deployment only reads schema metadata. Never create a missing DB."""
    import sqlite3
    from contextlib import closing
    from .application_storage import VERSION as ledger
    from .board_index import VERSION as board
    from .release_compatibility import APPLICATIONS, SUBMISSIONS, DIAGNOSTICS

    from .migrations import pending
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri() + '?mode=ro', uri=True)) as c:
        for table, column, versions in (
            ('schema_migrations', 'name', (APPLICATIONS, SUBMISSIONS, ledger, 'profile-tags-v1')),
            ('diagnostic_migrations', 'name', (DIAGNOSTICS,)),
        ):
            for version in versions:
                if not c.execute(f'SELECT 1 FROM {table} WHERE {column}=?', (version,)).fetchone():
                    raise ValueError(f'Full migration required for {version}')

        additions = pending(c)
        rebuild = c.execute('SELECT version FROM board_index_version').fetchall() != [(board,)]
        if planning:
            return 'board' if rebuild else 'additive' if additions else 'current'
        if additions or rebuild:
            raise ValueError('Full migration required for screening or board')
