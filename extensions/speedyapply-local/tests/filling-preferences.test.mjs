import test from "node:test";
import assert from "node:assert/strict";
import {
  initializeProfileAnswers,
  JobsProfileAnswers,
} from "../src/custom/profile-answers.js";
import {
  initializeOptionMatch,
  JobsOptionMatch,
} from "../src/custom/option-match.js";
import {
  initializeAnswerResolver,
  JobsAnswerResolver,
} from "../src/custom/answer-resolver.js";
import { judgedType } from "./helpers/question-types.mjs";

initializeOptionMatch();
initializeProfileAnswers();
initializeAnswerResolver();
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

test("ordinary phone defaults run locally; unfamiliar labels retain AI fallback", () => {
  assert.equal(decide("Phone type", ["Home", "Mobile"]).source, "default");
  assert.equal(decide("Phone type", ["Home", "Mobile"]).answer, "Mobile");
  assert.equal(decide("Phone Device Type", ["Home", "Cell"]).answer, "Cell");
  assert.equal(
    decide("Phone type", ["Mobile", "Home"], {
      contactData: { phoneDeviceType: "Home" },
    }).answer,
    "Home",
  );
  // Different site wording for the same device matches its phone-type concept.
  assert.equal(
    decide("Phone type", ["Home", "Home Cellular"]).answer,
    "Home Cellular",
  );
  assert.equal(
    decide("Phone type", ["Main", "Pers Mobile"]).answer,
    "Pers Mobile",
  );
  assert.equal(
    decide("Phone type", ["Home Landline", "Home Cellular"], {
      contactData: { phoneDeviceType: "Home" },
    }).answer,
    "Home Landline",
  );
  for (const labels of [
    ["Personal", "Other"],
    ["Home Cellular", "Business Mobile"],
    ["Unknown vendor category"],
  ]) {
    const result = decide("Phone type", labels);
    assert.equal(result.status, "unmatched");
    assert.equal(result.profileAnswer.optionSpec.preferenceOnly, true);
  }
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
