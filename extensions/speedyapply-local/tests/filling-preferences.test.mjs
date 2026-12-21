import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers } from "../src/custom/profile-answers.js";
import { JobsOptionMatch } from "../src/custom/option-match.js";
import { JobsAnswerResolver } from "../src/custom/answer-resolver.js";
import { judgedType } from "./helpers/question-types.mjs";

const decide = (question, labels, profile = {}) => {
  const field = {
    question,
    type: "select-one",
    required: true,
    options: labels.map((label, i) => ({ value: String(i), label })),
  };
  const questionType = judgedType(field);
  return JobsAnswerResolver.decide(field, profile, {
    ...field,
    inputType: field.type,
    ...(questionType ? { questionType } : {}),
  });
};

test("generic source questions use the adapter preference, including structured overrides", () => {
  for (const question of [
    "How did you hear about us?",
    "How did you hear about this position?",
    "Where did you find this job?",
  ]) {
    const profile = { applicationData: { defaultSource: "LinkedIn" } };
    assert.equal(
      decide(question, ["Other", "LinkedIn"], profile).answer,
      "LinkedIn",
    );
    assert.equal(
      decide(question, ["Other", "Company Website"], profile).answer,
      "Company Website",
    );
    assert.equal(
      decide(question, ["Other", "Company Website"]).answer,
      "Company Website",
    );
    assert.equal(
      decide(question, ["LinkedIn", "Indeed"], {
        applicationData: { defaultSource: "Indeed" },
      }).answer,
      "Indeed",
    );
  }
  // A Profile override must not mutate the defaults used by another tab.
  assert.equal(JobsProfileAnswers.recruitingSourceSpec({}).answer, "LinkedIn");
});

test("delegated preference does not broaden factual matching or invent follow-up facts", () => {
  assert.equal(
    JobsOptionMatch.pick(
      ["Canada"],
      JobsProfileAnswers.countrySpec("United States"),
    ),
    null,
  );
  for (const question of [
    "Employee referrer name",
    "Which event did you attend?",
    "Employee ID of your referrer",
  ])
    assert.equal(
      decide(question, ["First option", "Other"]).status,
      "unmatched",
    );
  // Semantic paraphrases remain for AI; do not enumerate more question regexes.
  assert.equal(
    decide("Please tell us how you heard about this opportunity.✱", [
      "Other",
      "LinkedIn",
    ]).status,
    "unmatched",
  );
});
