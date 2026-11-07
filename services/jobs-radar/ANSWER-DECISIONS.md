# Answer decisions

`Answers` selects the flow from `JOBS_ANSWER_FLOW`. The code default is `legacy`; the production server sets `simple`. The switch record, rollback and retirement conditions are in [deploy/ANSWER_FLOW.md](deploy/ANSWER_FLOW.md).

## Simple flow (production)

The extension sends the bound Profile ID and version with the current page's fields, form context and job. For each field the server uses the first of:

1. an applicable saved answer for the exact question, recorded by the person, within its job/company/global and country scope;
2. the private answer cache, keyed by Profile version, answering-policy text, model, prompt and Decisions versions, threshold, country and academic year;
3. one Decisions call for single-choice fields with 2–60 options and for single checkboxes, and one answer-model call (`gpt-6-luna`, Responses with a strict JSON schema, `store: false`) for text, multi-select and larger lists. The two calls run concurrently.

Both calls receive the same readable Profile (`profile_text.render_profile`): structured facts, the applicant's answering settings, enabled standard declarations, filling preferences and the history-date convention, plus all saved answers with origin and scope, the job, the form context and today's date. Answering settings and declarations are fixed text in `jobs_radar/answer-policy.json`, selected by Profile options (`answer_defaults.answering_settings`). People choose options; they never write prompt text. The same text reaches agents as `answer_policy` from `get_profiles`. These texts and both prompts state the applicant's facts and choices positively. A wrong class of answers is corrected where it came from (the fact, the option text or a general instruction), not with a prohibition added for that case.

A Decisions choice at or above `decision_answers.THRESHOLD` confidence, or a checkbox probability at least that far from 0.5, is written without a Chinese explanation. Below it, or when the model chooses unknown, the field is left for the person with the leaning option and its probability. The answer model returns `answer`, `draft` (subjective text for review) or `unknown`, with a Chinese question, answer and reason. A provider failure interrupts only its own fields and keeps the form. A saved answer that changes during generation interrupts only the affected field.

There is no separate verification call or prove-before-write gate: AI is the fallback chooser and the person's review is the safety net. The extension writes an answer only when it is bound to the request's Profile version and exact field structure (`answer-proof.js`); it does not judge facts. Automatic and AI writes are never learned as the person's answers. The Decisions API has no `store` flag and follows OpenAI's default API data controls.

## Legacy protocol v2 (retained until retirement)

The legacy generator returns an answer with exact Profile-path or note citations and a closed meaning, followed by one verification request (`store: false`, no retry). The server resolves citations and checks allowed paths, value shape and date precision; the writer rejects missing or altered proofs. Saved Responses there are selected by exact question from explicit person answers with capture context. The flow stays selectable through `JOBS_ANSWER_FLOW=legacy` until the conditions in `deploy/ANSWER_FLOW.md` hold; its modules are then deleted in a separate commit.

Local tests and builds do not establish live ATS behavior or live model accuracy.
