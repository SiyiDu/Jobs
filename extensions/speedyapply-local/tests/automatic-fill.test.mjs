import { installFormTransport } from "./helpers/question-types.mjs";
import { confirmedAnswer, confirmedDraft } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["control-config"], {
  start: ["initializeAiReview"],
  doubles: {
    "review-presenter": ["JobsReviewPresenter"],
    "submission-guard": ["JobsSubmissionGuard"],
    "control-config": ["JobsControlConfig"],
    "answer-memory": ["JobsAnswerMemory"],
    "draft-review": ["createDraftReview"],
  },
});

function setup(
  html,
  answer,
  {
    realMemory = false,
    listeners = null,
    url = "https://jobs.ashbyhq.com/test/role/application",
  } = {},
) {
  const dom = new JSDOM(
    "<form>" + html + '</form><button id="submit">Submit</button>',
    {
      url,
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    profile = { profileName: "Intern", employmentData: { sponsorship: false } },
    events = [],
    saved = [],
    storage = new Set();
  let calls = 0,
    clicks = 0,
    bound = profile;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  if (!realMemory)
    w.JobsAnswerMemory = {
      remember: (q, n, options) => saved.push([q, n, options]),
      confirmReview: () => {},
    };
  w.chrome = {
    storage: {
      onChanged: {
        addListener: (fn) => storage.add(fn),
        removeListener: (fn) => storage.delete(fn),
      },
    },
    runtime: {
      // Opt-in: side-panel and console commands reach the page's listeners.
      ...(listeners
        ? {
            id: "extension-fixture",
            onMessage: { addListener: (fn) => listeners.push(fn) },
          }
        : {}),
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return {
            data: {
              id: "intern",
              tabId: 1,
              profile: {
                employmentData: bound.employmentData,
                profileName: bound.profileName,
                ...(bound.jobData ? { jobData: bound.jobData } : {}),
              },
            },
          };
        calls++;
        return { data: { answers: await answer(message, w) } };
      },
    },
  };
  // Single-step tests use immediate review. The cross-step case connects its own journal.
  w.createDraftReview = undefined;
  mountReviewPanel(w);
  installFormTransport(w);
  w.eval(pageSource);
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });

  w.document.querySelector("#submit").onclick = () => clicks++;
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("form"),
      profile,
      selector: "#submit",
      action: "submit",
      autoConfirm: false,
      ...options,
    });
  return {
    w,
    run,
    profile,
    events,
    saved,
    calls: () => calls,
    clicks: () => clicks,
    setProfile: (value) => {
      bound = value;
      for (const fn of storage)
        fn(
          { profile_1: { newValue: { id: "intern", profile: bound } } },
          "session",
        );
    },
    close: () => w.close(),
  };
}
const reply = (field, value) =>
  ["text", "textarea"].includes(field.type)
    ? confirmedDraft(field, value)
    : confirmedAnswer(field, {
        fieldId: field.fieldId,
        kind: "answer",
        value,
        source: "ai",
      });

test("identical inputs share one fill only for the same posting", async (t) => {
  const h = setup('<input name="city" value="Boston">', async () => [], {
    url: "https://fixture.eightfold.ai/careers/apply?pid=123",
  });
  t.after(() => h.close());
  const fills = [];
  const pass = () =>
    h.run({
      action: "fill",
      fill: () => {
        fills.push(h.w.location.search);
      },
    });
  await pass();
  await pass();
  h.w.history.replaceState({}, "", "?pid=456");
  await pass();
  await pass();
  assert.deepEqual(fills, ["?pid=123", "?pid=456"]);
  assert.equal(h.clicks(), 0);
});

test("resume parsing cannot overwrite an edit made while awaiting review", async () => {
  const h = setup(
    '<label>Current company<input name="org"></label><label>Team<select required><option value="">Choose</option><option value="Platform">Platform</option></select></label>',
    async ({ fields }) => fields.map((field) => reply(field, "Platform")),
  );
  try {
    h.profile.jobData = [{ company: "Former Labs", currentlyWorkHere: false }];
    const input = h.w.document.querySelector('[name="org"]');
    await h.run({
      action: "fill",
      stopBefore: "submit",
      fill: (_current, captureResumePrefill) =>
        captureResumePrefill(() => ({})),
    });
    assert.equal(h.w.JobsAIReview.pending(), true);
    input.value = "Former Labs";
    await h.w.JobsAIReview.confirm();
    assert.equal(input.value, "Former Labs");
  } finally {
    h.close();
  }
});

