# Answer decisions

## Question recognition

The extension uses an exact canonical label or requests `POST /api/manage/question-types`. The recognition request contains the employer's question and field structure. Profile facts enter at the answering step. Local rules can act on a known type. Uncertainty, a guard type or a missing rule leaves the question for the shared answer flow.

[Single-round recognition](jobs_radar/question_types.py) and the optional [two-round tree](jobs_radar/question_tree.py) have separate judgments. Check the active setting with `jobs-radar question-tree`. The tree maps a type and its details through [question-tree.json](jobs_radar/question-tree.json) to an existing rule in [question-types.json](jobs_radar/question-types.json). Conditions such as a specific employer or work arrangement limit what a general fact can answer.

For general current employment, the extension answers Yes if any identified job is marked current. It answers No for a nonempty history where every identified job has ended and no incomplete rows remain. An explicit work flag takes precedence over a date. Without a flag, the end date must have passed at its recorded precision. Incomplete histories without a current job require review. Questions limited to a particular employer or work arrangement do not use this rule.

## Answer sources

[The answer service](jobs_radar/simple_answers.py) receives the bound Profile ID and revision, current fields and application context. It checks each field in order.

1. [Saved answers](jobs_radar/saved_answers.py) match the exact question, qualifiers and compatible values. Prefer the most specific applicable person answer, then the newest. Preserve job, company, global and country scope. The model receives applicable context narrowed by company, question or recognized type. AI-origin records do not establish person confirmation.
2. The private cache accounts for the Profile's answer content, policy, model and recognition versions, relevant memory and form evidence. A signing date must still match today. Changes to applicable saved evidence during generation interrupt the affected field.
3. [Decisions](jobs_radar/decision_answers.py) handles eligible single choices and checkboxes. [Answer generation](jobs_radar/ai_answers.py) handles the other fields. Both use the same [readable Profile](jobs_radar/profile_text.py), including the applicant's notes, relevant settings and enabled declarations. The [policy](jobs_radar/answer-policy.json) defines each preference's scope. Missing facts stay unresolved unless a relevant declaration covers them.
4. Luna uses `high` for Responses requests, including review translations, saved-answer relevance and screening. Decisions requests have no reasoning override. Luna returns a draft marker for open-ended text and answers facts directly. Required cover letters and applicant-authored PDF requests carry `documentDraft` and go directly to GPT-6.3 Astra (medium). Older clients send document instructions as text for Luna to classify. Astra writes the batch's drafts together, with optional web search for missing public context. Search instructions exclude applicant information. Only retrieved HTTPS sources can accompany a draft for review. The answer stays separate from those links.
5. A failed writing request leaves those drafts unresolved while preserving completed factual answers. The per-job cache stores the writer and sources with each draft. Model call counts include Decisions, Luna and Astra when used, excluding internal web searches.

Use the eligibility and confidence checks in the implementation. A suggested option below threshold can be displayed for review. It carries no approval. A failed provider call and an unknown answer have different outcomes.

## Protocol and review

[Accepted requests](jobs_radar/web_inputs.py) support answer protocols 3 and 4. The extension [uses protocol 4](../../extensions/speedyapply-local/src/custom/answer-proof.js) for forms and protocol 3 for account consents. [Sync](../../extensions/speedyapply-local/src/custom/sync.js) handles explicit rejection of newer request fields by an older service.

With protocol 4, [Profile changes](jobs_radar/answer_changes.py) relevant to a saved answer can return its original value with `needsConfirmation`. Protocol 3 requests a new answer when the old one is stale. The extension checks the binding and live field before writing. A changed draft loses its approval. Only person-origin decisions can teach future answers.

[Translation](jobs_radar/question_translation.py) provides display text. Timing depends on the client and service versions. The [corpus replay procedure](../../extensions/speedyapply-local/source/REPRODUCTION.md#private-question-corpus) measures saved cases. Verify live ATS behavior separately.
