import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers as api } from "../src/custom/profile-answers.js";
import { JobsAnswerResolver } from "../src/custom/answer-resolver.js";
import { questionTypeRuntime } from "./helpers/question-types.mjs";
globalThis.chrome = questionTypeRuntime();
const { resolve } = JobsAnswerResolver;
const question = (text) => ({
  question: text,
  options: [],
  type: "checkbox",
  inputType: "checkbox",
  required: true,
  topicHint: "consent",
});

test("factual certifications, unrelated opt-ins and short labels never inherit application consent", async () => {
  for (const text of [
    "I agree",
    "I certify my answers are accurate.",
    "I consent to a background check.",
    "I agree to receive SMS marketing messages.",
    "I consent to biometric data processing.",
  ]) {
    const answer = api.resolve(text, {}, question(text));
    assert.equal(answer, null, text);
    const results = await resolve(
      [question(text)],
      {},
      {
        saved: [
          {
            question: text,
            response: "Yes",
            keywords: ["agree"],
            appearances: 1,
          },
        ],
      },
    );
    assert.equal(results.length, 0, text);
  }
  let decision;
  await resolve(
    [{ ...question("I agree to the Privacy Policy."), required: false }],
    {},
    { onDecision: (value) => (decision = value) },
  );
  assert.equal(decision.status, "unmatched");
});