test("a specific employer cannot inherit general employment status", async () => {
  const h = setup(
    '<label>Are you currently employed by Example Labs?<select required><option value="">Choose</option><option>Yes</option><option>No</option></select></label>',
    async ({ fields }) => fields.map((field) => reply(field, "No")),
  );
  try {
    h.profile.jobData = [
      { company: "Another Company", currentlyWorkHere: true },
    ];
    await h.run({
      action: "fill",
      resolveAnswers: h.w.JobsAnswerResolver.resolve,
    });
    assert.equal(h.calls(), 1);
    assert.equal(h.w.document.querySelector("select").value, "No");
  } finally {
    h.close();
  }
});

for (const [code, phase] of [
  ["submission_pending", "submission-unconfirmed"],
  ["submission_confirmed", "previously-confirmed"],
])
  test(`a complete form retains the server submission stop through passive updates: ${code}`, async () => {
    const h = setup(
      '<label>Name<input required value="Example"></label>',
      async () => [],
    );
    try {
      const phases = [];
      h.w.JobsSubmissionGuard = {
        allowed: () => true,
        guard: (fn) => fn,
        verify: () => {},
        beforeNavigate: async () => {
          throw Object.assign(Error("Existing submission"), { code });
        },
      };
      const wrapped = h.w.JobsAutomatic.observe({
        setMessage: (value) => phases.push(value),
        getProfile: async () => h.profile,
      });
      await h.run({ setMessage: wrapped.setMessage });
      assert.equal(phases.at(-1), phase);
      const stoppedAt = phases.length;
      h.w.document
        .querySelector("input")
        .dispatchEvent(new h.w.Event("input", { bubbles: true }));
      wrapped.setMessage("page-complete");
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert.equal(phases.at(-1), phase);
      assert(!phases.slice(stoppedAt).includes("page-complete"));
      assert.equal(h.clicks(), 0);
      assert.equal(h.calls(), 0);
      assert(!h.events.some(([type]) => type === "auto_navigation_attempt"));
      wrapped.setMessage("confirmed");
      assert.equal(phases.at(-1), "confirmed");
    } finally {
      h.close();
    }
  });

