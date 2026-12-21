import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { runAnswerStage } from "./helpers/answer-stage.mjs";
import { questionTypeRuntime } from "./helpers/question-types.mjs";
const pageSource = await formSource();

test("Ashby keeps identical major prompts bound to their own education entries", async (t) => {
  const entry = (
    i,
  ) => `<div class="ashby-application-form-input-education-entry">
    <div><label class="ashby-application-form-question-title" for="major-${i}">Field of Study</label><input id="major-${i}"></div>
  </div>`;
  const w = new JSDOM(
    `<form><div class="ashby-application-form-field-entry">
    <label class="ashby-application-form-question-title">Education History</label>
    ${entry(0)}${entry(1)}
  </div></form>`,
    {
      url: "https://jobs.ashbyhq.com/fixture/application",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  w.eval(pageSource);
  w.chrome = questionTypeRuntime();
  await runAnswerStage(w, {
    root: w.document.querySelector("form"),
    resolveAnswers: w.JobsAnswerResolver.resolve,
    profile: {
      educationData: [
        { fieldOfStudy: "Physics" },
        { fieldOfStudy: "Mathematics" },
      ],
    },
  });
  assert.deepEqual(
    [...w.document.querySelectorAll("input")].map((n) => n.value),
    ["Physics", "Mathematics"],
  );
});
