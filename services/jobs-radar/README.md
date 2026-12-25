# Jobs service

Jobs collects postings, manages Profiles and records applications. The authenticated MCP endpoint is `https://jobs.siyidu.com/mcp`. Check the running tool list for available actions. Local code and a connected client's tool list may reflect different versions.

## Where to change behavior

- [Store](jobs_radar/store.py) owns connections and transactions. [Database](jobs_radar/database.py) sets up the schema and migrations. [Ingest](jobs_radar/job_ingest.py) and [search](jobs_radar/job_search.py) use the caller’s connection. [URL keys](jobs_radar/posting_keys.py) are computed without database or network access. [Job matching](jobs_radar/job_match.py) resolves them against known postings. [Duplicate handling](jobs_radar/job_duplicates.py) and [application records](jobs_radar/application_records.py) maintain posting links.
- [MCP](jobs_radar/server.py) assembles the job, Profile, application and browser tools. [HTTP](jobs_radar/web.py) mounts the [answer](jobs_radar/answer_routes.py), [application](jobs_radar/application_routes.py) and [extension](jobs_radar/extension_routes.py) routes. Keep access checks at the boundary and reuse business rules below it.
- The website separates [board queries](web/src/useBoardListing.ts) from [mutations](web/src/useBoardActions.ts). [Profile](web/src/manage/Profile.tsx) owns the draft and save revision. [Profile facts](web/src/manage/ProfileFacts.tsx) edits that draft. [Applied records](web/src/manage/AppliedView.tsx) filters the list and opens record dialogs.

## Data and interfaces