test("queue navigation journal is awaited inside readiness and a changed field cannot cross it", async () => {
  const h = setup(
    '<label>Name<input required value="Ready"></label>',
    async () => [],
  );
  let release,
    started = false,
    after = 0;
  h.w.JobsSubmissionGuard = {
    allowed: () => true,
    guard: (fn) => fn,
    verify: async () => {},
    beforeNavigate: async () => {
      started = true;
      await new Promise((resolve) => (release = resolve));
    },
    afterNavigate: () => after++,
  };
  try {
    const attempt = h.run();
    for (let i = 0; i < 100 && !started; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert(started);
    assert.equal(h.clicks(), 0);
    h.w.document.querySelector("input").value = "";
    release();
    assert.equal(await attempt, false);
    assert.equal(h.clicks(), 0);
    assert.equal(after, 0);
  } finally {
    h.close();
  }
});

test("a posting receipt cancels a detached form's in-flight answers and prevents a new review", async () => {
  let entered, release;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = setup(
    "<label>Motivation<textarea required></textarea></label>",
    async ({ fields }) => {
      entered();
      await gate;
      return fields.map((field) => reply(field, "Late answer"));
    },
  );
  try {
    const task = h.run();
    await ready;
    const form = h.w.document.querySelector("form");
    form.remove();
    h.w.pageSessionState.receiptJob = {
      phase: "already-applied",
      url: h.w.location.href,
    };
    h.w.JobsAutomatic.cancelPage();
    release();
    assert.equal(await task, false);
    assert.equal(form.querySelector("textarea").value, "");
    const phases = [];
    assert.equal(
      await h.run({ setMessage: (phase) => phases.push(phase) }),
      false,
    );
    assert.deepEqual(phases, ["already-applied"]);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    release();
    h.close();
  }
});

test("a changed Profile or manual value during Luna prevents stale answers and submission", async () => {
  for (const changeProfile of [true, false]) {
    let h, manual;
    h = setup("<label>Major*<input required></label>", async (message) => {
      if (changeProfile)
        h.setProfile({
          profileName: "Newgrad",
          employmentData: { sponsorship: true },
        });
      else {
        const input = h.w.document.querySelector("input");
        manual({ isTrusted: true, target: input });
        input.value = "Manual correction";
      }
      return [reply(message.fields[0], "Stale answer")];
    });
    const add = h.w.document.addEventListener.bind(h.w.document);
    h.w.document.addEventListener = (type, handler, ...rest) => {
      if (type === "keydown") manual = handler;
      return add(type, handler, ...rest);
    };
    try {
      assert.equal(await h.run(), false);
      assert.equal(h.clicks(), 0);
      assert.notEqual(
        h.w.document.querySelector("input").value,
        "Stale answer",
      );
    } finally {
      h.close();
    }
  }
});

test("以后所有公司都这样答 in the card saves the page answer for every company once confirmed; withdrawing it restores the card", async () => {
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "AI draft")),
  );
  const discarded = [],
    restored = [],
    held = { question: "Motivation", learn: true, via: "suggestion" };
  h.w.JobsAnswerMemory.discardReview = (nodes) => discarded.push(...nodes);
  h.w.JobsAnswerMemory.peekReview = () => held;
  h.w.JobsAnswerMemory.restoreReview = (node, item) =>
    restored.push([node, item]);
  try {
    await h.run();
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot,
      text = h.w.document.querySelector("textarea"),
      choice = () => shadow.querySelector(".scope-choice button"),
      settle = () => new Promise((resolve) => setTimeout(resolve, 0)),
      toggle = async (pressed) => {
        choice().onclick({ isTrusted: true });
        assert.equal(choice().getAttribute("aria-pressed"), String(pressed));
        await settle();
        await settle();
      },
      chosen = () =>
        h.saved
          .filter(([, node, options]) => node === text && options.via)
          .map(([, , options]) => options.scope);
    assert.equal(choice().getAttribute("aria-pressed"), "false");
    const source = () => shadow.querySelector(".source")?.textContent;
    const before = source();
    await toggle(true);
    assert.equal(text.value, "AI draft", "the page answer is kept");
    assert.deepEqual(chosen(), ["global"]);
    // The scope alone never accepts the AI answer: it is still to confirm.
    assert.equal(source(), before);
    await toggle(false);
    // Withdrawing restores the entry the card held before the choice.
    assert.deepEqual(restored, [[text, held]]);
    assert.deepEqual(discarded, []);
    assert.equal(source(), before, "still the AI's answer to confirm");
    // An answer the person wrote in the card keeps its ordinary scope.
    const input = shadow.querySelector(".editor textarea");
    input.value = "My own words";
    input.oninput();
    await toggle(true);
    assert.equal(text.value, "My own words");
    await toggle(false);
    assert.deepEqual(chosen(), ["global", "global", undefined]);
    assert.equal(restored.length, 1);
  } finally {
    h.close();
  }
});

test("confirmation hands required gaps back without learning; changed Profile cannot confirm", async () => {
  for (const scenario of ["manual", "gap", "profile"]) {
    const h = setup(
      "<label>Answer<input required></label>" +
        (scenario === "gap" ? "<label>Unknown<input required></label>" : ""),
      async (message) =>
        message.fields.map((f, i) =>
          i
            ? confirmedAnswer(f, {
                fieldId: f.fieldId,
                state: "needs_input",
                value: null,
              })
            : reply(f, "Draft"),
        ),
      { realMemory: true },
    );
    const learned = [];

    h.w.JobsAnswerMemory.start(h.w.document, true, (rows) =>
      learned.push(...rows),
    );
    try {
      await h.run({ action: scenario === "manual" ? "fill" : "submit" });
      if (scenario === "profile")
        h.setProfile({
          profileName: "Newgrad",
          employmentData: { sponsorship: true },
        });
      assert.equal(await h.w.JobsAIReview.confirm(), scenario !== "profile");
      assert.equal(h.clicks(), 0);
      assert.equal(learned.length, scenario === "manual" ? 1 : 0);
      assert.equal(h.w.JobsAIReview.pending(), scenario === "profile");
      if (scenario === "gap") {
        h.w.document.querySelector("#submit").click();
        assert.equal(
          h.clicks(),
          1,
          "incomplete confirmation hands native controls back to the operator",
        );
      }
    } finally {
      h.close();
    }
  }
});

