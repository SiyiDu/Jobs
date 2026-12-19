import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { resolverWith } from "./helpers/answer-resolver.mjs";
const code = await readCustomModules([
  "option-match",
  "profile-answers",
  "dom-wait",
  "control-fields",
  "workday-controls",
  "review-presenter",
  "ai-review",
  "answer-memory",
  "operation-context",
  "automatic-fill",
]);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("Flow did not reach expected state");
}
function setup(html = "<label>Answer<input required></label>", resolveAnswers) {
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
    learned = [],
    metadata = [],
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
  code.forEach((source) => w.eval(source));
  mountReviewPanel(w);
  w.pageFacts = {
    ...w.pageFacts,
    root: () => w.document.querySelector("main"),
  };
  w.JobsAnswerMemory.start(w.document, true, (rows) => {
    learned.push(...rows);
    return { ok: true };
  });
  w.document.querySelector("#next").onclick = () => clicks++;
  const wrapped = w.JobsAutomatic.observe({
    getProfile: async () => profile,
    setMessage: (phase, extra) => {
      phases.push(phase);
      metadata.push(extra);
    },
    ctx: { onInvalidated: (fn) => (invalidate = fn) },
  });
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("section"),
      profile,
      action: "next",
      selector: "#next",
      setMessage: wrapped.setMessage,
      ...(resolveAnswers ? { resolveAnswers } : {}),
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
    profile,
    phases,
    requests,
    learned,
    wrapped,
    metadata,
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

test("passive status watching batches mutation bursts and cancels queued scans on release", async () => {
  const h = setup(
    '<label>Answer<input required value="Known"></label><span id="validation">Ready</span>',
  );
  try {
    h.wrapped.setMessage("complete-manually");
    const api = h.w.JobsControlFields;
    const before = api.scans();
    for (let i = 0; i < 40; i++) {
      h.w.document.getElementById("validation").className = "state-" + i;
      await Promise.resolve();
    }
    const input = h.w.document.querySelector("input");
    input.value = "";
    input.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    await until(() => h.phases.at(-1) === "complete-required");
    assert(
      api.scans() - before <= 2,
      `passive observer performed ${api.scans() - before} scans`,
    );
    assert.equal(h.clicks(), 0);
    h.w.document.getElementById("validation").className = "queued";
    await Promise.resolve();
    const released = api.scans();
    h.invalidate();
    await delay(150);
    assert.equal(api.scans(), released);
  } finally {
    h.close();
  }
});

test("the run answers from the resolver before considering AI", async () => {
  let resolved = 0;
  const h = setup(undefined, async (fields) => {
    resolved++;
    assert.equal(fields.length, 1);
    return [{ index: 0, answer: "Saved answer" }];
  });
  try {
    assert.equal(await h.run(), true);
    assert.equal(resolved, 1);
    assert.equal(h.requests.length, 0);
    assert.equal(h.w.document.querySelector("input").value, "Saved answer");
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("a stopped page republishes changed blockers even when another required gap keeps its phase unchanged", async () => {
  const h = setup(
    '<label>First<input aria-required="true"></label><label>Second<input aria-required="true"></label>',
  );
  try {
    await h.wrapped.getProfile();
    h.wrapped.setMessage("complete-required");
    const before = h.phases.length;
    const first = h.w.document.querySelector("input");
    first.value = "Synthetic completed answer";
    first.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    await until(() => h.phases.length > before);
    assert.equal(h.phases.at(-1), "complete-required");
    assert.equal(h.requests.length, 0);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("Upbound Degree selects the explicit Profile degree without an AI request or confirmation", async () => {
  const h = setup(
    '<div data-automation-id="formField-degree"><label for="degree">Degree*</label><button id="degree" name="degree" aria-haspopup="listbox" aria-label="Degree Select One Required">Select One</button></div>',
  );
  try {
    h.profile.educationData = [
      { degree: "Bachelor of Arts", fieldOfStudy: "Physics" },
    ];
    h.w.eval(resolverWith("[]"));
    const button = h.w.document.getElementById("degree");
    const close = () => {
      h.w.document.getElementById("degree-options")?.remove();
      button.removeAttribute("aria-expanded");
    };
    button.onclick = () => {
      close();
      button.setAttribute("aria-controls", "degree-options");
      button.setAttribute("aria-expanded", "true");
      const list = h.w.document.createElement("ul");
      list.id = "degree-options";
      list.setAttribute("role", "listbox");
      for (const label of [
        "Bachelor of Science (B.S)",
        "Bachelor of Arts (B.A)",
      ]) {
        const option = h.w.document.createElement("li");
        option.setAttribute("role", "option");
        option.textContent = label;
        option.onclick = () => {
          button.textContent = label;
          button.setAttribute("aria-label", "Degree " + label + " Required");
          close();
        };
        list.append(option);
      }
      h.w.document.body.append(list);
    };
    button.onkeydown = (e) => {
      if (e.key === "Escape") close();
    };
    assert.equal(
      await h.run({ resolveAnswers: h.w.JobsAnswerResolver.resolve }),
      true,
    );
    assert.equal(button.textContent, "Bachelor of Arts (B.A)");
    assert.equal(h.requests.length, 0);
    assert.equal(h.w.document.querySelector("#jobs-ai-review"), null);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("valid answers auto-confirm independently of retired confirmation flags", async () => {
  for (const flag of [false, true, undefined, "false"]) {
    const h = setup(
      '<label>Known answer<input required></label><label>Experience<select required><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>',
    );
    try {
      const task = h.run();
      await until(() => h.requests.length === 1);
      h.reply(0, (field) => ({
        ...confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "answer",
          value: field.type === "text" ? "Known" : "no",
          source: "profile",
          needsConfirmation: false,
        }),
        ...(field.type === "text"
          ? { needsConfirmation: false }
          : { needsConfirmation: flag }),
      }));
      assert.equal(await task, true);
      assert.equal(h.clicks(), 1);
      assert.equal(h.w.document.querySelector("select").value, "no");
      assert.equal(h.requests.length, 1);
      assert.equal(h.learned.length, 0);
    } finally {
      h.close();
    }
  }
});

test("temporary empty renders before supplementation do not request AI or prevent continuation", async () => {
  for (const initiallyEmpty of [false, true]) {
    const h = setup(
      `<label>Answer<input required value="${initiallyEmpty ? "" : "Ready"}"></label>`,
    );
    try {
      const field = h.w.document.querySelector("input"),
        task = h.run();
      if (!initiallyEmpty) {
        await delay(50);
        field.value = "";
      }
      await delay(80);
      field.value = "Ready";
      assert.equal(await task, true);
      assert.equal(h.requests.length, 0);
      assert.equal(h.clicks(), 1);
      assert.equal(h.phases.at(-1), "awaiting-transition");
    } finally {
      h.close();
    }
  }
});

test("navigation authorization cannot strand a completed step when the site changes after settling", async () => {
  for (const mode of ["gap", "busy", "replacement", "button"]) {
    const h = setup('<label>Answer<input required value="Ready"></label>');
    try {
      let authorizations = 0;
      h.w.JobsSubmissionGuard = {
        guard: (fn) => fn,
        allowed: () => true,
        verify: async () => {},
        clickNavigate: (action, button) => h.w.JobsPageActions.click(button),
        beforeNavigate: async () => {
          if (++authorizations === 1) {
            const field = h.w.document.querySelector("input"),
              root = field.parentElement;
            if (mode === "gap") {
              field.value = "";
              setTimeout(() => {
                field.value = "Ready";
                field.dispatchEvent(new h.w.Event("change", { bubbles: true }));
              }, 31);
            }
            if (mode === "busy") {
              root.setAttribute("aria-busy", "true");
              setTimeout(() => root.removeAttribute("aria-busy"), 31);
            }
            if (mode === "replacement") field.replaceWith(field.cloneNode());
            if (mode === "button") {
              const button = h.w.document.querySelector("#next");
              button.disabled = true;
              setTimeout(() => {
                button.disabled = false;
              }, 31);
            }
          }
        },
      };
      assert.equal(await h.run(), true, mode);
      assert(authorizations > 0, "the late mutation actually ran");
      assert.equal(h.clicks(), 1, mode);
      assert.equal(h.requests.length, 0, mode);
      assert.equal(h.phases.at(-1), "awaiting-transition", mode);
      assert(!h.phases.includes("complete-required"), mode);
      await h.run();
      assert.equal(
        h.clicks(),
        1,
        "rechecking readiness must not create a second navigation",
      );
    } finally {
      h.close();
    }
  }
});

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

test("site-filled or rebuilt controls during AI retain their value and continue once without review", async () => {
  for (const rebuild of [false, true]) {
    const h = setup();
    try {
      const task = h.run();
      await until(() => h.requests.length === 1);
      let field = h.w.document.querySelector("input");
      if (rebuild) {
        const replacement = field.cloneNode();
        field.replaceWith(replacement);
        field = replacement;
      }
      field.value = "Original adapter answer";
      field.dispatchEvent(new h.w.Event("change", { bubbles: true }));
      h.reply();
      assert.equal(await task, true);
      assert.equal(field.value, "Original adapter answer");
      assert.equal(h.clicks(), 1);
      assert.equal(h.requests.length, 1);
      assert.equal(h.w.JobsAIReview.pending(), false);
      assert.equal(h.learned.length, 0);
      assert.equal(h.phases.at(-1), "awaiting-transition");
    } finally {
      h.close();
    }
  }
});

test("a site-filled field with real validation errors does not continue after discarding AI", async () => {
  const h = setup();
  try {
    const task = h.run();
    await until(() => h.requests.length === 1);
    const field = h.w.document.querySelector("input");
    field.value = "Rejected answer";
    field.setAttribute("aria-invalid", "true");
    h.reply();
    assert.equal(await task, false);
    assert.equal(h.clicks(), 0);
    assert.equal(h.phases.at(-1), "complete-required");
  } finally {
    h.close();
  }
});

test("an empty replacement control gets a fresh request and never receives an obsolete answer", async () => {
  const h = setup();
  try {
    const task = h.run();
    await until(() => h.requests.length === 1);
    const field = h.w.document.querySelector("input"),
      replacement = field.cloneNode();
    field.replaceWith(replacement);
    h.reply();
    await until(() => h.requests.length === 2);
    assert.equal(replacement.value, "");
    assert.equal(h.clicks(), 0);
    h.reply(1);
    assert.equal(await task, true);
    assert.equal(h.clicks(), 1);
    assert.equal(replacement.value, "Answer");
  } finally {
    h.close();
  }
});

test("late adapter errors cannot override AI or start a second parent-form request", async () => {
  const h = setup();
  try {
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.wrapped.setMessage("complete-manually");
    h.wrapped.setMessage("page-complete");
    await delay(20);
    assert.equal(h.phases.at(-1), "ai-thinking");
    assert.equal(h.requests.length, 1);
    const duplicate = h.w.JobsAutomatic.advance({
      root: h.w.document.querySelector("main"),
      profile: h.profile,
      action: "fill",
      setMessage: h.wrapped.setMessage,
    });
    assert.equal(duplicate, task);
    h.reply();
    assert.equal(await task, true);
    assert.deepEqual(h.phases, [
      "in-progress",
      "ai-thinking",
      "ai-filling",
      "checking",
      "awaiting-transition",
    ]);
    assert.equal(h.clicks(), 1);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.w.document.querySelector("#jobs-ai-review"), null);
    h.w.JobsAnswerMemory.flush();
    assert.equal(h.learned.length, 0);
    h.wrapped.setMessage("complete-required");
    assert.equal(h.phases.at(-1), "awaiting-transition");
    await h.run();
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("unknown personal answer stops once and remains blank for user input", async () => {
  const h = setup();
  try {
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.reply(0, (field) =>
      confirmedAnswer(field, {
        fieldId: field.fieldId,
        state: "needs_input",
        value: null,
      }),
    );
    await task;
    assert.equal(h.phases.at(-1), "ai-review");
    assert.equal(h.clicks(), 0);
    assert.equal(h.w.document.querySelector("input").value, "");
    assert(h.w.document.querySelector("#jobs-ai-review"));
    h.wrapped.setMessage("complete-manually");
    assert.equal(h.phases.at(-1), "ai-review");
    const field = h.w.document.querySelector("input");
    field.value = "User answer";
    field.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await h.w.JobsAIReview.confirm();
    assert.equal(h.clicks(), 1);
    assert.equal(h.requests.length, 1);
  } finally {
    h.close();
  }
});

test("optional explicit omissions auto-confirm without a popup or remembered empty value", async () => {
  const h = setup(
    "<label>Answer<input required></label><label>Optional detail<input></label>",
  );
  try {
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.reply(0, (field) =>
      confirmedAnswer(field, {
        fieldId: field.fieldId,
        state: "answer",
        value: field.required ? "Answer" : "",
        source: "profile",
        needsConfirmation: false,
        reason: "Not applicable",
      }),
    );
    assert.equal(await task, true);
    assert.equal(h.clicks(), 1);
    assert.equal(h.learned.length, 0);
    assert.equal(h.w.document.querySelector("#jobs-ai-review"), null);
  } finally {
    h.close();
  }
});

test("late validation prevents automatic confirmation and never clicks Next", async () => {
  const h = setup();
  try {
    h.w.document
      .querySelector("input")
      .addEventListener("change", () =>
        setTimeout(
          () =>
            h.w.document
              .querySelector("input")
              .setAttribute("aria-invalid", "true"),
          15,
        ),
      );
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.reply();
    assert.equal(await task, false);
    assert.equal(h.clicks(), 0);
    assert.equal(h.learned.length, 0);
    assert.equal(h.phases.at(-1), "ai-review");
    assert(h.w.document.querySelector("#jobs-ai-review"));
  } finally {
    h.close();
  }
});

test("invalidated runs cannot publish failures into a new page status", async () => {
  const h = setup();
  try {
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.invalidate();
    const count = h.phases.length;
    h.requests[0].resolve({ error: "Old request" });
    await task;
    assert.equal(h.phases.length, count);
    assert.equal(h.clicks(), 0);
    h.wrapped.setMessage("complete-required");
    await delay(0);
    assert.equal(h.phases.length, count);
  } finally {
    h.close();
  }
});

test("actual submit has a submission phase; delayed completion cannot turn it into a field prompt", async () => {
  const h = setup('<label>Answer<input required value="Ready"></label>');
  try {
    await h.wrapped.getProfile();
    assert.equal(await h.run({ action: "submit" }), true);
    assert.deepEqual(h.phases, ["in-progress", "submitting"]);
    h.wrapped.setMessage("page-complete");
    h.wrapped.setMessage("complete-manually");
    await delay(0);
    assert.equal(h.phases.at(-1), "submitting");
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const reviewed of [false, true])
  test(`a failed continuation remains an error after passive completion (reviewed: ${reviewed})`, async () => {
    const h = setup(
      `<label>Answer<input required value="${reviewed ? "" : "Ready"}"></label>`,
    );
    let checks = 0,
      rejectCheck = true;
    h.w.JobsSubmissionGuard = {
      guard: (fn) => fn,
      allowed: () => true,
      verify: async () => {},
      beforeNavigate: async () => {
        checks++;
        if (rejectCheck) throw Error("Submission status service unavailable");
      },
      clickNavigate: (_action, button) => h.w.JobsPageActions.click(button),
    };
    try {
      const task = h.run({ action: "submit", autoConfirm: false });
      if (reviewed) {
        await until(() => h.requests.length === 1);
        h.reply();
        assert.equal(await task, false);
        assert.equal(h.phases.at(-1), "ai-review");
        await h.w.JobsAIReview.confirm();
        assert(h.phases.includes("checking"));
      } else assert.equal(await task, false);
      assert.equal(h.phases.at(-1), "plugin-error");
      assert.equal(checks, 1);
      assert.equal(h.clicks(), 0);

      // Adapter completion and a later required-field correction cannot erase
      // the separate failed continuation or silently repeat that operation.
      for (const phase of [
        "page-complete",
        "autofill-complete",
        "ready-submit",
      ])
        h.wrapped.setMessage(phase);
      assert.equal(h.phases.at(-1), "plugin-error");
      const input = h.w.document.querySelector("input");
      input.setAttribute("aria-invalid", "true");
      await until(() => h.phases.at(-1) === "complete-required");
      input.removeAttribute("aria-invalid");
      await until(() => h.phases.at(-1) !== "complete-required");
      assert.equal(h.phases.at(-1), "plugin-error");
      assert.equal(checks, 1);
      assert.equal(h.clicks(), 0);

      // Only an explicit new run performs another check. Its success owns the
      // status, and a subsequent official receipt can still end the page.
      rejectCheck = false;
      assert.equal(await h.run({ action: "submit", retry: true }), true);
      assert.equal(h.phases.at(-1), "submitting");
      assert.equal(h.clicks(), 1);
      h.wrapped.setMessage("confirmed");
      assert.equal(h.phases.at(-1), "confirmed");
    } finally {
      h.close();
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

test("the next step gets a new flow while the previous step cannot publish a delayed result", async () => {
  const h = setup();
  try {
    await h.wrapped.getProfile();
    const old = h.run();
    await until(() => h.requests.length === 1);
    h.w.document.querySelector("section").remove();
    h.w.document
      .querySelector("main")
      .insertAdjacentHTML(
        "afterbegin",
        '<section><label>Next answer<input required value="Ready"></label></section>',
      );
    const next = h.run();
    await next;
    assert.equal(h.clicks(), 1);
    const count = h.phases.length;
    h.requests[0].resolve({ error: "Old step failed" });
    await old;
    assert.equal(h.phases.length, count);
    assert.equal(h.phases.at(-1), "awaiting-transition");
  } finally {
    h.close();
  }
});

test("leaving the AI step retains its stop cause without filling or navigation", async () => {
  for (const remove of [true, false]) {
    const h = setup();
    try {
      await h.wrapped.getProfile();
      const task = h.run();
      await until(() => h.requests.length === 1);
      const old = h.w.document.querySelector("section");
      if (remove) old.remove();
      else old.hidden = true;
      h.w.document
        .querySelector("main")
        .insertAdjacentHTML(
          "afterbegin",
          '<section><label>Previous step<input value="Keep"></label></section>',
        );
      h.reply();
      assert.equal(await task, false);
      assert.equal(h.phases.at(-1), "stopped-form_hidden");
      h.wrapped.setMessage(null);
      h.wrapped.setMessage("complete-manually");
      assert.equal(h.phases.at(-1), "stopped-form_hidden");
      assert.equal(h.clicks(), 0);
      assert.equal(h.requests.length, 1);
      assert.equal(h.w.document.querySelector("section input").value, "Keep");
    } finally {
      h.close();
    }
  }
});

test("profile cancellation keeps its original cause after a late AI reply", async () => {
  const h = setup(),
    evidence = [];
  h.w.JobsDiagnostics = {
    note() {},
    evidence: (_, value) => evidence.push(value),
  };
  try {
    await h.wrapped.getProfile();
    const task = h.run();
    await until(() => h.requests.length === 1);
    h.changeProfile();
    h.reply();
    assert.equal(await task, false);
    assert.equal(h.phases.at(-1), "stopped-profile_changed");
    assert(
      evidence.some(
        (e) => e.stage === "lifecycle" && e.reason === "profile_changed",
      ),
    );
    h.wrapped.setMessage(null);
    assert.equal(h.phases.at(-1), "stopped-profile_changed");
    const next = h.run({ retry: true });
    await until(() => h.requests.length === 2);
    assert.equal(h.phases.at(-1), "ai-thinking");
    h.reply(1);
    await next;
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("synchronous adapter completion can close the submission status", async () => {
  const h = setup('<label>Answer<input required value="Ready"></label>');
  try {
    h.w.document
      .querySelector("#next")
      .addEventListener("click", () => h.wrapped.setMessage(null));
    await h.wrapped.getProfile();
    assert.equal(await h.run({ action: "submit" }), true);
    assert.equal(h.phases.at(-1), null);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const [response, phase, reason] of [
  [{ error: "Provider unavailable" }, "plugin-error", "ai_unavailable"],
  [
    {
      error: "等待 Luna 时本页 Profile 已改变",
      answerFailure: "context_changed",
    },
    "profile-unavailable",
    "changed",
  ],
])
  test(`a delayed parent-form callback preserves ${reason} without retrying or claiming there is an answer to confirm`, async () => {
    const h = setup();
    try {
      await h.wrapped.getProfile();
      const task = h.run();
      await until(() => h.requests.length === 1);
      h.requests[0].resolve(response);
      await task;
      assert.equal(h.phases.at(-1), phase);
      assert.equal(h.metadata.at(-1)?.reason, reason);
      assert.equal(h.w.JobsAIReview.pending(), true);
      assert(h.w.document.querySelector('[data-jobs-ai-review="needs-input"]'));
      h.wrapped.setMessage("complete-manually");
      await delay(30);
      assert.equal(h.requests.length, 1);
      assert.equal(h.phases.at(-1), phase);
      assert.equal(h.metadata.at(-1)?.reason, reason);
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("human verification completion and expiration refresh status without continuing or submitting", async () => {
  const h = setup(
    '<label>Answer<input required value="Ready"></label><div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea hidden name="g-recaptcha-response"></textarea></div>',
  );
  try {
    await h.wrapped.getProfile();
    assert.equal(await h.run({ action: "fill" }), false);
    assert.equal(h.phases.at(-1), "human-verification");
    assert.equal(h.clicks(), 0);
    const response = h.w.document.querySelector("textarea");
    response.value = "synthetic-response";
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(h.clicks(), 0);
    response.value = "";
    await until(() => h.phases.at(-1) === "human-verification");
    response.value = "synthetic-response";
    h.w.document.querySelector("input").setAttribute("aria-invalid", "true");
    await until(() => h.phases.at(-1) === "complete-required");
    assert.equal(h.clicks(), 0);
    assert.equal(h.requests.length, 0);
  } finally {
    h.close();
  }
});

const verificationForm =
  '<label>Answer<input required value="Ready"></label><div class="g-recaptcha"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe><textarea hidden name="g-recaptcha-response"></textarea></div>';

test("an otherwise automatically confirmable answer still submits once after verification", async () => {
  const h = setup(verificationForm.replace(' value="Ready"', ""));
  h.w.chrome.storage.local = {
    get: async () => ({ settings: { autofillSettings: { autoSubmit: true } } }),
  };
  const reservations = [];
  h.w.JobsSubmissionGuard = {
    verify() {},
    allowed: () => true,
    guard: (check) => check,
    beforeNavigate: (action) => reservations.push(action),
    clickNavigate: (_action, button) => (button.click(), true),
  };
  try {
    const task = h.run({ action: "submit" });
    await until(() => h.requests.length === 1);
    h.reply();
    await until(() => h.phases.includes("human-verification-submit"));
    assert.equal(h.w.document.querySelector("input").value, "Answer");
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.deepEqual(reservations, []);
    h.w.document.querySelector("textarea").value = "synthetic-response";
    assert.equal(await task, true);
    assert.deepEqual(reservations, ["submit"]);
    assert.equal(h.requests.length, 1);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const scenario of [
  "verified",
  "disabled",
  "removed",
  "manual submit",
  "paused",
  "invalid answer",
]) {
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
      if (scenario === "removed") response.parentElement.remove();
      if (scenario === "paused") h.invalidate();
      if (scenario === "manual submit")
        h.w.document.querySelector("#next").click();
      if (scenario === "invalid answer")
        h.w.document.querySelector("input").value = "";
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
      if (scenario === "disabled" || scenario === "removed")
        assert.equal(h.phases.at(-1), "ready-submit");
    } finally {
      h.close();
    }
  });
}
test("hidden verification frames do not hold readiness and visibility changes never replay navigation", async () => {
  const h = setup(
    '<label>Answer<input required value="Ready"></label><div class="h-captcha" style="height:0"><iframe title="Widget containing checkbox for hCaptcha security challenge" src="https://newassets.hcaptcha.com/captcha/v1/synthetic/static/hcaptcha-enclave.html" style="position:fixed;inset:0;visibility:hidden"></iframe><textarea hidden name="h-captcha-response"></textarea></div>',
  );
  try {
    await h.wrapped.getProfile();
    await h.run({ action: "fill" });
    assert.equal(h.phases.at(-1), "page-complete");
    const frame = h.w.document.querySelector("iframe");
    frame.style.visibility = "visible";
    await until(() => h.phases.at(-1) === "human-verification");
    assert.equal(h.clicks(), 0);
    frame.style.visibility = "hidden";
    await until(() => h.phases.at(-1) === "page-complete");
    frame.style.visibility = "visible";
    await until(() => h.phases.at(-1) === "human-verification");
    h.w.document.querySelector("textarea").value = "synthetic-response";
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(h.clicks(), 0);
    assert.equal(h.requests.length, 0);
  } finally {
    h.close();
  }
});
test("a challenge outside the form takes over progress and clears without replaying navigation", async () => {
  const h = setup('<label>Answer<input required value="Ready"></label>');
  try {
    await h.wrapped.getProfile();
    await h.run({ action: "fill" });
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      '<iframe title="reCAPTCHA challenge" src="https://www.google.com/recaptcha/api2/bframe"></iframe>',
    );
    await until(() => h.phases.at(-1) === "human-verification");
    h.w.document.querySelector("iframe").remove();
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("account ownership metadata reaches the shell through automatic observation", () => {
  const h = setup();
  try {
    h.wrapped.setMessage("own-credentials", { ownCredentials: true });
    assert.equal(h.phases.at(-1), "own-credentials");
    assert.equal(h.metadata.at(-1).ownCredentials, true);
    h.wrapped.setMessage("own-credentials", { ownCredentials: false });
    assert.equal(h.metadata.at(-1).ownCredentials, false);
  } finally {
    h.w.close();
  }
});
