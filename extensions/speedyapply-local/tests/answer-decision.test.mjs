import test from "node:test";
import assert from "node:assert/strict";

import { JobsAnswerResolver } from "../src/custom/answer-resolver.js";

import { withQuestionTypes } from "./helpers/question-types.mjs";

// The worker's question-type replies, as the answer service would give them.
globalThis.chrome = {
  runtime: { sendMessage: withQuestionTypes(async () => ({})) },
};
const profile = {
  nameData: { firstName: "Example", lastName: "Applicant" },
  employmentData: { eligibilityUS: true, sponsorship: false },
  applicationData: { sponsorshipNow: false, sponsorshipFuture: true },
  addressData: { line1: "10 Test Street", country: "United States" },
  educationData: [{ degree: "Bachelor of Arts", endDate: "2027-05" }],
};

test("the actual degree option preserves confirmed subtype and rejects a guessed subtype", async () => {
  const fields = [
    {
      question: "Degree*",
      type: "combobox",
      options: ["Bachelor of Science (B.S)", "Bachelor of Arts (B.A)"],
    },
  ];
  assert.equal(
    (await JobsAnswerResolver.resolve(fields, profile))[0].answer,
    "Bachelor of Arts (B.A)",
  );
  assert.deepEqual(
    await JobsAnswerResolver.resolve(fields, {
      educationData: [{ degree: "Bachelor's" }],
    }),
    [],
  );
});

test("exact and keyword memories cannot locally override current canonical Profile facts", async () => {
  const saved = [
    { origin: "person", question: "First name", response: "Old name" },
    {
      origin: "person",
      question: "Do you require sponsorship?",
      response: "No",
      keywords: ["sponsorship"],
      appearances: 1,
    },
  ];
  const answers = await JobsAnswerResolver.resolve(
    [{ question: "First name" }, { question: "Do you require sponsorship?" }],
    profile,
    { saved },
  );
  assert.deepEqual(
    answers.map((row) => row.answer),
    ["Example", "Yes"],
  );
  assert.equal(JobsAnswerResolver.matchSaved, undefined);
  assert.equal(JobsAnswerResolver.countKeywords, undefined);
});