for (const order of ["before", "after"])
  test(`an optional field becomes required ${order} its blank reply is processed`, async () => {
    const required = [];
    const contact = '<label>Contact name<input id="contact"></label>';
    const choice =
      '<label>Contact requested<select required><option value="">Choose</option><option value="yes">Yes</option></select></label>';
    const h = setup(
      order === "before" ? choice + contact : contact + choice,
      async ({ fields }) =>
        fields.map((field) => {
          if (field.question === "Contact name") required.push(field.required);
          return confirmedAnswer(field, {
            fieldId: field.fieldId,
            kind: field.type === "text" ? "unknown" : "answer",
            value: field.type === "text" ? null : "yes",
            source: "ai",
          });
        }),
    );
    try {
      const input = h.w.document.getElementById("contact");
      h.w.document.querySelector("select").onchange = () => {
        input.required = true;
      };
      assert.equal(await h.run({ action: "next", autoConfirm: true }), false);
      assert.deepEqual(required, [false, true]);
      assert.equal(input.getAttribute("data-jobs-ai-review"), "needs-input");
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("verified subjective drafts cross a Next step and appear once before manual submission", async () => {
  const { createDraftReview } = await import("../src/custom/draft-review.js");
  const { createDraftChecklist } =
    await import("../src/custom/draft-checklist.js");
  const { updateDraftJournal, approveDraftJournal } =
    await import("../src/custom/draft-journal.js");
  const { bindAnswerEvidence } = await import("../src/custom/answer-proof.js");
  let journal = updateDraftJournal(null, []);
  const connect = (h) => {
    h.w.createDraftReview = (root, reader, surface, current) =>
      createDraftReview(
        root,
        reader,
        surface,
        current,
        createDraftChecklist(root, reader, async (action, data) => {
          if (action === "put")
            journal = updateDraftJournal(journal, data.items);
          if (action === "approve")
            journal = approveDraftJournal(journal, data.revision);
          return journal;
        }),
      );
  };
  const h = setup(
    "<label>Why this role?<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        bindAnswerEvidence(
          {
            ...reply(field, "I would like to work on reliable systems."),
            decision: "draft",
            needsConfirmation: true,
            binding: {
              profileId: "fixture",
              profileVersion: "v1",
              field,
              value: "I would like to work on reliable systems.",
              id: "c".repeat(24),
              paths: [],
            },
          },
          field,
          { id: "fixture", lastSync: "v1" },
        ),
      ),
  );
  connect(h);
  try {
    h.w.document.querySelector("#submit").textContent = "Next";
    assert.equal(await h.run({ action: "next", autoConfirm: true }), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 1);
    assert.equal(
      h.saved.length,
      0,
      "generated drafts never become learned person facts",
    );
    assert.equal(journal.items.length, 1);
    const final = setup("<h2>Review</h2>", async () => []);
    connect(final);
    try {
      assert.equal(
        await final.run({ action: "fill", review: true, autoConfirm: true }),
        false,
      );
      assert.equal(final.w.JobsAIReview.pending(), true);
      assert.equal(final.clicks(), 0);
      assert.equal(await final.w.JobsAIReview.confirm(), true);
      assert.equal(journal.approved, journal.revision);
      assert.equal(
        final.clicks(),
        0,
        "manual submission setting remains authoritative",
      );
    } finally {
      final.close();
    }
  } finally {
    h.close();
  }
});

// The operator's trusted edits, delivered the way the page delivers them: to
// the run's own document listener (JSDOM cannot dispatch trusted events).
function operatorInput(h) {
  const handlers = [];
  const add = h.w.document.addEventListener.bind(h.w.document);
  h.w.document.addEventListener = (type, handler, ...rest) => {
    if (handler.name === "changed") handlers.push([type, handler]);
    return add(type, handler, ...rest);
  };
  return (target, type = "pointerdown", trusted = true) => {
    for (const [kind, handler] of handlers)
      if (kind === type)
        handler({ isTrusted: trusted, type, target, key: "y" });
  };
}
// Ledger outcomes come from the page realm; compare their values.
const outcomeOf = (h, node) =>
  JSON.parse(JSON.stringify(h.w.fieldDecision(node)));
const choice = (name) =>
  `<label>${name}*<select required><option value="">Select</option><option value="x">X</option><option value="y">Y</option></select></label>`;
const profileAnswers = (message) =>
  message.fields.map((field) =>
    confirmedAnswer(field, { ...reply(field, "x"), source: "profile" }),
  );

test("a field cleared while AI is pending stays empty; an untrusted input changes nothing", async () => {
  let edit;
  const h = setup(choice("Major") + choice("Minor"), async (message, w) => {
    const [major, minor] = w.document.querySelectorAll("select");
    edit(major, "pointerdown", false);
    edit(minor, "keydown");
    minor.value = "";
    return profileAnswers(message);
  });
  edit = operatorInput(h);
  try {
    assert.equal(await h.run(), false);
    const [major, minor] = h.w.document.querySelectorAll("select");
    assert.deepEqual([major.value, minor.value], ["x", ""]);
    assert.equal(outcomeOf(h, major).taken, undefined);
    assert.equal(outcomeOf(h, minor).taken, true);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("the page refuses a console confirmation whose next step changed, and a keyboard confirmation of a submit", async () => {
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "AI draft")),
    { listeners },
  );
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  try {
    await h.run();
    const state = h.w.JobsAIReview.remoteState(
      h.w.document.querySelector("form"),
    );
    // The console showed "fill" while the page's next step submits.
    const stale = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "fill" },
    });
    assert.match(stale.error, /下一步/);
    const keyed = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "submit", keyboard: true },
    });
    assert.match(keyed.error, /鼠标/);
    assert.equal(h.clicks(), 0, "nothing was submitted");
    assert.equal(h.w.JobsAIReview.pending(), true);
  } finally {
    h.close();
  }
});

