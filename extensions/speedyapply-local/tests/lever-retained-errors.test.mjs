import test from "node:test";
import assert from "node:assert/strict";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";

const answer = "Example City, Example Region";
const code = await readCustomModules([
  "review-presenter",
  "ai-review",
  "operation-context",
  "automatic-fill",
  "submission-guard",
]);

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

test("only a retained server error becomes historical after a committed correction", async () => {
  const f = fixture();
  try {
    f.track();
    f.input.value = answer;
    assert.equal(
      f.reader.state().ready,
      false,
      "Typed text alone is not a selection",
    );
    f.input.value = "";
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    assert.equal(f.reader.state().ready, true);
    assert.equal(
      f.error.isConnected,
      true,
      "Do not remove the website's error",
    );
    assert.equal(f.error.textContent, "Previous server rejection");
    const observer = f.w.JobsControlFields.create(f.doc, () => f.root);
    assert.equal(
      observer.state().ready,
      true,
      "Passive and active readers share the attempt",
    );
    f.controller.abort();
    assert.equal(
      observer.state().phase,
      "form-error",
      "Cancellation retires the exception",
    );
  } finally {
    f.close();
  }
});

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

test("committing already typed text is a correction even when the visible city stays the same", async () => {
  const f = fixture();
  try {
    f.input.value = answer;
    f.track();
    assert.equal(f.reader.state().ready, false);
    assert(
      await chooseAnswer(f.input, answer, { timeout: 100, replace: true }),
    );
    assert.equal(f.reader.state().ready, true);
  } finally {
    f.close();
  }
});

for (const change of [
  "replace",
  "same-text",
  "different-text",
  "hide-show",
  "new-error",
  "field-error",
])
  test(`a current ${change} still blocks after a corrected location`, async () => {
    const f = fixture();
    try {
      f.track();
      assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
      assert.equal(f.reader.state().ready, true);
      if (change === "replace") f.error.replaceWith(f.error.cloneNode(true));
      if (change === "same-text") f.error.textContent = f.error.textContent;
      if (change === "different-text")
        f.error.textContent = "New server rejection";
      if (change === "hide-show") {
        f.error.hidden = true;
        f.error.hidden = false;
      }
      if (change === "new-error") f.section.append(f.error.cloneNode(true));
      if (change === "field-error")
        f.input.setAttribute("aria-invalid", "true");
      assert.equal(
        f.reader.state().ready,
        false,
        "Synchronous mutation records must be read before the next click",
      );
    } finally {
      f.close();
    }
  });

