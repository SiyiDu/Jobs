# Job screening

One policy (`jobs_radar/screening-policy.json`) defines initial screening.
Initial screening applies the same occupation, geography,
clearance, citizenship and sponsorship exclusions to both employment kinds.
Missing information is not a rejection. Front-end roles are allowed; initial
screening has no employer blacklist or salary, experience or graduation-date
threshold. Those facts affect ranking only, described under Ranking below.

Initial-screening input preserves public source facts: title, company, location,
degree eligibility, sponsorship, available description and its completeness,
source categories, terms, salary and evidence URLs. Raw ingestion metadata and
application/Profile records stay outside the model request. Missing fields stay
unknown. Terms and salary do not create new eligibility thresholds.

Before publication, sync (`screening.py`) excludes only what structured source
fields state: a degrees list naming only doctorates, locations all outside the
US, and an explicit sponsorship label (does not offer sponsorship, or US
citizenship required). A non-doctoral degree in another source's list prevents
a doctoral-only rejection; a source without a list is not a contradiction. URL
slugs are not eligibility facts. Titles and descriptions are read by initial
screening (Luna), whose rules cover Data Analyst and Data Science roles, PhD-only
and postdoctoral roles and a title-stated US-citizenship requirement; no code
matches title wording to remove a role. A model or reviewer removal for one of
these reasons quotes a current source's title or description, from that source's
URL; a structured reason quotes the exact field value its rule supports, and a
no-sponsorship removal needs the source label. A sync removal is reopened for
screening when its sources change and its structured field no longer supports
it; one an earlier title rule made stays while its sources are unchanged.
Submitted/claimed and manually kept roles remain protected.

vanshb03 publishes no category, so its collection reads only status,
visibility, the posting-date window and the internship season; every titled
row inside them is collected and waits for initial screening like any other
role. Its rows have no category; one collected before this rule keeps the label
then stored while its title is unchanged, so its fingerprint and screening
stand. The kind of work comes from the title family judgment (Ranking below).

Regression case (2026-10-05): Autodesk's `26WD101433` research internship had a
plain research title and `degrees: ["PhD"]` in both Simplify observations. The
old model input omitted degrees, the policy required PhD in the title, and the
review validator rejected degree evidence. It was incorrectly kept. The parser
to provider contract and degree screening tests cover this case, mixed-degree
alternatives, cross-source conflicts and protected application history.

Initial screening is evaluated per job. The company selection list is retired;
its table `company_preferences` and data are kept but no longer read or written.
Company directions, described under Ranking, rank roles instead. Case and
whitespace variants of a company name share a key; subsidiaries and merely
similar names are not guessed to be the same employer. The previous per-job
company cache is retained for recovery but is no longer read or written.

After collection, Luna screens new/changed jobs in bounded batches.

## Ranking

The board ranks open roles and removes as little as possible. Foreign-only
exclusion belongs to initial screening. There are no region or company filters.
All jobs of one company read the same direction.

`job-details` runs after Luna in `collect`. It first judges the level each
full-time title names (`title_levels.py`): one Decisions choice per title among
intern, new_grad, junior, mid, senior and unspecified, asked once and remembered
in `decisions` by the exact title. new_grad is a title addressed to new or
recent graduates (new grad, new college grad, recent graduate, university or
campus hire, early career, entry-level, a graduating class or year); junior is a
title naming junior, Jr., associate or level I or 1. The stored answer keeps the
model's confidence. An early-career level (intern, new_grad) counts at any
confidence: a wrong one only lifts a role the owner still reviews, while a
missed one sinks a good role to tier 3. Every other level counts only at or
above `title_levels.THRESHOLD`, so a less confident senior answer gives no
caution. A title not yet judged or refused has no level. Ranking never reads
title wording. Changing the judgment's
wording asks every title again.
`deploy/verify_title_levels.py --live` compares the judgment with the labeled
titles in `deploy/fixtures/title-levels.json`.

Next it judges the kind of work each title names (`title_families.py`), for
full-time and internship titles alike: one Decisions choice per distinct source
title among the families in `role_families.py` (software, ai_ml, quant,
data_engineering, qa_ops_support, hardware, unknown), each described by the work
it covers. Software engineers and developers at trading or quantitative firms are
software; quantitative researchers and traders are quant. The answers are stored
in `decisions` (judgment `role_family`); the board index keeps each role's
distinct source titles in `board_source_titles`. The board query makes a role
software when any of its source titles is judged most likely software, at any
confidence: a wrong software reading only lifts a role the owner still reviews,
while a missed one sinks to tier 3. Otherwise the role has the family its
confident source titles name: those judged with at least
`title_families.THRESHOLD` (0.7) confidence into a family other than unknown.
Titles not yet judged, refused or judged unknown abstain. Confident titles that
name different families, or no confident title, leave the role unknown. A deep review's duties (`job_role_family`) come first,
then this judgment; ranking puts the posting's stated primary work before both.
No code reads title wording to decide the work. Changing the judgment's wording
asks every title again. `deploy/verify_role_families.py --live` compares it with
`deploy/fixtures/role-families.json`.

