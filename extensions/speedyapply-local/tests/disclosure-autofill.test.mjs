import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
const pageSource = await formSource(["control-config"], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

function fixture(
  t,
  html,
  employmentData = { veteran: false, disability: false },
) {
  const w = new JSDOM(`<form>${html}</form>`, {
    url: "https://jobs.example.test/apply",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  let aiCalls = 0;
  const events = [];
  const profile = { employmentData };
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsAnswerMemory = { remember() {}, discardReview() {} };
  w.JobsDiagnostics = { note: (...args) => events.push(args), answers() {} };
  w.chrome = {
    runtime: {
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          aiCalls++;
          throw Error("provider offline");
        }
        return { data: [] };
      }),
    },
  };
  w.eval(pageSource);
  return {
    w,
    profile,
    events,
    aiCalls: () => aiCalls,
    run: () =>
      w.JobsAutomatic.advance({
        root: w.document.querySelector("form"),
        profile,
        action: "fill",
        resolveAnswers: w.JobsAnswerResolver.resolve,
        autoConfirm: true,
      }),
  };
}

const disabilityOptions = [
  "Yes, I have a disability, or have had one in the past.",
  "No, I do not have a disability and have not had one in the past.",
  "I do not want to answer.",
];

test("independent disability statement checkboxes agree with the explicit Profile fact", async (t) => {
  const h = fixture(
    t,
    disabilityOptions
      .slice(0, 2)
      .map(
        (label, i) =>
          `<label><input id="f${i}" type="checkbox">${label}</label>`,
      )
      .join(""),
  );
  assert.equal(await h.run(), true, JSON.stringify(h.events));
  const api = h.w.JobsProfileAnswers;
  for (const [disability, selected] of [
    [true, 0],
    [false, 1],
    ["undisclosed", -1],
  ]) {
    const profile = { employmentData: { disability } };
    for (const [index, question] of disabilityOptions.entries()) {
      const result = api.resolve(question, profile, { inputType: "checkbox" });
      assert.equal(
        result?.answer ?? null,
        index === 2 ? null : index === selected ? "Yes" : "No",
      );
    }
  }
  assert.equal(h.aiCalls(), 0);
  assert.equal(h.w.document.getElementById("f0").checked, false);
  assert.equal(h.w.document.getElementById("f1").checked, true);
});

test("missing facts, protected categories and compound disclosures retain AI fallback", (t) => {
  const h = fixture(t, "");
  for (const question of [
    "Family members' Veterans Status",
    "Veterans Status verification consent",
    "Do you have a disability or a family member employed here?",
    "Are you a veteran or active member of the United States Armed Forces?",
    "Are you a U.S. military veteran?",
    "Have you ever had a disability?",
    "Are you a disabled veteran?",
    "Do you have a disability? (or need accommodations)",
  ])
    assert.equal(
      h.w.JobsProfileAnswers.resolve(question, h.profile),
      null,
      question,
    );
  assert.equal(
    h.w.JobsProfileAnswers.resolve("What is your veteran status?", {
      employmentData: {},
    })?.answer ?? null,
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      "Are you a protected veteran? (definitions)",
      { employmentData: { veteran: true } },
    )?.answer ?? null,
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      disabilityOptions[0],
      { employmentData: {} },
      { inputType: "checkbox" },
    ),
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      "I am not a protected veteran",
      { employmentData: { veteran: true } },
      { inputType: "checkbox" },
    ),
    null,
  );
});