test("a visible field-local error is never enrolled as a retained server banner", async () => {
  const f = fixture();
  try {
    f.input.parentElement.append(f.error);
    f.track();
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    assert.equal(f.reader.state().ready, false);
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
  code.forEach((source) => f.w.eval(source));
  f.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
  mountReviewPanel(f.w);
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

for (const message of [
  "Please select a location from the dropdown menu and try again.",
  "There was an error verifying your application. Please try again.",
])
  test(`reviewed correction continues once despite retained banner: ${message}`, async () => {
    const f = pipeline(message);
    try {
      await f.run();
      assert.equal(f.w.JobsAIReview.pending(), true);
      assert.equal(f.clicks(), 0);
      assert.equal(JSON.parse(f.backing.value).name, answer);
      await f.w.JobsAIReview.confirm();
      assert.equal(f.clicks(), 1, JSON.stringify(f.events));
      assert.equal(f.phases.at(-1), "submitting");
      await new Promise((resolve) => setTimeout(resolve, 450));
      assert.equal(
        f.phases.at(-1),
        "submitting",
        "The unchanged banner cannot falsely report a new rejection",
      );
      assert.equal(
        f.messages.filter((m) => m.type === "jobs:submission-attempted").length,
        1,
      );
      await f.run({ retry: true });
      assert.equal(f.clicks(), 1);
    } finally {
      f.close();
    }
  });

test("disabled auto-submit stays fill-only after correction and review", async () => {
  const f = pipeline("Previous server rejection");
  try {
    await f.run({ action: "fill", stopBefore: "submit" });
    await f.w.JobsAIReview.confirm();
    assert.equal(f.phases.at(-1), "ready-submit");
    assert.equal(f.clicks(), 0);
  } finally {
    f.close();
  }
});

test("a known corrected answer without a review card continues automatically", async () => {
  const f = pipeline("Previous server rejection");
  try {
    f.doc.querySelector("select").value = "a";
    await f.run();
    assert.equal(f.w.JobsAIReview.pending(), false);
    assert.equal(f.clicks(), 1);
    assert.equal(f.phases.at(-1), "submitting");
  } finally {
    f.close();
  }
});

test("a location committed while review is open continues on the normal confirmation", async () => {
  const f = pipeline("Previous server rejection");
  try {
    f.input.value = answer;
    await f.run();
    assert.equal(f.w.JobsAIReview.pending(), true);
    assert.equal(f.clicks(), 0);
    assert.equal(f.reader.state().ready, false);
    assert(
      await chooseAnswer(f.input, answer, { timeout: 100, replace: true }),
    );
    await f.w.JobsAIReview.confirm();
    assert.equal(f.clicks(), 1, JSON.stringify(f.events));
    assert.equal(f.phases.at(-1), "submitting");
  } finally {
    f.close();
  }
});

test("an optional uncertain location does not hold review confirmation or become certified", async () => {
  const f = pipeline("Previous server rejection");
  try {
    f.error.remove();
    f.input.removeAttribute("required");
    f.heading.textContent = "Current location";
    f.input.value = answer;
    await f.run();
    assert.equal(f.w.JobsAIReview.pending(), true);
    assert.equal(
      f.reader.scan().find((row) => row.node === f.input).public.filled,
      false,
    );
    await f.w.JobsAIReview.confirm();
    assert.equal(f.clicks(), 1, JSON.stringify(f.events));
    assert.equal(f.phases.at(-1), "submitting");
    assert.equal(JSON.parse(f.backing.value).name, "");
  } finally {
    f.close();
  }
});

for (const obstacle of [
  "location-cleared",
  "required-empty",
  "captcha",
  "new-banner",
  "late-banner",
])
  test(`correcting an old error never bypasses ${obstacle}`, async () => {
    const f = pipeline("Previous server rejection", {
      onCheck:
        obstacle === "late-banner"
          ? (f) => {
              f.error.textContent = "New server rejection";
            }
          : undefined,
    });
    try {
      await f.run();
      if (obstacle === "location-cleared") f.backing.value = '{"name":""}';
      if (obstacle === "required-empty")
        f.doc.querySelector("select").value = "";
      if (obstacle === "captcha")
        f.root.insertAdjacentHTML(
          "beforeend",
          '<div class="h-captcha"><iframe src="https://hcaptcha.com/checkbox" title="hCaptcha checkbox"></iframe><textarea name="h-captcha-response" hidden></textarea></div>',
        );
      if (obstacle === "new-banner")
        f.error.textContent = "New server rejection";
      const confirmation = f.w.JobsAIReview.confirm();
      if (obstacle === "captcha") {
        try {
          assert(
            await f.w.JobsDOMWait.until(
              () => f.phases.includes("human-verification-submit"),
              { timeout: 3000 },
            ),
          );
          assert.equal(f.clicks(), 0);
        } finally {
          f.w.dispatchEvent(new f.w.Event("pagehide"));
        }
      }
      await confirmation;
      assert.equal(f.clicks(), 0);
      assert.equal(
        f.messages.some((m) => m.type === "jobs:submission-attempted"),
        false,
      );
    } finally {
      f.close();
    }
  });

test("a challenge after Lever's submit click returns to waiting for the same attempt", async () => {
  const f = pipeline("Previous server rejection");
  try {
    f.root.id = "application-form";
    const button = f.doc.querySelector("#submit");
    button.id = "btn-submit";
    const selector = f.w.JobsPlatformConfig.structure.lever.submit;
    await f.run({ selector, stopBefore: "submit" });
    await f.w.JobsAIReview.confirm();
    assert.equal(f.phases.at(-1), "submitting");
    assert.equal(f.clicks(), 1);

    const challenge = f.doc.createElement("iframe");
    challenge.title = "Verification challenge";
    f.doc.body.append(challenge);
    const waitFor = async (phase) => {
      await f.w.JobsDOMWait.until(() => f.phases.at(-1) === phase, {
        timeout: 1500,
      });
      assert.equal(f.phases.at(-1), phase);
    };
    await waitFor("human-verification");
    challenge.remove();
    await waitFor("submitting");
    assert(!f.phases.includes("page-complete"));
    assert(!f.phases.includes("ready-submit"));
    assert.equal(f.clicks(), 1);
    assert.equal(
      f.messages.filter((m) => m.type === "jobs:submission-attempted").length,
      1,
    );
  } finally {
    f.close();
  }
});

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