It then reads each open posting once into `job_details`, separately from source
payloads so fingerprints do not change. Greenhouse, Lever, Ashby,
SmartRecruiters, Workday, Oracle Cloud HCM, Workable, BambooHR and Microsoft's
Eightfold postings come from their public APIs; iCIMS (its page framed for
embedding), Amazon, TikTok, ByteDance, UKG Pro and Apple from their posting
pages; any other public HTTPS page from its schema.org JobPosting markup. A page without that markup, or
listing several postings, is unsupported. Pages are fetched only over HTTPS on
port 443 from a named host without credentials, connected only when every
address the host resolves to is public (checked as the connection opens),
redirected only within the same host and read up to the response cap. Requests
identify as `Jobs/0.1` and never imitate a browser.

Requests to one host are a second apart; Workday tenants share one host limit of
six seconds. A rate-limited request (429) is not an attempt: the posting is left
for a later run, its host waits for `Retry-After` (or a minute), and after three
rate limits in one run the host waits for the next run. The run output counts
them as `limited`.

Unsupported or unreadable postings are ranked without posting facts. Each row
records the reader and reader version that read it (`job_details.reader`;
versions in `job_details.READERS`). A posting not yet read is tried again when
its apply URL changes or when its URL's reader is new or has a new version;
postings already read are not fetched again. A posting read again from a
different URL has its facts extracted again. Posting text is kept while the
role is open; when the role closes the text is released and its facts stay, and
a reopened role is read again.

Luna reads the stored posting and reports facts with exact quotes: sponsorship,
minimum years on the bachelor's path, early-career hiring, primary work, base
pay per year, month or hour, and the passage describing what the employer does.
Primary work is chosen among the role families with the same descriptions the
title judgment reads (`role_families.py`), so a quantitative developer is
software in both, and its quote is the passage describing the person's own
duties; passages about the employer, team or program describe where the work
happens. A posting also shows what a title cannot: building a product on existing
AI models (agents, LLM applications, AI features) is read as software work, and
ai_ml is training, evaluating or researching the models themselves. The title
judgment keeps its own wording, so its stored answers stand.
Code checks every quote against the posting. A fact
without a matching quote is unstated. The quote shows where a fact came from; it
does not prove the reading, so every caution is shown with its quote. When a
request fails on its postings, each posting is read alone; one the model cannot
read keeps no facts until the extraction prompt changes, and the run output
counts it as `unreadable`. Changing the extraction prompt re-reads stored
postings. For a backlog, run `job-details --max-fetch 2000 --max-batches 100`.

Then it judges each company's direction (`company_directions.py`) with the
frozen categories and guidance in `jobs_radar/company-directions.json`: ten
categories, with "other" (a known business outside the others) separate from
"unknown" (not identifiable). Each company with an open, undeleted role is asked
once, by name, with its employer passage quoted from a stored posting when there
is one. A company judged unknown, or refused, from its name alone is asked again
once such a passage appears. `company_directions` stores the choice and every
category probability, the basis (name or description) and who set it. The owner's
direction (`set_company_direction`) wins; the model never replaces it, and
`null` hands the company back to the model. A changed judgment asks the model's
companies again.

Then it looks up each company's H-1B petition record (`h1b_records.py`). USCIS
publishes each fiscal year's H-1B petition decisions per petitioning employer in
the H-1B Employer Data Hub, which finds an employer only by its exact filed
name. `docker compose run --rm admin h1b-fetch 2024 2025 2026` therefore loads
whole years (about 100 MB each) into `h1b_employers`: per filed name, its new
hires (new employment, change of employer and concurrent approvals) and all its
approvals; a name it does business as is a second key. Collection never
downloads a year; a new fiscal year is loaded with the same command. Each
company with an open, undeleted role is looked up once and stored in
`company_h1b`. A name equal to a filed name without case, punctuation, a leading
"the" or its legal form (Inc, LLC, Corp, ...) is matched in code. Otherwise the
model names the legal entities it knows the company employs its US staff
through, and one Decisions choice picks the company's own employer among the
filed names that equal those entities, then those beginning with the company's
or an entity's name word for word ("State Street" → State Street Bank and
Trust), then those sharing a distinctive word with them (at most 12, larger
employers first within each group), or none; a company with no such filed name
has none. A refused answer leaves the company unknown. A company without a filed
employer, or unknown, is looked up again when another year is loaded; a changed
judgment asks the model's companies again. Nothing is asked while no year is
loaded.

