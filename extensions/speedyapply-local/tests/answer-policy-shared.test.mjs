import { typedAnswer } from "./helpers/typed-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const fixture = JSON.parse(
  await fs.readFile(
    new URL(
      "../../../services/jobs-radar/deploy/fixtures/answer-policy-cases.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
import { JobsProfileAnswers as api } from "../src/custom/profile-answers.js";
for (const scenario of fixture.cases)
  test(`typed policy: ${scenario.id}`, () => {
    const profile = {
      ...structuredClone(fixture.profile),
      ...scenario.profilePatch,
    };
    const result = typedAnswer(api, scenario.question, profile, {
      type: scenario.type,
      inputType: scenario.type,
      required: true,
      options: scenario.options || [],
      country: "US",
      now: "2026-09",
    });
    assert.equal(result?.answer ?? null, scenario.rule);
  });
