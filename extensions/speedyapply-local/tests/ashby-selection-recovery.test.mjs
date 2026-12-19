import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { readTestModule } from "./helpers/module-source.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";

const sources = await readCustomModules([
  "control-fields",
  "ashby-controls",
  "legacy-select-controls",
]);
const bridge = await readTestModule("src/custom/ashby-page-state.js");

function fixture(t, question = "Location") {
  const w = new JSDOM(
    `<form><div class="ashby-application-form-field-entry" data-field-path="choice">
      <label for="choice">${question} *</label><div>
        <input id="choice" role="combobox" aria-haspopup="listbox" aria-expanded="false"
          required value="Group Alpha"><button type="button">Open</button>
      </div></div></form>`,
    {
      url: "https://jobs.ashbyhq.com/fixture/application",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  for (const source of sources) w.eval(source);
  w.eval(bridge);
  const doc = w.document,
    entry = doc.querySelector("[data-field-path]"),
    reader = w.JobsControlFields.create(doc, () => doc.querySelector("form"), {
      write: true,
    });
  let input = doc.querySelector("input"),
    selected = "Group Alpha",
    pending = null;
  const events = [];
  for (const type of ["input", "change", "click"])
    doc.addEventListener(type, () => events.push(type));
  function attach() {
    // The rendered autocomplete and its owning field are independent of
    // extension memory. The menu is unmounted, as on the observed live page.
    input.__reactProps$fixture = { value: input.value };
    input.__reactFiber$fixture = {
      memoizedProps: input.__reactProps$fixture,
      return: {
        memoizedProps: { selectedItemText: selected },
        return: { memoizedProps: { field: { path: "choice" } } },
      },
    };
  }
  attach();
  w.chrome = {
    runtime: {
      async sendMessage(message) {
        assert.equal(message.type, "jobs:ashby-commit");
        assert.equal(message.phase, "selection");
        const data = await w.readAshbyCommit(message.path, message.phase);
        if (pending)
          await new Promise((resolve) => (pending.resolve = resolve));
        return { data };
      },
    },
  };
  return {
    w,
    doc,
    entry,
    reader,
    events,
    get input() {
      return input;
    },
    edit(value, currentSelection = "") {
      input.value = value;
      selected = currentSelection;
      attach();
      input.dispatchEvent(new w.Event("input", { bubbles: true }));
    },
    rerender() {
      const replacement = input.cloneNode(true);
      input.replaceWith(replacement);
      input = replacement;
      attach();
    },
    delay() {
      pending = {};
    },
    async release() {
      while (!pending.resolve)
        await new Promise((resolve) => setTimeout(resolve, 0));
      pending.resolve();
      pending = null;
    },
  };
}

test("review re-reads a closed search after manual selection and retires only the failed choice", async (t) => {
  const f = fixture(t);
  const { w, doc, input, reader } = f;
  const root = doc.querySelector("form");
  for (const source of await readCustomModules([
    "review-presenter",
    "ai-review",
  ]))
    w.eval(source);
  mountReviewPanel(w);
  f.edit("Group");
  await reader.verify();
  w.JobsAIReview.add(root, reader, reader.scan()[0], {
    needsInput: true,
    failure: true,
    intended: ["Group Alpha"],
    failureLabel: "填写失败",
  });
  w.JobsAIReview.ready(() => assert.fail("unexpected confirmation"), "submit");
  const panel = doc.querySelector("#jobs-ai-review").shadowRoot;
  const row = () => panel.querySelector(".review-row");
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(row().textContent, /填写失败/);
  input.setAttribute("aria-expanded", "true");
  f.edit("Group Beta");
  await tick();
  assert.equal(row().closest("[data-group]").dataset.group, "pending");
  f.edit("Group Beta", "Group Beta");
  await tick();
  input.setAttribute("aria-expanded", "false");
  await tick();
  assert.match(row().textContent, /Group Beta/);
  assert.doesNotMatch(row().textContent, /填写失败/);
  assert.equal(row().closest("[data-group]").dataset.group, "ready");
  assert.equal(w.JobsAIReview.canAutoConfirm(root), false);
  f.edit("Group Beta");
  await tick();
  assert.equal(row().closest("[data-group]").dataset.group, "pending");
  assert.equal(reader.response(reader.scan()[0]), null);
  assert.equal(f.events.includes("click"), false);
  w.JobsAIReview.release(root);
});

for (const question of ["Location", "Preferred team", "School"])
  test(`restores ${question} through the common reader without selecting or saving again`, async (t) => {
    const f = fixture(t, question);
    await f.reader.verify();
    let row = f.reader.scan()[0];
    assert.equal(row.public.filled, true);
    assert.equal(row.public.completion, "filled");
    assert.equal(f.reader.response(row).response, "Group Alpha");
    assert.equal(f.reader.state().ready, true);
    await f.reader.apply(row, "Group Alpha", () => true, { replace: true });
    assert.deepEqual(f.events, []);

    f.rerender();
    await f.reader.verify();
    row = f.reader.scan()[0];
    assert.equal(f.reader.response(row).response, "Group Alpha");
    assert.deepEqual(f.events, []);

    // A later search has text but no accepted choice, even while collapsed.
    f.edit("Group Beta");
    await f.reader.verify();
    row = f.reader.scan()[0];
    assert.equal(row.public.filled, false);
    assert.equal(row.public.completion, "unconfirmed");
    assert.equal(f.reader.state().ready, false);
    assert.equal(f.reader.response(row), null);
  });

test("an explicit retry reuses the website's answer before a cold reader has refreshed", async (t) => {
  const f = fixture(t);
  const row = f.reader.scan()[0];
  assert.equal(row.public.filled, false);
  await f.reader.apply(row, "Group Alpha", () => true, { replace: true });
  assert.equal(f.reader.response(f.reader.scan()[0]).response, "Group Alpha");
  assert.deepEqual(f.events, []);
});

test("a retained selection cannot make a cancelled or disabled operation succeed", async (t) => {
  const f = fixture(t, "Preferred team");
  await f.reader.verify();
  const choose = (options = {}) =>
    f.w.JobsAshbyControls.chooseFrom(f.input, (labels) => labels[0], options);
  assert.equal(await choose({ canProceed: () => false }), false);
  f.input.disabled = true;
  assert.equal(await choose(), false);
  assert.deepEqual(f.events, []);
});

test("a delayed observation cannot restore an edited, replaced, or rebound control", async (t) => {
  for (const change of ["edit", "replace", "rebind", "cancel"]) {
    const f = fixture(t);
    let current = true;
    f.delay();
    const refresh = f.w.JobsAshbyControls.refresh(f.input, {
      canProceed: () => current,
    });
    if (change === "edit") f.edit("Group Alpha", "");
    if (change === "replace") f.rerender();
    if (change === "rebind") f.entry.setAttribute("data-field-path", "other");
    if (change === "cancel") current = false;
    await f.release();
    await refresh;
    assert.equal(f.w.JobsAshbyControls.selection(f.input), null, change);
  }
});

test("selection observations reject missing or differently owned page state", async (t) => {
  const f = fixture(t);
  const bridgeRead = () => f.w.readAshbyCommit("choice", "selection");
  f.input.__reactFiber$fixture.return.return.memoizedProps.field.path = "other";
  assert.equal((await bridgeRead()).state, "unsupported");
  delete f.input.__reactFiber$fixture;
  assert.equal((await bridgeRead()).state, "unsupported");
  await f.reader.verify();
  assert.equal(f.reader.scan()[0].public.filled, false);
});

test("an explicitly empty selection never accepts the text remaining in a closed search box", async (t) => {
  const f = fixture(t, "Preferred team");
  for (const empty of [undefined, null, ""]) {
    f.input.__reactFiber$fixture.return.memoizedProps.selectedItemText = empty;
    await f.reader.verify();
    const row = f.reader.scan()[0];
    assert.equal(row.public.filled, false);
    assert.equal(row.public.completion, "unconfirmed");
  }
});
