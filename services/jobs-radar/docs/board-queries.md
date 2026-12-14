# Job browsing and application progress

The jobs view shows posting and submission status. Recruiting replies, interviews and assessments belong to the applications view. A click on a link alone cannot establish a submission. See [application records](../jobs_radar/application_records.py) for evidence and versioned corrections.

## Query path

[The board index](../jobs_radar/board_index.py) stores rebuildable browsing fields, fingerprints and sort dates. Source and title writes queue affected job IDs through SQLite triggers. The store refreshes affected rows in the writer's transaction and checks queued external writes and future publication dates on subsequent connections. A changed rule signature can rebuild the index. Original observations and application history stay separate.

[The query module](../jobs_radar/board_query.py) filters and counts in SQL. Rows and totals share a read transaction. The list decodes the requested page and joins current screening, company and application state. [Worker pools](../jobs_radar/async_work.py) separate reads from work waiting for the database writer and external services.

| Question | Where to look |
| --- | --- |
| Why is a job missing from the pending queue? | Check kind, active sources, screening, location, user filters, attempts, confirmations and unresolved posting identity. |
| Why do the website and a tool return different orders? | Check the [ranking policy](../SCREENING.md#ranking) and compare the same kind, tier, filters and time field. A source search, board list and publication-ordered schedule have different purposes. |
| Why does a count differ from personal history? | A board row represents a posting. An application may exist outside the catalogue. Check alias resolution and the application ledger before counting. |

## Deleted view

The deleted view includes retained `job_screening` rows in `trash` even when the source has closed. It orders by deletion time. The website can restore a deleted posting without a deadline. Restoration sets `manual_keep` and retains the overridden reason in the audit trail. The extension's undo window is separate.

## Browser loading

The toolbar uses counts returned with the list. Header totals use `/api/application-counts` with browser-local date boundaries. The client can omit histories and pending recruiting mail with `/api/manage/state?applications=0`. Late responses must respect the active view and newer edits.

## Verification

[Query tests](../tests/test_board_queries.py) cover unchanged ingestion, repeated reads, cross-connection writes, rollback, future sources and expiry. For interface behavior use the [website checks](../web/README.md).
