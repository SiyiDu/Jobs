import test from "node:test";
import assert from "node:assert/strict";

import { JobsProfileAnswers } from "../src/custom/profile-answers.js";
import { JobsAnswerResolver } from "../src/custom/answer-resolver.js";

import { withQuestionTypes } from "./helpers/question-types.mjs";

// The worker's question-type replies, as the answer service would give them.
globalThis.chrome = {
  runtime: { sendMessage: withQuestionTypes(async () => ({})) },
};
const profile = {
  nameData: { firstName: "Alex", lastName: "Example" },
  addressData: {
    line1: "10 Test Street",
    line2: "Suite 2",
    country: "United States",
  },
  employmentData: { eligibilityUS: true, sponsorship: true },
};
test("unsupported conditions cannot inherit a simpler fact", async () => {
  for (const question of [
    "Your previous address",
    "Do you have unrestricted work authorization?",
    "Will you require sponsorship and a security clearance?",
    "I accept the privacy policy and certify I have never been disciplined",
  ]) {
    assert.equal(
      (
        await JobsAnswerResolver.resolve(
          [{ question, required: true }],
          profile,
        )
      ).length,
      0,
      question,
    );
  }
  assert.equal(
    JobsProfileAnswers.resolve("Address", profile, {
      description: "Provide your employer's business address",
    }),
    null,
  );
});