Last, it confirms stated sponsorship requirements (`posting_requirements.py`).
Each stored no_sponsorship or citizen_or_clearance quote is asked once, on its
own, whether it states a hiring requirement that rules out a candidate who needs
visa sponsorship: no sponsorship now or in the future, authorization required now
and in the future, student work authorization (CPT or OPT) not accepted, or US
citizenship, US-person status (export-control rules such as ITAR or EAR included),
permanent residency or a security clearance required. A note that the work is
export-controlled while leaving open who can be hired, preferences,
equal-opportunity text, form questions and plain work authorization are not. A waiting role (application `not_started` at version 0, not
deleted, not kept by the owner) is deleted to the trash like other automatic
deletions when its facts were read under the current extraction rules from the
posting that is still its apply URL and the quote is confirmed with at least
`posting_requirements.THRESHOLD` (0.5) confidence: the judgment's choice is
steady across runs while its confidence varies. The screening row records
reason `no_sponsorship` or `citizenship`, a detail and evidence that carry the
quote, and audit actor `posting-sponsorship-rule`. The owner can restore it from
the deleted view, which keeps it from then on. An unconfirmed quote stays a tier-3
caution; a quote judged to state no requirement, with at least the same
confidence, is no caution; a role without posting facts is ranked as usual. A deletion is reopened
for screening when the role's facts no longer state the requirement, a changed
confirmation no longer supports it, or the role's apply URL changes; the new
posting is read on the next run. The run output counts `requirements` (quotes
judged), `removed` and `reopened`, and reports `removal_enabled`.

Removal is off by default. It runs only while the server environment sets
`JOBS_POSTING_REMOVAL_ENABLED=1`; `compose.yaml` reads it from the `.env` in the
service directory, which releases leave in place, so the next scheduled run uses
a change without a release. While it is off, quotes are still confirmed, nothing
is removed and the rule's earlier removals are reopened for screening.
`docker compose run --rm admin posting-removals` prints, without writing, what
removal would delete now: each role's job ID, kind, company, title, posting URL,
reason, quote, confirmation and confidence, with `would_remove` and the counts.

`job_priority.py` assigns three tiers with the same rules for full-time roles and
internships. Clearly early-career means an internship, a title judged intern or
new_grad, or a quoted early-career posting statement. Software work is the
posting's primary work when stated, otherwise the role family above. A target
company is one whose fintech_payments, consumer_internet, quant_trading and
ai_products_infrastructure probabilities add up to at least
`company_directions.TARGET_SHARE` (0.3), so a company leaning toward those
directions counts: past replies cannot tell the few companies between that share
and one half apart from the targets. The title-level threshold does not apply.
The board shows the chosen category.

- Tier 1: clearly early-career software work at a target company.
- Tier 2: clearly early-career software work at any other company, including
  unknown or unjudged ones.
- Tier 3: every other role kept on the board, including a title judged junior
  (no junior, associate or level I title answered a past application) and a role
  with a caution:
  a quoted no-sponsorship, citizenship or clearance requirement not confirmed
  for deletion; 3 or more
  full-time years on the bachelor's path; a full-time title judged senior; data
  engineering; or a full-time maximum, stated per year or per month, below
  `SALARY_FLOOR` a year. Each caution is shown with its quote.

Within a tier, roles at a company whose H-1B lookup found no approved petition in
the `h1b_records.WINDOW` (3) most recent loaded fiscal years, or no filed
employer at all, come after the others. The 14 past applications that reached an
assessment or interview went to 13 companies, all with approved petitions; no
application to a company without one replied (11/2026: 0 of about 300, once
Headlands and Expedia, filed as Headlands Tech Organization and Expedia Inc,
count as sponsors). The order never changes a tier, so a legal name the lookup
misses costs a role only its place within the tier. A company not looked up yet
or unknown keeps its place. Within each part, roles at a company with
`CROWDED_COMPANY` (3) or more application records dated in the last
`RECENT_DAYS` (30) come after the others; then newest first. An application
counts for the company named on its record and for its board job's company, both
by the normalized company key. Every pending row shows
that count when it is above zero.

Ranking itself never deletes. The owner's one-click keep sets `manual_keep`, and the role
then ranks without cautions. Roles already started or applied to are not moved:
they keep the tier they have without cautions, and their detail still lists them.

When an application first starts or its record is first created, the role's
tier, reasons, company direction and H-1B record as ranked for the waiting list
are stored once on the application (`applications.ranking_snapshot`) and never rewritten.
Records from before this change and records for postings not on the board keep
it empty. The website's application records and `list_application_states` return
it as `ranking_snapshot`.
