import { explicitReply } from "./helpers/fixture-provider.mjs";
import { profile as applicant } from "./helpers/adapter-run.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { withQuestionTypes } from "./helpers/question-types.mjs";
const pageSource = await formSource(
  [
    "source/content/shared/dom-controls.js",
    "source/content/adapters/greenhouse.js",
  ],
  { start: ["initializeReviewPresenter", "initializeAiReview"] },
);

describe("Greenhouse conditional questions", () => {
  const profile = {
    ...applicant,
    educationData: [{ degree: "Bachelor of Arts", fieldOfStudy: "Physics" }],
  };
  const internship =
    "Do you have relevant internship experience at a proprietary trading firm?";
  const firm =
    "If yes, select your most recent proprietary trading firm experience";
  const other = "If other, please specify";
  const source = "How did you hear about Example Trading?";
  const explain = "If other, please explain";
  const id = {
    internship: "question_9068508005",
    firm: "question_9068509005",
    other: "question_9068510005",
    source: "question_9068517005",
    explain: "question_9068518005",
  };
  function field(key, label, labels, selected = "") {
    const name = id[key];
    return `<div><label id="${name}-label" for="${name}">${label}</label>${labels ? `<select id="${name}"><option value="">Select</option>${labels.map((text) => `<option ${selected === text ? "selected" : ""}>${text}</option>`).join("")}</select>` : `<input id="${name}">`}</div>`;
  }
  const conditional = (answer = "No", company = "") =>
    field("internship", internship, ["Yes", "No"], answer) +
    field("firm", firm, ["Example Firm", "Other"], company) +
    field("other", other) +
    field("source", source, ["LinkedIn", "Other"], "Other") +
    field("explain", explain);
  function questionForm(
    t,
    html,
    {
      saved = [],
      url = "https://job-boards.greenhouse.io/fixture/jobs/1",
    } = {},
  ) {
    const dom = new JSDOM(
        `<form><div class="application--questions"></div><div class="application--questions">${html}</div><button type="button">Submit</button></form>`,
        { url, runScripts: "outside-only" },
      ),
      w = dom.window;
    t.after(() => w.close());
    w.chrome = {
      runtime: {
        sendMessage: withQuestionTypes(async (message) => {
          if (message.type === "jobs:tab-profile")
            return { data: { id: "fixture", profile } };
          return {
            data: {
              answers: message.fields.map((field) =>
                explicitReply(
                  w.JobsProfileAnswers,
                  field,
                  profile,
                  w.fixtureSavedResponses || [],
                  message.formDocument.fields,
                ),
              ),
            },
          };
        }),
      },
    };
    w.eval(pageSource);
    w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });

    w.fixtureSavedResponses = saved;
    // jsdom has no layout innerText; expose the visible fixture caption.
    Object.defineProperty(w.HTMLElement.prototype, "innerText", {
      get() {
        return this.textContent;
      },
      configurable: true,
    });
    const doc = w.document,
      root = doc.querySelector("form"),
      reader = w.JobsControlFields.create(doc, () => root, { write: true });
    const fill = () =>
      w.JobsAutomatic.advance({
        root,
        profile,
        action: "fill",
        retry: true,
        resolveAnswers: w.JobsAnswerResolver.resolve,
        fill: (current) => w.greenhouseFillApplication(profile, current),
      });
    return {
      fill,
      w,
      doc,
      root,
      reader,
      find: (key) => reader.scan().find((row) => row.node.id === id[key]),
    };
  }
  const memories = [
    {
      origin: "person",
      question: other,
      keywords: ["other"],
      appearances: 1,
      response: "Source Portal",
      fromAutofill: true,
    },
    {
      origin: "person",
      keywords: ["other"],
      appearances: 1,
      response: "Source Portal",
    },
    {
      origin: "person",
      question: source + " — " + explain,
      keywords: ["how did you hear", "other"],
      appearances: 2,
      response: "Source Portal",
      fromAutofill: true,
    },
  ];
  test("active internship Other cannot reuse generic/source memory; exact contextual firm answer works", async (t) => {
    const f = questionForm(t, conditional("Yes", "Other"), {
      saved: [...memories],
    });
    await f.fill();
    assert.equal(f.doc.getElementById(id.other).value, "");
    const scoped = internship + " — " + firm + " — " + other;
    f.w.fixtureSavedResponses.push({
      origin: "person",
      question: scoped,
      keywords: ["firm"],
      appearances: 1,
      response: "Confirmed Firm",
      fromAutofill: true,
    });
    await f.fill();
    assert.equal(f.doc.getElementById(id.other).value, "Confirmed Firm");
    const captured = await f.w.greenhouseReadUnresolvedResponses(
      f.w.answered(f.root),
    );
    assert(
      !captured.some(
        (row) => row.question === scoped && row.response === "Confirmed Firm",
      ),
      "verified automatic answers are not learned as personal input",
    );
    assert(
      !captured.some((row) => row.question === other),
      "generic Other is not captured as a reusable answer",
    );
  });
  test("parent change invalidates a pending conditional write and uncommitted parent never activates it", async (t) => {
    const f = questionForm(t, conditional("Yes", "Other"), { saved: memories }),
      row = f.find("other");
    f.doc.getElementById(id.internship).value = "No";
    await assert.rejects(
      f.reader.apply(row, "Confirmed Firm"),
      /changed|condition/i,
    );
    f.doc.getElementById(id.internship).value = "";
    const answers = await f.w.JobsAnswerResolver.resolve(
      [{ question: other, node: f.find("other").node }],
      profile,
    );
    assert.equal(answers.length, 0);
    assert.equal(f.doc.getElementById(id.other).value, "");
  });
});
