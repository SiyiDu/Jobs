import { formSource } from "./helpers/fixture.mjs";

import { runAnswerStage } from "./helpers/answer-stage.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(
  [
    "ashby-controls",
    "source/saved-responses.js",
    "job-match",
    "operator-state",
  ],
  {
    doubles: {
      "response-scope": ["JobsResponseScope"],
      "operator-background": ["readOperator"],
      "operator-state": ["JobsOperator"],
    },
  },
);
const responseKey = "jobsResponses:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";

const pause = () => new Promise((resolve) => setTimeout(resolve, 30));

const question = "Are you willing to work in this office?";
function setup(data, company = "example", kind = "radio") {
  const dom = new JSDOM("<!doctype html>", {
    url: `https://jobs.ashbyhq.com/${company}/role/application`,
    runScripts: "outside-only",
  });
  const w = dom.window;
  w.structuredClone = structuredClone;
  w.JobsControlConfig = { observe: true };
  w.readSaved = async () => structuredClone(data[responseKey] ?? []);
  // Exercise the original background writer and inspect its stored context.
  // This fixture does not claim semantic verification or automatic reuse.
  w.JobsResponseScope = {
    scopeFor: async () => "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    storageKey: async () => responseKey,
    read: () => w.readSaved(),
  };
  w.readOperator = async () => ({ mode: "person", epoch: "fixture" });
  w.chrome = {
    runtime: { id: "fixture" },
    storage: {
      local: {
        async get() {
          return {};
        },
        async set() {
          throw Error("Personal answers cannot persist locally");
        },
      },
      session: {
        getKeys: async () => Object.keys(data),
        async get() {
          return structuredClone(data);
        },
        async set(update) {
          await pause();
          Object.assign(data, structuredClone(update));
        },
      },
    },
  };
  w.eval(pageSource);
  w.saveOriginal = (entries) =>
    w.saveResponses(
      entries.map((entry) => ({
        origin: "person",
        operatorEpoch: "fixture",
        jobKey: w.JobsJobMatch.key(w.location.href),
        ...entry,
      })),
      { id: "fixture", tab: { id: 1 } },
    );
  // A test-only view of stored records, not an answer resolver.
  w.inspectRecord = async (question) => {
    const company = w.JobsJobMatch.companyFromKey(
      w.JobsJobMatch.key(w.location.href),
    );
    return (
      (await w.readSaved()).findLast(
        (row) =>
          row.question === question && row.context?.companyKey === company,
      )?.response ?? null
    );
  };
  w.document.body.innerHTML =
    `<fieldset class="ashby-application-form-input-radio-group ashby-application-form-field-entry"><label class="ashby-application-form-question-title">${question}</label>` +
    (kind === "radio"
      ? '<span><input type="radio" id="yes" name="q"></span><label for="yes">Yes, willing</label><span><input type="radio" id="no" name="q"></span><label for="no">No, unwilling</label>'
      : '<div class="ashby-application-form-input-yesno"><button data-option="yes" aria-pressed="false">Yes</button><button data-option="no" aria-pressed="false">No</button></div>') +
    "</fieldset>";
  const handlers = {};
  const add = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, listener, ...args) => {
    if (
      [
        "click",
        "keyup",
        "input",
        "change",
        "focusout",
        "pointerdown",
        "keydown",
        "compositionend",
      ].includes(type)
    )
      handlers[type] = listener;
    return add(type, listener, ...args);
  };

  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  let pending = Promise.resolve();
  const save = (records) => (pending = w.saveOriginal(records));
  return {
    dom,
    w,
    doc: w.document,
    memory: w.JobsAnswerMemory,
    handlers,
    save,
    async settle() {
      await pause();
      await pending;
    },
  };
}
test("correcting a radio answer replaces the one company-scoped record", async () => {
  const data = {};
  const a = setup(data);
  a.memory.start(a.doc, true, a.save);
  const input = a.doc.getElementById("yes");
  input.checked = true;
  a.handlers.pointerdown({
    type: "pointerdown",
    isTrusted: true,
    target: input,
  });
  a.handlers.click({ type: "click", isTrusted: true, target: input });
  await a.settle();
  assert.equal(data[responseKey].length, 1);
  assert.equal(data[responseKey][0].question, question);
  assert.equal(data[responseKey][0].response, "Yes, willing");
  assert.equal(data[responseKey][0].origin, "person");
  assert.equal(data[responseKey][0].scope, "company");
  assert.equal(data[responseKey][0].fromAutofill, true);
  const b = setup(data, "another-company");
  assert.equal(await b.w.inspectRecord(question), null);
  const no = a.doc.getElementById("no");
  no.checked = true;
  const target = a.doc.querySelector('label[for="no"]');
  a.handlers.pointerdown({ type: "pointerdown", isTrusted: true, target });
  a.handlers.click({ type: "click", isTrusted: true, target });
  await a.settle();
  assert.equal(data[responseKey].length, 1);
  assert.equal(await a.w.inspectRecord(question), "No, unwilling");
  a.dom.window.close();
  b.dom.window.close();
});
test("rapid concurrent saves retain both answers and preserve existing rule metadata", async () => {
  const data = {};
  const a = setup(data);
  await Promise.all([
    a.w.saveOriginal([
      { origin: "person", question, response: "Yes, willing" },
    ]),
    a.w.saveOriginal([
      {
        origin: "person",
        question: "Have you previously worked for Rivian?",
        response: "No",
      },
    ]),
  ]);
  assert.equal(data[responseKey].length, 2);
  assert.equal(
    await a.w.inspectRecord("Have you previously worked for Gecko?"),
    null,
  );
  const original = data[responseKey].find((row) => row.question === question);
  original.id = "existing-cloud-id";
  original.ignore = ["remote"];
  await a.w.saveOriginal([
    { origin: "person", question, response: "No, unwilling" },
  ]);
  const updated = data[responseKey].find((row) => row.question === question);
  assert.equal(updated.id, "existing-cloud-id");
  assert.deepEqual(updated.ignore, ["remote"]);
  a.dom.window.close();
});

