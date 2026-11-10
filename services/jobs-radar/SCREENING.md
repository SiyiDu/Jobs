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

Doctoral-only degree lists and PhD-only/postdoctoral titles are excluded before
publication using the same evidence check as model and manual review validation.
Mixed-degree eligibility (including BS/MS/PhD titles) and explicit non-doctoral
eligibility in another source prevent a doctoral-only rejection. Missing data
in another source is not a contradiction. URL slugs are not eligibility facts.
Changed evidence reopens automatic doctoral exclusions; submitted/claimed and
manually kept roles remain protected. Exact degree labels are accepted evidence
only when the current sources support a doctoral-only restriction.

Regression case (2026-10-05): Autodesk's `26WD101433` research internship had a
plain research title and `degrees: ["PhD"]` in both Simplify observations. The
old model input omitted degrees, the policy required PhD in the title, and the
review validator rejected degree evidence. It was incorrectly kept. The parser
to provider contract and degree screening tests cover this case, mixed-degree
alternatives, cross-source conflicts and protected application history.

Initial screening is evaluated per job. Company selection is evaluated once
per normalized company name, independently of role, location, employment kind
and application outcomes. `company_preferences` stores both selected and
not-selected companies. Case and whitespace variants share a key; subsidiaries
and merely similar names are not guessed to be the same employer. The previous
per-job company cache is retained for recovery but is no longer read or written.

After collection, Luna first screens new/changed jobs, then evaluates only
previously unseen companies in bounded batches. Only company names go into the
company request. Validated company batches commit atomically. Both positive and
negative results are checkpoints, so retries and future days reuse them. Job or
policy changes do not automatically erase a known company decision. Owner edits
via `set_company_preference` are versioned and win over in-flight model results.

## Ranking

The board ranks open roles and removes as little as possible. Foreign-only
exclusion belongs to initial screening. There are no region or company filters;
the location search remains. All jobs of one company read the same selection.

`job-details` runs after Luna in `collect`. It first judges the level each
full-time title names (`title_levels.py`): one Decisions choice per title among
intern, entry, mid, senior and unspecified, asked once and remembered in
`decisions` by the exact title. The stored answer keeps the model's confidence;
ranking uses a level only at or above `title_levels.THRESHOLD`. A title not yet
judged, refused, or judged with less confidence has no level: it gets neither
the early-career evidence nor the senior caution. Ranking never reads title
wording. Changing the judgment's wording asks every title again.
`deploy/verify_title_levels.py --live` compares the judgment with the labeled
titles in `deploy/fixtures/title-levels.json`.

It then reads each open posting once from
public Greenhouse, Lever, Ashby, Workday and SmartRecruiters APIs into
`job_details`, separately from source payloads so fingerprints do not change.
Unsupported or unreadable postings are ranked without posting facts. A posting not yet
read is tried again when its apply URL changes. Posting text is kept while the
role is open; when the role closes the text is released and its facts stay, and
a reopened role is read again.

Luna reads the stored posting and reports facts with exact quotes: sponsorship,
minimum years on the bachelor's path, early-career hiring, primary work and base
pay per year, month or hour. Code checks every quote against the posting. A fact
without a matching quote is unstated. The quote shows where a fact came from; it
does not prove the reading, so every caution is shown with its quote. When a
request fails on its postings, each posting is read alone; one the model cannot
read keeps no facts until the extraction prompt changes, and the run output
counts it as `unreadable`. Changing the extraction prompt re-reads stored
postings. For a backlog, run `job-details --max-fetch 2000 --max-batches 100`.

`job_priority.py` assigns the tier; roles sort by tier, then newest first.

- Tier 1: early-career evidence, selected company, software work.
- Tier 2: early-career evidence, any other company or unclear work.
- Tier 3: no early-career evidence, or ML, hardware or QA/operations work.
- Not recommended: a quoted no-sponsorship, citizenship or clearance requirement;
  3 or more full-time years on the bachelor's path; a full-time title judged
  senior; data engineering; or a full-time maximum, stated per year or per
  month, below `SALARY_FLOOR` a year.

Early-career evidence is an internship, a title judged intern or entry level,
or a quoted posting statement. Not-recommended roles are a separate list, never trash and never
expiring. The owner's one-click recovery sets `manual_keep`, and the role then
ranks without cautions. Roles already started or applied to are not moved: they
keep the tier they have without cautions, and their detail still lists them.

For owner-requested historical company backfill, run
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
