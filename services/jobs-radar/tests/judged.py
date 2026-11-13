"""Store title family judgments directly, as the scheduled run would."""
from jobs_radar import title_families


def judge_families(store, families=None, default='software', confidence=0.99):
    """Judge the titles in `families` as given, and every other board source
    title not judged yet as `default`."""
    families = families or {}
    row = lambda title, family: (title_families.JUDGMENT, title_families.POLICY, title, family, confidence)
    with store.connect(True) as c:
        c.executemany('INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,0)', [row(t, f) for t, f in families.items()])
        titles = [r[0] for r in c.execute("SELECT DISTINCT title FROM board_source_titles WHERE title!=''")]
        c.executemany('INSERT OR IGNORE INTO decisions VALUES(?,?,?,?,?,0)', [row(t, default) for t in titles])