test("Ashby dropdown does not learn search fragments and captures a portal option after the menu is removed", async () => {
  const data = {};
  const a = setup(data);
  a.doc.body.innerHTML =
    '<label>Referral source<input role="combobox" aria-expanded="true" aria-controls="options"></label><div role="listbox" id="options"><div role="option">Friend or Referral</div></div>';
  a.memory.start(a.doc, true, a.save);
  const node = a.doc.querySelector("input");
  node.value = "Fri";
  a.handlers.input({ type: "input", isTrusted: true, target: node });
  a.memory.flush();
  await a.settle();
  assert.equal(data[responseKey], undefined);
  a.handlers.pointerdown({
    type: "pointerdown",
    isTrusted: true,
    target: a.doc.querySelector('[role="option"]'),
  });
  a.handlers.click({
    type: "click",
    isTrusted: true,
    target: a.doc.querySelector('[role="option"]'),
  });
  node.value = "Friend or Referral";
  node.setAttribute("aria-expanded", "false");
  a.doc.querySelector('[role="listbox"]').remove();
  await a.settle();
  assert.equal(data[responseKey][0].response, "Friend or Referral");
  a.dom.window.close();
});

test("verified text, select, checkbox and custom radio writes do not learn autofill again", async () => {
  const data = {},
    a = setup(data);

  a.doc.body.innerHTML =
    '<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Why this team?</label><textarea></textarea></div><div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Source?</label><select><option value="">Choose</option><option value="ref">Referral</option></select></div><fieldset class="ashby-application-form-field-entry"><legend class="ashby-application-form-question-title">Available days</legend><label>Monday<input type="checkbox"></label><label>Tuesday<input type="checkbox"></label></fieldset><div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Remote preference</label><div role="radiogroup" aria-label="Remote preference"><button role="radio" aria-checked="false">Yes</button><button role="radio" aria-checked="false">No</button></div></div>';
  await a.w.saveOriginal([
    {
      origin: "person",
      question: "Why this team?",
      response: "Specific motivation",
      jobKey: a.w.JobsJobMatch.key(a.w.location.href),
    },
    { origin: "person", question: "Source?", response: "Referral" },
    { origin: "person", question: "Available days — Monday", response: "Yes" },
    { origin: "person", question: "Available days — Tuesday", response: "No" },
    { origin: "person", question: "Remote preference", response: "No" },
  ]);
  let learned = 0;
  a.memory.start(a.doc, true, () => {
    learned++;
  });
  for (const button of a.doc.querySelectorAll('[role="radio"]'))
    button.addEventListener("click", () =>
      button.setAttribute("aria-checked", "true"),
    );
  await runAnswerStage(a.w, {
    root: a.doc,
    profile: {},
    replies: data[responseKey],
    resolveAnswers: async () => [],
  });
  assert.equal(a.doc.querySelector("textarea").value, "Specific motivation");
  assert.equal(a.doc.querySelector("select").value, "ref");
  const boxes = a.doc.querySelectorAll("input");
  assert.equal(boxes[0].checked, true);
  assert.equal(boxes[1].checked, false);
  assert.equal(a.doc.querySelector('[aria-checked="true"]').textContent, "No");
  assert.equal(learned, 0);
  a.dom.window.close();
});

for (const mode of ["agent", "page-tool", "unknown"])
  test(`${mode} input never becomes a reusable personal answer`, async () => {
    const data = {},
      h = setup(data);
    if (mode === "unknown") h.w.JobsOperator = h.w.createOperatorState();
    else h.w.JobsOperator.update({ mode, epoch: "not-person" });
    h.memory.start(h.doc, true, h.save);
    const node = h.doc.getElementById("yes");
    node.checked = true;
    h.handlers.change({ type: "change", isTrusted: true, target: node });
    h.memory.flush();
    await h.settle();
    assert.equal(data[responseKey]?.length || 0, 0);
    h.dom.window.close();
  });

test("hand-back cannot relabel queued input from an earlier operator epoch", async () => {
  const data = {},
    h = setup(data);
  h.memory.start(h.doc, true, h.save);
  const node = h.doc.getElementById("yes");
  node.checked = true;
  h.handlers.change({ type: "change", isTrusted: true, target: node });
  h.w.JobsOperator.update({ mode: "agent", epoch: "agent-2" });
  h.memory.flush();
  await h.settle();
  h.w.JobsOperator.update({ mode: "person", epoch: "person-3" });
  h.memory.flush();
  await h.settle();
  assert.equal(data[responseKey]?.length || 0, 0);
  h.dom.window.close();
});
