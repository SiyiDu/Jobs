import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
const pageSource = await formSource(["source/content/adapters/tiktok.js"]);

// The architecture's promises as direct assertions (from the 2026-09-25 audit):
// a field keeps one decider across a re-render, a value the page dropped was
// not kept, and a cancelled run takes no page action.

function page(t, html) {
  const w = new JSDOM("<form>" + html + "</form>", {
    url: "https://fixture.myworkdayjobs.com/apply",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  w.eval(pageSource);
  return { w, root: w.document.querySelector("form") };
}
const firstName =
  '<div data-automation-id="formField-legalName--firstName"><label for="first">First Name*</label><input id="first" data-automation-id="legalNameSection_firstName" required></div>';

test("bindings and direct writes stay inside the active form, including shadow hosts", async (t) => {
  const { w, root } = page(
    t,
    '<label>Inside<input name="name"></label><div id="host"></div>',
  );
  const other = w.document.createElement("form");
  other.innerHTML = '<label>Outside<input name="name"></label>';
  root.before(other);
  const outside = other.querySelector("input"),
    inside = root.querySelector("input");
  const book = w.JobsFormPipeline.ledger(root);
  await w.JobsFormPipeline.within(
    { root, ledger: book, canProceed: () => true },
    async () => {
      await w.JobsFormPipeline.bind([
        { name: "css", find: 'input[name="name"]', answer: "Inside" },
      ]);
      assert.equal(inside.value, "Inside");
      assert.equal(outside.value, "");
      await w.JobsFormPipeline.bind([
        { name: "callback", find: () => outside, answer: "Wrong" },
      ]);
      assert.equal(
        (
          await w.JobsFormPipeline.write(
            outside,
            { value: "Wrong" },
            { decider: "ai" },
          )
        ).ok,
        false,
      );
      assert.equal(outside.value, "");
      const shadow = root.querySelector("#host").attachShadow({ mode: "open" });
      shadow.innerHTML = '<input type="checkbox">';
      const result = await w.JobsFormPipeline.write(
        shadow.querySelector("input"),
        { checked: true },
        { decider: "binding:shadow" },
      );
      assert.notEqual(result.reason, "Field is outside the active form");
    },
  );
});

test("a field the page replaces keeps its record: one decider, excluded from saved answers, a second automatic write refused", async (t) => {
  const { w, root } = page(t, firstName),
    old = w.document.getElementById("first"),
    book = w.JobsFormPipeline.ledger(root);
  // The site replaces the input when it commits (as Workday does).
  old.addEventListener(
    "input",
    () => {
      const fresh = old.cloneNode(false);
      fresh.value = old.value;
      old.replaceWith(fresh);
    },
    { once: true },
  );
  assert.equal(
    (
      await w.JobsFormPipeline.write(
        old,
        { value: "Ada" },
        { ledger: book, root, decider: "binding:first-name" },
      )
    ).ok,
    true,
  );
  const fresh = w.document.getElementById("first");
  assert.notEqual(fresh, old);
  assert.equal(fresh.value, "Ada");
  assert.equal(book.peek(fresh)?.decider, "binding:first-name");
  assert.equal(book.peek(fresh).state, "decided");
  assert(w.answered(root).has(fresh));
  assert.equal(
    w.JobsFormPipeline.unresolved(root, w.answered(root)).length,
    0,
    "the binding answer is not the person's own",
  );
  assert.match(
    (
      await w.JobsFormPipeline.write(
        fresh,
        { value: "Bea" },
        { ledger: book, root, decider: "rule", replace: true },
      )
    ).reason,
    /already has a decider/,
  );
  assert.equal(fresh.value, "Ada");
});

test("a replaced field whose successor is ambiguous is not guessed", async (t) => {
  const { w, root } = page(
    t,
    firstName
      .replace('id="first"', 'id="a"')
      .replace('for="first"', 'for="a"') +
      '<div><label for="b">First Name*</label><input id="b" required></div>',
  );
  const book = w.JobsFormPipeline.ledger(root),
    a = w.document.getElementById("a");
  await w.JobsFormPipeline.write(
    a,
    { value: "Ada" },
    { ledger: book, root, decider: "binding:first" },
  );
  const fresh = a.cloneNode(false);
  fresh.value = "Ada";
  a.replaceWith(fresh);
  // Two rows now ask "First Name*": neither inherits the record.
  assert.equal(book.peek(fresh), null);
  assert.equal(book.peek(w.document.getElementById("b")), null);
});

for (const [name, queue, run] of [
  ["a cancelled run", true, false],
  ["a paused queue", false, true],
])
  test(`${name} takes no page action inside its fill (TikTok removes no entry)`, async (t) => {
    const { w, root } = page(
      t,
      '<button type="button" class="formOperate-remove">Remove entry</button>',
    );
    let removals = 0;
    w.document.querySelector("button").onclick = () => removals++;
    if (!queue) w.pageLifetime.stop();
    Object.assign(w, {
      jobsFormatFullName: () => "Ada",
      jobsProfileWebsiteEntries: () => [],
      jobsFindXPath: (path) =>
        w.document.evaluate(path, w.document, null, 9, null).singleNodeValue,
    });

    await w.JobsFormPipeline.within(
      { root, ledger: w.JobsFormPipeline.ledger(root), canProceed: () => run },
      () =>
        w.tiktokFillApplication(
          {
            nameData: {},
            contactData: {},
            websiteData: {},
            employmentData: {},
          },
          () => run,
          root,
        ),
    );
    assert.equal(removals, 0);
  });

test("ordinary next tolerates unreadable completed widgets, submit and real validation stay strict", async (t) => {
  const { w, root } = page(
    t,
    '<label>Name<input id="name" required value="Kept"></label><label>Widget<div contenteditable="true" role="textbox">Existing website value</div></label>',
  );
  const reader = w.JobsControlFields.create(w.document, () => root);
  const next = reader.state({ next: true });
  assert.equal(next.ready, true);
  root.querySelector("#name").setAttribute("aria-invalid", "true");
  assert.equal(reader.state({ next: true }).ready, false);
  assert.equal(reader.state().ready, false);
});

test("an in-scope radio selection cannot implicitly clear a checked peer on another step", async (t) => {
  const { w, root } = page(
    t,
    '<section><fieldset><legend>Track</legend><label><input name="track" type="radio">Studio</label><label><input name="track" type="radio">Lab</label></fieldset></section><label>Other<input type="radio" name="track" checked></label>',
  );
  const scope = root.querySelector("section"),
    other = root.lastElementChild.querySelector("input");
  for (const answer of [
    { value: "Lab" },
    { checked: true },
    { specs: [{ tiers: [["Studio"]] }] },
  ]) {
    const result = await w.JobsFormPipeline.write(
      scope.querySelector("input"),
      answer,
      { root: scope, decider: "binding:track" },
    );
    assert.equal(result.ok, false);
    assert.equal(other.checked, true);
    assert.equal(scope.querySelector(":checked"), null);
  }
});

test("a binding cannot claim a replacement that changed the answer on blur", async (t) => {
  const { w, root } = page(t, firstName);
  const old = root.querySelector("input");
  const book = w.JobsFormPipeline.ledger(root);
  old.addEventListener(
    "focusout",
    () => {
      const next = old.cloneNode();
      next.value = "Other";
      old.replaceWith(next);
    },
    { once: true },
  );
  const result = await w.JobsFormPipeline.write(
    old,
    { specs: ["Ada"] },
    { root, ledger: book, decider: "binding:first" },
  );
  const next = root.querySelector("input");
  assert.notEqual(next, old);
  assert.equal(next.value, "Other");
  assert.equal(result.ok, false);
  assert.equal(book.peek(next).state, "abstained");
});
