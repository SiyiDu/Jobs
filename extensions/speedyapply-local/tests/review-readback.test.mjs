import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const sources = await Promise.all(
  [
    "job-match-rules",
    "job-match",
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "greenhouse-controls",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);

async function fixture(t, acceptCurrent) {
  const w = new JSDOM(
    `<form id="application-form"><div class="select">
      <label id="question-label" for="choice">Choose a location *</label>
      <div class="select__value-container">
        ${acceptCurrent ? '<div class="select__single-value">Beta</div>' : ""}
        <input id="choice" class="select__input" role="combobox"
          aria-labelledby="question-label" aria-required="true"
          aria-invalid="false" aria-expanded="false" data-jobs-review-pending>
      </div>
    </div><button type="submit">Submit application</button></form>`,
    {
      url: "https://job-boards.greenhouse.io/fixture/jobs/12345",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  w.TextEncoder = TextEncoder;
  const doc = w.document,
    root = doc.querySelector("form"),
    input = doc.querySelector("input"),
    profile = { profileName: "Fixture" },
    options = ["Alpha", "Beta"].map((label) => ({ label, value: label })),
    phases = [];
  let savedItems = [],
    presentation,
    dispatch,
    submits = 0,
    selections = 0;
  w.JobsAnswerMemory = {
    remember() {},
    confirmReview() {},
    discardReview() {},
  };
  w.chrome = {
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", tabId: 1, profile } };
        assert.equal(message.type, "jobs:review-recovery");
        if (message.action === "put") savedItems = message.items;
        if (message.action === "clear") savedItems = [];
        return { items: savedItems };
      },
    },
  };
  for (const source of sources) w.eval(source);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  w.JobsReviewPresenter = {
    show: (data, action) => {
      presentation = data;
      dispatch = action;
    },
  };
  w.JobsPageSession = { root: () => root, profile: () => profile };
  const close = () => {
    input.removeAttribute("aria-controls");
    input.setAttribute("aria-expanded", "false");
    doc.getElementById("list")?.remove();
  };
  const open = () => {
    if (input.getAttribute("aria-expanded") === "true") return;
    input.setAttribute("aria-controls", "list");
    input.setAttribute("aria-expanded", "true");
    const menu = doc.createElement("div");
    menu.id = "list";
    menu.setAttribute("role", "listbox");
    for (const { label } of options) {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.textContent = label;
      option.onclick = () => {
        selections++;
        const selected = doc.createElement("div");
        selected.className = "select__single-value";
        selected.textContent = label;
        input.before(selected);
        input.value = "";
        close();
      };
      menu.append(option);
    }
    input.closest(".select").append(menu);
  };
  input.onclick = open;
  input.onkeyup = (event) => {
    if (event.code === "Escape") close();
    if (event.code === "ArrowDown") open();
  };
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  const reader = w.JobsControlFields.create(doc, () => root, { write: true });
  const initial = reader.scan()[0];
  // A previous instance saved its menu. The restored editor can show it while
  // the new page reader has only the current selection and no option cache.
  const journal = w.createReviewRecovery(root, "fixture");
  journal.save(
    [{ ...initial, public: { ...initial.public, options } }],
    new Map([
      [input, { question: initial.public.question, needsConfirmation: true }],
    ]),
  );
  await journal.flushed();
  const wrapped = w.JobsAutomatic.observe({
    jobsRecovery: true,
    getProfile: async () => profile,
    setMessage: (phase) => phases.push(phase),
  });
  await w.JobsAutomatic.advance({
    root,
    profile,
    action: "submit",
    selector: 'button[type="submit"]',
    autoConfirm: false,
    setMessage: wrapped.setMessage,
  });
  assert.equal(w.JobsAIReview.pending(), true);
  assert.equal(presentation.items[0].editor.options.length, 2);
  assert.equal(reader.scan()[0].public.options, undefined);
  return {
    w,
    input,
    reader,
    phases,
    submits: () => submits,
    selections: () => selections,
    answer: () => {
      const item = presentation.items[0];
      return dispatch("answer", item.id, {
        version: item.editor.version,
        ...(acceptCurrent ? { acceptCurrent: true } : { value: "Beta" }),
      });
    },
    confirm: () => dispatch("confirm"),
  };
}

for (const acceptCurrent of [false, true]) {
  const action = acceptCurrent ? "accepting the current answer" : "writing";
  test(`recovered Greenhouse review submits once after ${action}`, async (t) => {
    const h = await fixture(t, acceptCurrent);
    assert.equal((await h.answer()).ok, true);
    assert.equal(h.reader.response(h.reader.scan()[0]).response, "Beta");
    assert.equal(h.reader.scan()[0].public.options, undefined);
    assert.equal(h.selections(), acceptCurrent ? 0 : 1);
    assert.equal(h.submits(), 0);
    await h.confirm();
    assert.equal(h.submits(), 1);
    assert.equal(h.phases.at(-1), "submitting");
    assert.equal(h.w.JobsAIReview.pending(), false);
    await h.w.JobsAIReview.confirm();
    assert.equal(h.submits(), 1);
  });

  for (const change of ["validation", "question"]) {
    test(`recovered review still blocks ${change} changes after ${action}`, async (t) => {
      const h = await fixture(t, acceptCurrent);
      assert.equal((await h.answer()).ok, true);
      if (change === "validation") h.input.setAttribute("aria-invalid", "true");
      else
        h.w.document.querySelector("label").textContent = "Changed question *";
      await h.confirm();
      assert.equal(h.submits(), 0);
      assert.equal(h.phases.includes("submitting"), false);
    });
  }
}