test("a submit adopted while a fill confirmation is processed is shown for its own pointer confirmation, not clicked", async () => {
  // Regression: the step was checked only when the confirmation arrived; a
  // submit the run adopted during approve was then clicked.
  const listeners = [];
  const h = setup(
    '<label>Previously employed here?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          kind: "answer",
          value: "N",
          source: "ai",
        }),
      ),
    { listeners },
  );
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  const form = () => h.w.document.querySelector("form");
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  try {
    await h.run({ action: "fill", review: true });
    const state = h.w.JobsAIReview.remoteState(form());
    assert.equal(state.action, "fill");
    // The adapter's own run attaches a submit while approve records answers.
    h.w.JobsAnswerMemory.confirmReview = () => {
      h.w.JobsAnswerMemory.confirmReview = () => {};
      void h.run({ action: "submit" });
    };
    const keyed = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "fill", keyboard: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(keyed.error, /鼠标/);
    assert.equal(h.clicks(), 0, "nothing was submitted");
    const again = h.w.JobsAIReview.remoteState(form());
    assert.equal(again.action, "submit", "the submit step is shown");
    // The review the person confirmed stays, now for the submit, and says
    // why it waits (side panel and page card show its status).
    assert.equal(again.id, state.id);
    assert.equal(shown.action, "submit");
    assert.match(shown.status, /下一步会提交申请/);
    // Only its own pointer confirmation submits.
    const submitted = await command({
      id: again.id,
      action: "confirm",
      payload: { action: "submit" },
    });
    assert.equal(submitted.ok, true);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("a committed answer reveals the next question and the last choice advances exactly once", async (t) => {
  const h = setup(
    "<label>Project detail<textarea required></textarea></label>" +
      choice("Preference"),
    async ({ fields }) =>
      fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
          source: "unknown",
        }),
      ),
  );
  t.after(h.close);
  const doc = h.w.document,
    form = doc.querySelector("form"),
    text = form.querySelector("textarea"),
    select = form.querySelector("select");
  const listen = form.addEventListener.bind(form);
  const handlers = {};
  form.addEventListener = (type, fn, ...options) => {
    if (fn.name === "listen") handlers[type] = fn;
    listen(type, fn, ...options);
  };
  const event = (type) =>
    handlers[type]({ type, isTrusted: true, composedPath: () => [text] });
  let scrolls = 0;
  select.getClientRects = () => [{}];
  select.scrollIntoView = () => scrolls++;
  await h.run({ autoConfirm: true });
  text.focus();
  text.value = "partial";
  event("input");
  await Promise.resolve();
  assert.equal(scrolls, 0);
  text.value = "complete";
  text.blur();
  event("focusout");
  await Promise.resolve();
  assert.equal(scrolls, 1);
  assert.equal(h.clicks(), 0);
  const shadow = doc.querySelector("#jobs-ai-review").shadowRoot;
  assert.equal(shadow.querySelector("#confirm").hidden, true);
  shadow
    .querySelector('[data-group="pending"] .choice')
    .onclick({ isTrusted: true });
  for (let i = 0; i < 150 && !h.clicks(); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.clicks(), 1, JSON.stringify(h.events.map((e) => e[0])));
  assert.equal(h.w.JobsAIReview.pending(), false);
});

