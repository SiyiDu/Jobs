import { installFormTransport } from "./helpers/question-types.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
  doubles: {
    "submission-guard": ["JobsSubmissionGuard"],
    "page-state": ["pageFacts"],
  },
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("Flow did not reach expected state");
}
function setup(html = "<label>Answer<input required></label>") {
  const dom = new JSDOM(
    `<main><section>${html}</section><button id="next" type="button">Next</button></main>`,
    {
      url: "https://fixture.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    profile = { profileName: "Fixture" },
    phases = [],
    requests = [],
    storage = new Set();
  let invalidate,
    clicks = 0;
  w.chrome = {
    storage: {
      onChanged: {
        addListener: (fn) => storage.add(fn),
        removeListener: (fn) => storage.delete(fn),
      },
    },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile, tabId: 1 } };
        return new Promise((resolve) => requests.push({ message, resolve }));
      },
    },
  };
  mountReviewPanel(w);
  installFormTransport(w);
  w.eval(pageSource);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });

  w.pageFacts = {
    ...w.pageFacts,
    root: () => w.document.querySelector("main"),
  };
  w.document.querySelector("#next").onclick = () => clicks++;
  const wrapped = w.JobsAutomatic.observe({
    getProfile: async () => profile,
    setMessage: (phase) => phases.push(phase),
    ctx: { onInvalidated: (fn) => (invalidate = fn) },
  });
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("section"),
      profile,
      action: "next",
      selector: "#next",
      setMessage: wrapped.setMessage,
      ...options,
    });
  const reply = (request = 0, custom) =>
    requests[request].resolve({
      data: {
        answers: requests[request].message.fields.map((field) =>
          custom
            ? custom(field)
            : confirmedAnswer(field, {
                fieldId: field.fieldId,
                state: "answer",
                value: "Answer",
                source: "profile",
                needsConfirmation: false,
              }),
        ),
      },
    });
  return {
    w,
    phases,
    requests,
    wrapped,
    run,
    reply,
    clicks: () => clicks,
    invalidate: () => invalidate(),
    changeProfile: () => {
      for (const fn of storage)
        fn(
          {
            profile_1: {
              newValue: {
                id: "different",
                profile: { profileName: "Different" },
              },
            },
          },
          "session",
        );
    },
    close: () => {
      invalidate();
      w.close();
    },
  };
}

test("final readiness still stops for persistent errors, changed Profile or manual edits", async () => {
  for (const mode of ["error", "profile", "manual"]) {
    const h = setup('<label>Answer<input required value="Ready"></label>');
    try {
      const add = h.w.document.addEventListener.bind(h.w.document);
      let authorizations = 0,
        manual;
      h.w.document.addEventListener = (type, handler, ...rest) => {
        if (type === "keydown") manual = handler;
        return add(type, handler, ...rest);
      };
      h.w.JobsSubmissionGuard = {
        guard: (fn) => fn,
        allowed: () => true,
        verify: async () => {},
        clickNavigate: (action, button) => h.w.JobsPageActions.click(button),
        beforeNavigate: async () => {
          if (++authorizations === 1) {
            const field = h.w.document.querySelector("input");
            if (mode === "error") field.setAttribute("aria-invalid", "true");
            if (mode === "profile") h.changeProfile();
            if (mode === "manual") manual({ isTrusted: true, target: field });
          }
        },
      };
      assert.equal(await h.run(), false, mode);
      assert(authorizations > 0, "the late invalidation actually ran");
      assert.equal(h.clicks(), 0, mode);
      assert.equal(h.requests.length, 0, mode);
    } finally {
      h.close();
    }
  }
});

test("a real ATS validation error after navigation exits the pending phase without retrying", async () => {
  const h = setup('<label>Answer<input required value="Ready"></label>');
  try {
    await h.wrapped.getProfile();
    await h.run({ action: "submit" });
    h.w.document.querySelector("input").setAttribute("aria-invalid", "true");
    await until(() => h.phases.at(-1) === "complete-required");
    assert.equal(h.clicks(), 1);
    h.w.document.querySelector("input").removeAttribute("aria-invalid");
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(h.clicks(), 1);
    assert.equal(h.requests.length, 0);
  } finally {
    h.close();
  }
});

test("an unresolved required upload blocks automatic submission and manual attachment only updates readiness", async () => {
  const h = setup(
    '<div role="group" aria-labelledby="document-title"><div id="document-title">Supporting document *</div><label>Attach<input type="file"></label></div>',
  );
  try {
    await h.wrapped.getProfile();
    const pending = h.run({ action: "submit" });
    await until(() => h.requests.length === 1);
    const [field] = h.requests[0].message.fields;
    assert.equal(field.type, "textarea");
    assert.match(field.question, /Supporting document/);
    h.reply(0, (field) =>
      confirmedAnswer(field, {
        fieldId: field.fieldId,
        kind: "unknown",
        value: null,
        reasonZh: "缺少具体文件要求",
      }),
    );
    await pending;
    assert.equal(h.phases.at(-1), "complete-required");
    assert.equal(h.clicks(), 0);
    assert.equal(h.requests.length, 1);
    const file = h.w.document.querySelector('input[type="file"]');
    Object.defineProperty(file, "files", {
      value: [new h.w.File(["fixture"], "document.pdf")],
    });
    file.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(
      h.clicks(),
      0,
      "completion observation does not replay submission",
    );
  } finally {
    h.close();
  }
});

const verificationForm =
  '<label>Answer<input required value="Ready"></label><div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea hidden name="g-recaptcha-response"></textarea></div>';

for (const scenario of ["verified", "disabled", "manual submit", "paused"]) {
  test(`pending automatic submission after human verification: ${scenario}`, async () => {
    const h = setup(verificationForm);
    let enabled = true;
    h.w.chrome.storage.local = {
      get: async () => ({
        settings: { autofillSettings: { autoSubmit: enabled } },
      }),
    };
    try {
      const task = h.run({ action: "submit" });
      await until(() => h.phases.includes("human-verification-submit"));
      assert.equal(h.clicks(), 0);
      const response = h.w.document.querySelector("textarea");
      if (scenario === "disabled") enabled = false;
      if (scenario === "paused") h.invalidate();
      if (scenario === "manual submit")
        h.w.document.querySelector("#next").click();
      response.value = "synthetic-response";
      response.dispatchEvent(new h.w.Event("input", { bubbles: true }));
      await task;
      const expected = ["verified", "manual submit"].includes(scenario) ? 1 : 0;
      assert.equal(h.clicks(), expected);
      if (scenario === "verified") {
        assert.equal(h.phases.at(-1), "submitting");
        assert.equal(await h.run({ action: "submit" }), true);
        assert.equal(h.clicks(), 1);
        assert.equal(h.requests.length, 0);
      }
      if (scenario === "disabled")
        assert.equal(h.phases.at(-1), "ready-submit");
    } finally {
      h.close();
    }
  });
}
