import { confirmedDraft } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

// The review a page publishes for the answer console: the key answers the
// person sees before confirming, and the click confirming now performs.
const codes = await Promise.all(
  [
    "job-match-rules",
    "job-match",
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "answer-resolver",
    "workday-controls",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) =>
    readWithDependencies(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const form =
  '<label>Will you now or in the future require visa sponsorship?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>' +
  "<label>Why this team?*<textarea required></textarea></label>";

function setup({ fields = form, employment = {} } = {}) {
  const w = new JSDOM(
    "<form>" + fields + '</form><button id="submit">Submit</button>',
    {
      url: "https://jobs.ashbyhq.com/fixture/role/application",
      runScripts: "outside-only",
    },
  ).window;
  const profile = {
    profileName: "Synthetic",
    addressData: { country: "United States" },
    employmentData: { sponsorship: false, ...employment },
  };
  const shown = [];
  let clicks = 0;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsDiagnostics = { note: () => {} };
  w.JobsAnswerMemory = { remember: () => {}, confirmReview: () => {} };
  w.chrome = {
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "synthetic", tabId: 1, profile } };
        if (message.type === "jobs:question-types")
          return {
            data: {
              types: Object.fromEntries(
                message.fields.map((field) => [
                  field.fieldId,
                  /sponsorship/i.test(field.question)
                    ? { type: "sponsorship", confidence: 0.97 }
                    : { type: null, confidence: 0.5 },
                ]),
              ),
            },
          };
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedDraft(field, "A synthetic draft"),
            ),
          },
        };
      },
    },
  };
  codes.forEach((code) => w.eval(code));
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });
  const view = mountReviewPanel(w);
  w.JobsReviewPresenter = {
    ...view,
    show(data, ...args) {
      shown.push(data && JSON.parse(JSON.stringify(data)));
      return view.show(data, ...args);
    },
  };
  w.document.querySelector("#submit").onclick = () => clicks++;
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("form"),
      profile,
      selector: "#submit",
      action: "submit",
      autoConfirm: false,
      resolveAnswers: w.JobsAnswerResolver.resolve,
      ...options,
    });
  return { w, run, shown, clicks: () => clicks };
}

test("the review lists eligibility answers the rules wrote as key answers", async (t) => {
  const h = setup();
  t.after(() => h.w.close());
  await h.run();
  const data = h.shown.filter(Boolean).at(-1);
  assert(data, "a review was shown");
  assert.equal(h.w.document.querySelector("select").value, "N");
  assert.deepEqual(
    data.keyAnswers.map(({ question, answer, source, onCard }) => ({
      question,
      answer,
      source,
      onCard,
    })),
    [
      {
        question: "Will you now or in the future require visa sponsorship?*",
        answer: "否",
        source: "依据档案",
        onCard: false,
      },
    ],
  );
  assert(data.keyAnswers.length <= 12);
  assert.equal(data.action, "submit");
});

test("a citizenship question answered by its exact label is a key answer", async (t) => {
  const h = setup({
    fields:
      '<label>Citizenship*<select required><option value="">Choose</option><option value="US">United States</option><option value="XX">Other</option></select></label>' +
      "<label>Why this team?*<textarea required></textarea></label>",
    employment: { citizenships: ["United States"] },
  });
  t.after(() => h.w.close());
  await h.run();
  const data = h.shown.filter(Boolean).at(-1);
  assert(data, "a review was shown");
  assert.equal(h.w.document.querySelector("select").value, "US");
  assert.deepEqual(
    data.keyAnswers.map(({ question, answer, source }) => ({
      question,
      answer,
      source,
    })),
    [{ question: "Citizenship*", answer: "United States", source: "依据档案" }],
  );
});

test("a navigation adopted while the review waits changes what its confirmation says", async (t) => {
  const h = setup();
  t.after(() => h.w.close());
  await h.run({ action: "fill" });
  assert.equal(h.shown.filter(Boolean).at(-1).action, "fill");
  // The adapter's later run names the click; the waiting review now says
  // that confirming submits, before anyone confirms.
  await h.run({ action: "submit" });
  assert.equal(h.shown.filter(Boolean).at(-1).action, "submit");
  assert.equal(h.clicks(), 0, "adopting a navigation clicks nothing");
});
