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

After collection, Luna screens new/changed jobs in bounded batches. Explicitly
reopened pending reviews enter even if the source was seen before and a sync
rule removed the job before its first batch. A dedicated doctoral title track
counts as a requirement. Mixed or preferred degrees remain eligible.

The existing posting extraction also returns one cited exclusion for required
doctorates, postdoctoral appointments or out-of-scope primary duties. With
JOBS_POSTING_REMOVAL_ENABLED=1, the same waiting-role protections apply.
A matching JD can finish a pending review. A different official posting request needs
a fresh read even after a successful fetch. URL variants can share a JD only
when reader, request URL and posting key match. An explicit mandatory doctoral
enrollment requirement can also be recovered from a qualifications heading
when extraction abstains. This fallback never examines job titles.
For a policy replay run job-details to drain extraction first, then screen
--replay-unread for the remaining waiting roles. This queues the fallback once
per policy pair. Resume with screen. It does not reopen the trash.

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
confidence. Every other level counts only at or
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
distinct source titles in `board_source_titles`. A software judgment counts at
any confidence. Otherwise a single family reaching `title_families.THRESHOLD`
(0.7) wins. Conflicting confident titles stay unknown. When no family clears
the threshold, a leading ML judgment still counts. Unjudged titles, refusals
and unknown answers abstain. A deep review's duties override the title family.
Quoted posting facts refine the work. Software infrastructure supporting ML can qualify as development.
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

Next it confirms stated sponsorship requirements (`posting_requirements.py`).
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

Finally, `role_scope.py` asks Decisions two independent questions per distinct title
and current public posting. A title-only judgment is replaced when a JD arrives.
The cache uses the title and posting digest, without copying posting text. No
applicant information or historical outcomes are sent. The two questions cover

- Development requirements. General development accepts normal CS knowledge and
  programming projects. Specialized development requires prior expertise. Named
  tools, a team name and preferences alone do not imply specialization.
  Cited research as the main duty overrides a conflicting development label
  in both the ranking and the displayed classification.
- Hiring scope. A shared intake or later team match is pooled. A specific hiring
  team is team-specific. Unclear scope stays unknown. This never affects rank.

`job_priority.py` orders one waiting list. Ranking never removes a role.

1. Campus software development in consumer internet, enterprise software, AI
   products and infrastructure, banking, fintech/payments or quantitative trading,
   plus general campus development across all industries. Use the company's
   selected category. Campus evidence comes from the internship feed, an intern
   or new_grad title judgment, or a stated early-career opening. Junior alone is
   insufficient, as is early-career wording on a mid-level role requiring experience.
2. Other development roles, ML and data engineering, or unclear work. Missing
   scope uses the available duty or title-family evidence without a general bonus.
3. Research, unrelated work and roles with eligibility cautions. These cover
   sponsorship, citizenship or clearance restrictions, senior titles and more
   than two years of full-time experience on the bachelor's path for full-time
   roles. Manual keeps ignore cautions. Started roles retain their uncautioned
   rank. Salary is display-only.

General development comes first within each tier. Then come sponsorship history, recent applications,
optional web location preference, discovery time (newest first) and job ID.
The native schedule uses the same default order and pages by that key.
The `added_since` filter uses discovery time.

`view=week` and the first native page with `weekly=true` summarize seven rolling
days by kind, before personal filters. Each board ID has one destination.
Analysis status and source combinations describe only waiting jobs. The first
application snapshot keeps its original tier and policy. The 14/30-day rates
use recorded tiers for applications with a full observation window and timed
advancement if any. Automatic assessments do not count.