[Collector configuration](config/collector.json) selects repositories and the current cohort. The two job kinds are `newgrad` and `internship`. [Simplify](jobs_radar/simplify_scope.py) and [vanshb03](jobs_radar/vansh_scope.py) use structured feeds. The latter has no source categories. SpeedyApply dates are approximate. Invalid snapshots retain earlier observations. Search has no default date or location restriction. Location is a substring filter. See [screening and ranking](SCREENING.md) and [board queries](#board-queries).

### Posting identity

[Shared matching rules](jobs_radar/job_match_rules.json) feed the service and extension. Keep privacy-safe URLs distinct from identity keys. Titles and source IDs select candidates for verification. Ambiguous postings stay separate. Cross-platform checks require a verified destination for a specific job.

The collector indexes official links and public application routes once per batch. A shared number only queues a check. A scoped Greenhouse posting must identify the employer site and role, and any further detail redirect must stay on the same HTTPS board and repeat the exact posting number. Tenant-specific identifiers retain their provider and company scope. Jobvite career sites must independently publish the same company, subsidiary, job and requisition IDs.

A Phenom careers page can link to an existing Workday posting only when its employer domain, canonical detail path, single structured posting and explicit Workday application link agree. The exact application key must already carry the same tenant and official requisition in the CXS registry at commit. A regional landing page is never a posting. The reader can retry the original job path on the same host in the site's selected region.

If a verified employer board refuses a redirect check with HTTP 403, Greenhouse can still identify the board directory, posting number and full title. An exact detail path matching all three can warn about a previous submission for a unique owner. This read-only hint never registers a URL alias, authorizes removal or attributes a receipt. The check remains unavailable for merging and counts separately in the guarded total.

Workday checks require a matching host, tenant and official CXS `jobReqId` for each URL, including the tenant in shared `myworkdaysite.com` paths. A suffix can raise lookup priority but cannot prove a match. Unverified routes with another Workday or employer-board candidate get priority over unrelated URLs. New links come before retries within each group. A newly verified requisition can trigger its employer page check in the same collection, within the original public request limit. Checks start at the job reader’s six-second pace across tenants. After a rate limit they honor the requested delay and keep the slower pace for the batch, up to a minute between successful requests. The scheduled collector starts up to 200 due reads within two minutes while other providers run independently. Successes are cached for seven days and failures for six hours. Throttled and unvisited entries remain eligible for the next run.

Verified duplicates use one board entry with all source links. Reconciliation journals the previous source and index mappings and affected display state atomically in the existing audit table. Original job IDs, applications and events are retained. Separate complete submission histories stay independent. Conflicting application states, owner resets, active undo and conflicting progress stay held. The extension receives the same verified identity group for duplicate-submission and removal checks. Public posting metadata never proves an application was submitted.

Under the existing release and admin lock, run `jobs-radar refresh-posting-identities --limit 200` for all providers or `jobs-radar refresh-workday-identities --limit 200` for CXS only. An explicit list of existing public links (`--url` repeated, with optional `--force`) uses the same proof checks and pacing. A targeted refresh can wait for the whole selection. The summary separates verified, unavailable, conflicting, merged and held entries. Workday reports throttled requests in `limited` and includes their outstanding URLs in `remaining`.

### Application and Profile records

[Ledger storage](jobs_radar/application_storage.py) separates personal records from posting links. The applications view presents their joined state. See [posting, application and page identity](#application-boundaries). Retain separate evidence for attempts and official confirmations. Both leave the unsubmitted queue. Use versioned operations for corrections. See [application matching](jobs_radar/application_records.py) and [board queries](#board-queries).

[Profile schema](jobs_radar/profile.schema.json) drives validation and generated types. `get_profiles` excludes credentials and attachment bytes. [Answer decisions](ANSWER-DECISIONS.md) describe the shared [answer policy](jobs_radar/answer-policy.json). The service supplies the [application policy](config/operation-policy.md) at MCP initialization.

[The answer queue](jobs_radar/answer_jobs.py) limits concurrent batches with `JOBS_ANSWER_CONCURRENCY`. See that module for the default, queue bounds, timeouts and replay behavior. Provider limits apply independently. A batch limit does not cap the number of tabs.

## MCP reference

Check the tools and parameter schemas advertised by the current session. Follow `next_cursor` until null with the same filters. A limit applies to one page.

| Task | Tool and interpretation |
| --- | --- |
| Search sources | `search_jobs` filters active postings by default. Omit `posted_within_hours` to include unknown dates. Read exact postings with `get_jobs(job_ids)`. |
| Reproduce the website queue | `list_board_jobs(kind)` uses [board ranking](SCREENING.md#ranking). The default `unsubmitted` excludes confirmed and uncertain submissions. Omit `tiers` for all three. `added_since` uses Unix discovery time. `weekly` covers the entire kind on the first page. |
| Find personal applications | `list_application_states(query, stage)` includes off-board records. Pass `application_id` for full history. Use `record_version` for metadata corrections through `change_application_record`, and `progress.version` for `update_application_progress`. |
| Save an explicit correction | Read `get_profiles()` then `get_profiles(profile_id)`. Use `last_sync` for `update_profile_facts` and `saved_answers.revision` for `record_profile_answers`. Preserve country and scope. Reread on conflict. |

### Browser recovery

- Read `get_browser_pages` for the current device, session and exact tab, frame and document. Extension IDs differ from browser tool IDs. Check `revision`, `actions` and `review`. Distinguish an unreachable browser or missing target from a pending or rejected snapshot. See `snapshotRejection` for the reported cause.
- If commands are available, use `command_browser_page` with the fresh target. Batch `answer_review` edits by `fieldId`, reread and confirm separately. Check whether `confirm_review` will submit. Replacing a populated field through `fill_answers` requires `replace=true`.
- Poll `get_browser_command` with the original command ID. Preserve the idempotency key for identical supported retries. After reconnecting reacquire the target. Only a non-submitting Next or advance-only confirmation can be reconciled with `reconcile_browser_command` on a different form for the same tab, job and Profile. Never replay a possible submission.
- For closed pages use `get_browser_history` and its archive ID. Check `uploadHealth` for missing runs and `get_page_outcomes` by run ID. Values may be synthetic or redacted. Use the archive ID for `retain_browser_diagnostic`. See the [admin script](../../scripts/jobs_radar_admin.py) for authorized diagnostics and the [usage script](../../scripts/jobs_radar_tokens.py) for requested comparisons.

## Application boundaries

同一个岗位可以有多个链接，也可能有多条个人申请记录。排查重复岗位时，按下面四个问题分别取证。

| 问题 | 依据 | 代码入口 |
| --- | --- | --- |
| 两条链接是否为同一岗位 | 规范化身份、站点或租户范围、已验证的别名。相似标题或相同数字只用于找候选。 | [匹配规则](jobs_radar/job_match_rules.json)、[岗位归并](jobs_radar/job_duplicates.py) |
| 这个人是否投过 | 用已验证的岗位身份查个人申请、时间线和提交证据。多份独立记录有冲突时保留原记录，交由核对。 | [申请匹配](jobs_radar/application_records.py)、[测试](tests/test_application_records.py) |
| 岗位是否仍可申请 | 需要能归属到这份岗位的明确失效证据。访问受限、网络失败、空页面和已申请提示都不足以认定岗位下架。 | [可用性](jobs_radar/job_availability.py)、[测试](tests/test_job_availability.py) |
| 当前标签页能否继续或关闭 | 看本次申请的来源、页面、当前步骤、回执和本人设置。 | [申请生命周期](../../extensions/speedyapply-local/src/custom/application-run.js)、[运行约定](../../extensions/speedyapply-local/source/ARCHITECTURE.md#submission-and-availability) |

### 已投岗位又出现在待投列表

1. 比较列表、详情和投递链接。采集批次用 `posting_candidates.py` 的索引找候选，再按平台验证。比如企业官网上的 `gh_jid` 需要对应的 Greenhouse 招聘板，不能跨公司仅凭数字合并。
2. 查代表岗位和来源别名，核对是否存在独立的申请 ID。归并移动来源观察并记录变更，保留个人时间线。新版存储通过 `application_links` 关联独立的 `application_ledger`，`applications` 是兼容视图。
3. 分别核对待投列表、已有尝试和正式确认。一次可能已执行的提交需要先核实结果，不能因为换了 URL 就再次提交。正式确认单独计数。招聘进展和邮件不能补造提交证据。
4. 检查恢复与删除的影响范围。移出个人列表、招聘方关闭岗位、本人撤销记录和关闭标签页是四种操作。排查时保留正在填写的页面。

## Board queries

The jobs view shows posting and submission status. Recruiting replies, interviews and assessments belong to the applications view. A click on a link alone cannot establish a submission. See [application records](jobs_radar/application_records.py) for evidence and versioned corrections.

### Query path

[The board index](jobs_radar/board_index.py) stores rebuildable browsing fields, fingerprints and sort dates. Source and title writes queue affected job IDs through SQLite triggers. The store refreshes affected rows in the writer's transaction and checks queued external writes and future publication dates on subsequent connections. A changed rule signature can rebuild the index. Original observations and application history stay separate.

[The query module](jobs_radar/board_query.py) filters and counts in SQL. Rows and totals share a read transaction. The list decodes the requested page and joins current screening, company and application state. [Worker pools](jobs_radar/async_work.py) separate reads from work waiting for the database writer and external services.

| Question | Where to look |
| --- | --- |
| Why is a job missing from the pending queue? | Check kind, active sources, screening, location, user filters, attempts, confirmations and unresolved posting identity. |
| Why do the website and a tool return different orders? | Check the [ranking policy](SCREENING.md#ranking) and compare the same kind, tier, filters and time field. A source search, board list and publication-ordered schedule have different purposes. |
| Why does a count differ from personal history? | A board row represents a posting. An application may exist outside the catalogue. Check alias resolution and the application ledger before counting. |

### Deleted view

The deleted view includes retained `job_screening` rows in `trash` even when the source has closed. It orders by deletion time. The website can restore a deleted posting without a deadline. Restoration sets `manual_keep` and retains the overridden reason in the audit trail. The extension's undo window is separate.

### Browser loading

The toolbar uses counts returned with the list. Header totals use `/api/application-counts` with browser-local date boundaries. The client can omit histories with `/api/manage/state?applications=0`. Late responses must respect the active view and newer edits.

### Verification

[Query tests](tests/test_board_queries.py) cover unchanged ingestion, repeated reads, cross-connection writes, rollback, future sources and expiry. For interface behavior use the [website checks](web/README.md).

## Authentication

- OAuth uses PKCE S256, resource-bound tokens, refresh rotation and revocation. Approve the exact client request, redirect and scopes. Tools enforce `jobs:read` and `applications:write`.
- Sign in at `/login` with the single configured Google account. The same signed-in browser explicitly approves each new MCP connection. The Google ID token is never an MCP token. Production listens on loopback behind the Cloudflare Tunnel. Use `JOBS_TRUST_SESSION_PROXY=1` only with this trusted proxy configuration.
- Browser observation and control are optional. Match the current session, document and revision for commands. Diagnostics upload independently. The [event log](jobs_radar/event_log.py) defines retention. Keep unresolved cases, migration evidence and recovery points out of routine cache cleanup.

### Owner login and device sync

Use a Google Identity Services **Web application** with JavaScript origin `https://jobs.siyidu.com`. Set `JOBS_GOOGLE_CLIENT_ID` to its public client ID and `JOBS_GOOGLE_OWNER` to the personal Google subject in the private production environment. No client secret or Gmail permission is needed. Login challenges expire in ten minutes. Website sessions renew for 30 days up to 180 days. Configuring an owner retires old browser approvals.

Before a full release, provision a persistent Fernet key at `/home/ubuntu/.config/jobs-radar/vault/key` readable only by the service (UID 10001). Keep an independent private backup. Never regenerate it over an existing vault. The service reads `JOBS_VAULT_KEY_FILE` from a read-only mount. Loss of this key makes stored credentials unreadable. The server can decrypt this data. Devices keep a local copy in Chrome extension storage.

Visit the website on each device after installation. Sync uses a dedicated revocable device grant, independent of Profile access and MCP. Only the account defaults, site/email choices and explicitly saved credentials sync. Cookies, verification codes and unconfirmed passwords do not. Resolve conflicting edits in the extension account settings. Disconnect stops transfers and retains local settings. Application progress remains editable manually. Existing historical mail records remain untouched. Gmail verification stays in the extension.

## Build, validate and release

Run in `services/jobs-radar/` with the Python version declared in [pyproject.toml](pyproject.toml).

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements-lock.txt -e '.[dev]'
.venv/bin/python -m ruff check .
.venv/bin/python -m pytest tests -q -n auto
```

On Windows use `.venv/Scripts/python.exe`. Run the [website checks](web/README.md) with locked dependencies. Release from a committed tree using [release.sh](deploy/release.sh) from the repository root. The [release procedure](deploy/RELEASE.md) covers artifact verification, independent website releases, maintenance, rollback and retention.

## Backup and recovery

Database rotation excludes explicit migration snapshots. [Restore verification](deploy/verify_restore.py) checks integrity, table fingerprints and embedded attachments in isolation. [Restoration](deploy/restore_release.py) requires maintenance. Preserve writes made after the release and keep private originals, configuration and recovery archives separate from the public Git history.
