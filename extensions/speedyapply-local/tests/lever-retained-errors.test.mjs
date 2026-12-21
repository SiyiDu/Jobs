import { installFormTransport } from "./helpers/question-types.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
const pageSource = await formSource(
  ["control-config", "submission-guard", "retained-form-errors"],
  {
    start: [
      "initializeReviewPresenter",
      "initializeAiReview",
      "initializeSubmissionGuard",
    ],
    doubles: {
      "answer-memory": ["JobsAnswerMemory"],
      "control-config": ["JobsControlConfig"],
      "page-state": ["pageFacts"],
    },
  },
);

const answer = "Example City, Example Region";

function fixture(message = "Previous server rejection") {
  const f = leverLocationFixture();
  const w = f.window,
    root = f.doc.querySelector("form");
  const section = f.doc.createElement("div");
  section.className = "section application-form";
  section.append(...root.childNodes);
  root.append(section);
  const error = f.doc.createElement("p");
  error.className = "error-message";
  error.textContent = message;
  section.prepend(error);
  const controller = new w.AbortController();
  const track = () =>
    w.trackRetainedErrors(
      root,
      f.reader,
      controller.signal,
      w.JobsPlatformConfig.detect(f.doc).retainedErrorSelector,
    );
  return { ...f, w, root, section, error, controller, track };
}

test("an unchanged rejected answer cannot silently start a new attempt", async () => {
  const f = fixture();
  try {
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    f.track();
    assert.equal(f.reader.state().ready, false);
    assert.equal(f.reader.state().phase, "form-error");
  } finally {
    f.close();
  }
});

function pipeline(message, { onCheck, onSubmit } = {}) {
  const f = fixture(message),
    profile = { profileName: "Fixture" };
  const phases = [],
    messages = [],
    events = [];
  let clicks = 0;
  f.section.insertAdjacentHTML(
    "beforeend",
    '<label>Synthetic review choice<select required><option value="">Choose</option><option value="a">A</option></select></label>',
  );
  const button = f.doc.createElement("button");
  button.id = "submit";
  button.type = "button";
  button.textContent = "Submit Application";
  f.root.append(button);
  button.addEventListener("click", () => {
    clicks++;
    onSubmit?.(f);
  });
  f.w.JobsControlConfig = { enabled: false, observe: true };
  f.w.JobsDiagnostics = { note: (...args) => events.push(args) };
  f.w.JobsAnswerMemory = {
    remember() {},
    confirmReview() {},
    discardReview() {},
  };
  f.w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:submission-prepare") {
          await onCheck?.(f);
          return { data: { id: "fixture-submission" } };
        }
        if (message.type !== "jobs:auto-answers") return { ok: true };
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                kind: "answer",
                value: "a",
                source: "ai",
              }),
            ),
          },
        };
      },
    },
  };
  mountReviewPanel(f.w);
  installFormTransport(f.w);
  f.w.eval(pageSource);
  f.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });

  const observed = f.w.JobsAutomatic.observe({
    setMessage: (phase) => phases.push(phase),
    getProfile: async () => profile,
  });
  return {
    ...f,
    phases,
    messages,
    events,
    clicks: () => clicks,
    run: (options = {}) =>
      f.w.JobsAutomatic.advance({
        root: f.root,
        profile,
        selector: "#submit",
        action: "submit",
        autoConfirm: false,
        setMessage: observed.setMessage,
        resolveAnswers: async () => [],
        fill: () =>
          f.w.JobsFormPipeline.bind([
            { name: "location", find: () => f.input, answer },
          ]),
        ...options,
      }),
  };
}

test("a fresh rejection after the one automatic attempt stops without retry", async () => {
  const f = pipeline("Previous server rejection", {
    onSubmit: (f) => {
      f.error.textContent = "Fresh rejection";
    },
  });
  try {
    await f.run();
    await f.w.JobsAIReview.confirm();
    await f.w.JobsDOMWait.until(() => f.phases.at(-1) === "form-error", {
      timeout: 1500,
    });
    assert.equal(f.phases.at(-1), "form-error");
    assert.equal(f.clicks(), 1);
    await f.run({ retry: true });
    assert.equal(f.clicks(), 1);
  } finally {
    f.close();
  }
});
