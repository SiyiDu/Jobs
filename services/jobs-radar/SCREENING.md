# Job screening

One policy (`jobs_radar/screening-policy.json`) defines initial screening and
company preference. Initial screening applies the same occupation, geography,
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

Initial screening is evaluated per job. The company selection list
(`company_preferences`) no longer ranks roles and scheduled screening no longer
asks the model for it; its table, data, the owner tools `get_company_preferences`
and `set_company_preference` and the explicit `screen-companies` command remain.
Company directions, described under Ranking, rank roles instead. Case and
whitespace variants of a company name share a key; subsidiaries and merely
similar names are not guessed to be the same employer. The previous per-job
company cache is retained for recovery but is no longer read or written.

After collection, Luna screens new/changed jobs in bounded batches.

## Ranking

The board ranks open roles and removes as little as possible. Foreign-only
exclusion belongs to initial screening. There are no region or company filters;
the location search remains. All jobs of one company read the same direction.

`job-details` runs after Luna in `collect`. It first judges the level each
full-time title names (`title_levels.py`): one Decisions choice per title among
intern, new_grad, junior, mid, senior and unspecified, asked once and remembered
in `decisions` by the exact title. new_grad is a title addressed to new or
recent graduates (new grad, new college grad, recent graduate, university or
campus hire, early career, entry-level, a graduating class or year); junior is a
title naming junior, Jr., associate or level I or 1. The stored answer keeps the
model's confidence; ranking uses a level only at or above
`title_levels.THRESHOLD`. A title not yet judged, refused, or judged with less
confidence has no level: it gets neither the early-career evidence nor the
senior caution. Ranking never reads title wording. Changing the judgment's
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
distinct source titles in `board_source_titles`, and the board query gives a role
the family all its source titles were judged into with at least
`title_families.THRESHOLD` (0.7) confidence. Source titles judged into different
families, or any title not yet judged, refused or judged with less confidence,
leave the role unknown. A deep review's duties (`job_role_family`) come first,
then this judgment; ranking puts the posting's stated primary work before both.
No code reads title wording to decide the work. Changing the judgment's wording
asks every title again. `deploy/verify_role_families.py --live` compares it with
`deploy/fixtures/role-families.json`.

It then reads each open posting once from
public Greenhouse, Lever, Ashby, Workday and SmartRecruiters APIs into
`job_details`, separately from source payloads so fingerprints do not change.
Unsupported or unreadable postings are ranked without posting facts. A posting not yet
read is tried again when its apply URL changes. A posting read again from a
different URL has its facts extracted again. Posting text is kept while the
role is open; when the role closes the text is released and its facts stay, and
a reopened role is read again.

Luna reads the stored posting and reports facts with exact quotes: sponsorship,
minimum years on the bachelor's path, early-career hiring, primary work, base
pay per year, month or hour, and the passage describing what the employer does.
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

Last, it confirms stated sponsorship requirements (`posting_requirements.py`).
Each stored no_sponsorship or citizen_or_clearance quote is asked once, on its
own, whether it states a hiring requirement that rules out visa sponsorship;
export-control or licensing wording, preferences, equal-opportunity text and form
labels do not. A waiting role (application `not_started` at version 0, not
deleted, not kept by the owner) is deleted to the trash like other automatic
deletions when its facts were read under the current extraction rules from the
posting that is still its apply URL and the quote is confirmed with at least
`posting_requirements.THRESHOLD` (0.9) confidence. The screening row records
reason `no_sponsorship` or `citizenship`, a detail and evidence that carry the
quote, and audit actor `posting-sponsorship-rule`. The owner can restore it from
the deleted view, which keeps it from then on. An unconfirmed quote stays a tier-3
caution; a role without posting facts is ranked as usual. A deletion is reopened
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
company is one whose fintech_payments, consumer_internet and quant_trading
probabilities add up to more than `company_directions.TARGET_SHARE` (0.5); the
title-level threshold does not apply. The board shows the chosen category.

- Tier 1: clearly early-career software work at a target company.
- Tier 2: clearly early-career software work at any other company, including
  unknown or unjudged ones; and software work whose title is judged junior. AI
  companies (chosen ai_products_infrastructure) come first in tier 2.
- Tier 3: every other role kept on the board, including a role with a caution:
  a quoted no-sponsorship, citizenship or clearance requirement not confirmed
  for deletion; 3 or more
  full-time years on the bachelor's path; a full-time title judged senior; data
  engineering; or a full-time maximum, stated per year or per month, below
  `SALARY_FLOOR` a year. Each caution is shown with its quote.

Within a tier, roles at a company with `CROWDED_COMPANY` (3) or more application
records dated in the last `RECENT_DAYS` (30) come after the others; then newest
first. An application counts for the company named on its record and for its
board job's company, both by the normalized company key. Every pending row shows
that count when it is above zero.

Ranking itself never deletes. The owner's one-click keep sets `manual_keep`, and the role
then ranks without cautions. Roles already started or applied to are not moved:
they keep the tier they have without cautions, and their detail still lists them.

When an application first starts or its record is first created, the role's
tier, reasons and company direction as ranked for the waiting list are stored
once on the application (`applications.ranking_snapshot`) and never rewritten.
Records from before this change and records for postings not on the board keep
it empty. The website's application records and `list_application_states` return
it as `ranking_snapshot`.

The rest of this section describes the company selection list, which no longer
ranks roles. For owner-requested historical company backfill, run
`screen-companies --include-history --max-batches 100`. This includes closed
submitted jobs and company names in standalone application records, without
changing job reviews, application states or recruiting events. It does not
reopen closed jobs. Blank company names remain unresolved rather than guessed.
`get_company_preferences` reads the common list and its versions. No per-company
reason, score or tier is shown or stored.

Company selection prioritizes credible positioning in the high-paying technology
talent market and software/AI/quant career value. Exact pay disclosure is not a
prerequisite: core products, engineering importance and known employer standing
support the judgment. Internet products, fintech/payments, quant, software/cloud/
data infrastructure, substantive AI and mainstream advanced computing are the
target. NVIDIA, AMD, Cerebras, SpaceX, Whatnot, TensorWave, Niantic Spatial and
Pure Storage are positive reference points. Kikoff and Gecko Robotics are also
owner-confirmed positives: smaller fintech and substantive industrial AI/software
platforms can qualify. Hardware is not a blanket exclusion.
Ordinary contractors, niche industrial/medical manufacturers, research labs and
traditional businesses do not qualify merely by hiring engineers, using AI or
having funding. Sector labels alone do not establish pay, funding or quality.
Dandy, Space Dynamics Laboratory and Mach Industries are owner-negative examples.
Company membership ignores sponsorship, citizenship, clearance and job eligibility;
SpaceX can be selected while a specific job is excluded on explicit source facts.
Known company choices stay cached; changing this prompt does not reclassify them.
The owner's requested review is a separate version-fenced preference update.

Luna provides a name-only first pass using existing knowledge, with no browsing
tools. It should retain reasonably credible matches in the target market without
demanding current salary/funding evidence. The owner requests later Codex reviews
to research borderline cases; this is not a scheduled daily override. Unknown employers
are conservatively not selected; selection is a preference heuristic, not a
verified employer rating. Source FAANG+ labels and received OAs are not selection
criteria. Explicit owner exclusions in the UI remain separate saved preferences.