test("only the last validated answer notifies its originating review surface", async (t) => {
  const listeners = [],
    notices = [];
  const h = setup(
    choice("First preference") + choice("Second preference"),
    async ({ fields }) =>
      fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
          source: "unknown",
        }),
      ),
    { listeners },
  );
  t.after(h.close);
  const runtime = h.w.chrome.runtime,
    send = runtime.sendMessage;
  runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:review-advanced") return send(message);
    assert.equal(h.clicks(), 1);
    notices.push(structuredClone(message));
  };
  await h.run({ autoConfirm: true });
  const form = h.w.document.querySelector("form");
  const answer = async (index, switchId) => {
    const review = h.w.JobsAIReview.remoteState(form);
    const { itemId, version } = review.items[index];
    const result = await new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          {
            type: "jobs:review-command",
            id: review.id,
            action: "answer",
            itemId,
            payload: {
              version,
              value: "x",
              continueAction: review.action,
              switchId,
            },
          },
          { id: runtime.id },
          resolve,
        );
    });
    assert.equal(result.ok, true, result.error);
    return review.id;
  };
  await answer(0, "first");
  assert.deepEqual(notices, []);
  const id = await answer(1, "last");
  for (let i = 0; i < 100 && !notices.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(notices, [
    { type: "jobs:review-advanced", id, switchId: "last" },
  ]);
});

test("a required Workday follow-up is filled while review still waits for confirmation", async (t) => {
  const requested = [];
  const h = setup(
    '<div id="conditional">' + choice("Requires relocation?") + "</div>",
    async ({ fields }) =>
      fields.map((field) => {
        requested.push(field.question);
        return confirmedAnswer(
          field,
          field.question.includes("Relocation support")
            ? {
                fieldId: field.fieldId,
                kind: "answer",
                value: "y",
                source: "ai",
              }
            : {
                fieldId: field.fieldId,
                state: "needs_input",
                value: null,
                source: "unknown",
              },
        );
      }),
    {
      url: "https://example.wd1.myworkdayjobs.com/en-US/External/job/test/apply",
    },
  );
  t.after(h.close);
  const doc = h.w.document;
  const form = doc.querySelector("form");
  await h.run({ action: "next" });
  const shadow = doc.querySelector("#jobs-ai-review").shadowRoot;
  shadow
    .querySelector('[data-group="pending"] .choice')
    .onclick({ isTrusted: true });
  const parentCommitted = () =>
    h.events.some(([event]) => event === "auto_review_user_answer");
  for (let i = 0; i < 150 && !parentCommitted(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(parentCommitted(), true);
  assert.equal(form.querySelector("select").value, "x");
  // Workday may mount the question in a sibling group after the write settles.
  form.insertAdjacentHTML(
    "beforeend",
    choice("Relocation support?") + "<label>Optional comments<input></label>",
  );
  const [, followup] = form.querySelectorAll("select");
  for (let i = 0; i < 150 && followup.value !== "y"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(followup.value, "y");
  assert.equal(
    requested.filter((q) => q.includes("Relocation support")).length,
    1,
  );
  assert.equal(form.querySelector("input").value, "");
  assert.equal(
    requested.some((q) => q.includes("Optional comments")),
    false,
  );
  assert.equal(h.clicks(), 0);
  assert.equal(h.w.JobsAIReview.pending(), true);
});

test("a passive required-field scan preserves an unconfirmed resume upload", async () => {
  const h = setup("<label>Later field<input required></label>", async () => []);
  try {
    const phases = [];
    const wrapped = h.w.JobsAutomatic.observe({
      setMessage: (value) => phases.push(value),
      getProfile: async () => h.profile,
    });
    await h.run({
      setMessage: wrapped.setMessage,
      fill: async () => ({
        hold: "resume_upload_unconfirmed",
        waitForAttachment: true,
      }),
    });
    assert.equal(phases.at(-1), "resume-save-unconfirmed");
    h.w.document
      .querySelector("form")
      .append(h.w.document.createElement("div"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(phases.at(-1), "resume-save-unconfirmed");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});
