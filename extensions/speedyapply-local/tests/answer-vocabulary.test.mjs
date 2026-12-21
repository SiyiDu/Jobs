import test from "node:test";
import assert from "node:assert/strict";

import { JobsProfileAnswers } from "../src/custom/profile-answers.js";
import { JobsOptionMatch } from "../src/custom/option-match.js";

test("Booz Allen language catalog never turns fluency into complete mastery", () => {
  const options = [
    "Minimal Competency",
    "Limited Competency",
    "Professional",
    "Advanced Professional",
    "Complete Mastery",
  ];
  assert.equal(
    JobsOptionMatch.pick(
      options,
      JobsProfileAnswers.languageSpec("Fluent", { fluent: true }),
    )?.label,
    "Professional",
  );
  assert.equal(
    JobsOptionMatch.pick(options, JobsProfileAnswers.languageSpec("Native"))
      ?.label,
    "Complete Mastery",
  );
  assert.equal(
    JobsOptionMatch.pick(
      options,
      JobsProfileAnswers.languageSpec("Full Professional"),
    )?.label,
    "Advanced Professional",
  );
});
