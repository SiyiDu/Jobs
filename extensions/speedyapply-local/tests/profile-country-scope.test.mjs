import { typedAnswer } from "./helpers/typed-answer.mjs";
// Raw questions exercise shared recognition, fact reading and option selection.
import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers as api } from "../src/custom/profile-answers.js";
const profile = {
  addressData: { country: "United States" },
  employmentData: { eligibilityUS: true, sponsorship: true },
};

test("foreign and unknown jurisdictions cannot inherit US eligibility", () => {
  for (const place of ["India", "Chile", "the United States or Canada"]) {
    const question = `Are you authorized to work in ${place}?`;
    assert.equal(
      typedAnswer(api, question, profile)?.answer ?? null,
      null,
      question,
    );
  }
  assert.equal(
    api.scope([
      { question: "Are you authorized to work in the United States?" },
      { question: "Are you authorized to work in Chile?" },
    ]),
    "MIXED",
  );
});

test("an explicit ethnicity answer cannot be inferred from race", () => {
  const answer = (employmentData) =>
    typedAnswer(
      api,
      "Are you Hispanic/Latino?",
      { employmentData },
      { required: true, options: ["Yes", "No"] },
    )?.answer ?? null;
  assert.equal(answer({ hispanicOrLatino: false }), "No");
  assert.equal(answer({ ethnicity: "Asian" }), null);
});
