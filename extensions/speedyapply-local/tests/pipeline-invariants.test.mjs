import { readTestModule } from "./helpers/module-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";
// The architecture's promises as direct assertions (from the 2026-09-25 audit):
// a field keeps one decider across a re-render, a value the page dropped was
// not kept, and a cancelled run takes no page action.
const scripts = await readCustomModules([
  "dom-wait",
  "control-fields",
  "workday-controls",
]);
const tiktok = await readTestModule("source/content/adapters/tiktok.js");
function page(t, html) {
  const w = new JSDOM("<form>" + html + "</form>", {
    url: "https://fixture.myworkdayjobs.com/apply",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  scripts.forEach((code) => w.eval(code));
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

test("an absolute XPath selects an in-scope result instead of the first form", async (t) => {
  const { w, root } = page(t, '<label>Name<input name="name"></label>');
  const outside = w.document.createElement("input");
  outside.name = "name";
  root.before(outside);
  await w.JobsFormPipeline.within(
    { root, ledger: w.JobsFormPipeline.ledger(root) },
    () =>
      w.JobsFormPipeline.bind([
        { name: "name", find: '//input[@name="name"]', answer: "Inside" },
      ]),
  );
  assert.equal(root.querySelector("input").value, "Inside");
  assert.equal(outside.value, "");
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

test("an empty field was not kept, including a value the site drops before the check", async (t) => {
  const { w, root } = page(
    t,
    '<div data-automation-id="formField-age"><label for="age">Age*</label><button type="button" id="age" aria-haspopup="listbox">Select One</button></div>',
  );
  const node = w.document.getElementById("age");
  w.JobsWorkdayControls.listbox(node);
  assert.equal(await w.JobsFormPipeline.held(root, node), false);
  node.onclick = () => {
    node.setAttribute("aria-controls", "choices");
    w.document.body.insertAdjacentHTML(
      "beforeend",
      '<ul id="choices" role="listbox"><li role="option">Yes</li></ul>',
    );
    w.document.querySelector('[role="option"]').onclick = () => {
      node.textContent = "Yes";
    };
  };
  // The site resets the value when its list closes.
  node.onkeydown = (event) => {
    if (event.key === "Escape") {
      node.textContent = "Select One";
      w.document.getElementById("choices")?.remove();
    }
  };
  const book = w.JobsFormPipeline.ledger(root);
  const result = await w.JobsFormPipeline.write(
    node,
    { specs: [w.JobsProfileAnswers.literalSpec("known-answer", "Yes")] },
    { ledger: book, root, decider: "rule" },
  );
  assert.equal(result.ok, false);
  assert.equal(book.peek(node).state, "abstained");
  assert.equal(
    w.JobsControlFields.create(w.document, () => root).scan()[0].public.filled,
    false,
  );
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
    w.eval(tiktok);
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

test("outside a fill, and inside a live one, page actions are allowed", async (t) => {
  const { w, root } = page(t, '<button type="button">Go</button>');
  let clicks = 0;
  const button = w.document.querySelector("button");
  button.onclick = () => clicks++;
  assert.equal(w.JobsPageActions.click(button), true);
  await w.JobsFormPipeline.within(
    { root, ledger: w.JobsFormPipeline.ledger(root), canProceed: () => true },
    () => w.JobsPageActions.click(button),
  );
  assert.equal(clicks, 2);
});

test("a field is decided once: reading its options for AI never asks the rules again", async (t) => {
  const { adapterPage } = await import("./helpers/adapter-run.mjs");
  const question = "Are you at least 18 years of age?";
  const p = await adapterPage(t, {
    url: "https://fixture.myworkdayjobs.com/apply",
    html: `<form><div data-automation-id="formField-age"><label for="age">${question}*</label><button type="button" id="age" aria-haspopup="listbox" aria-label="${question} Select One Required">Select One</button></div></form>`,
    ai: (field) => ({ state: "answer", value: "Yes", needsConfirmation: true }),
  });
  const node = p.doc.getElementById("age");
  p.w.JobsWorkdayControls.listbox(node);
  node.onclick = () => {
    node.setAttribute("aria-controls", "choices");
    p.doc.getElementById("choices")?.remove();
    p.doc.body.insertAdjacentHTML(
      "beforeend",
      '<ul id="choices" role="listbox"><li role="option">Yes</li><li role="option">No</li></ul>',
    );
    for (const option of p.doc.querySelectorAll('[role="option"]'))
      option.onclick = () => {
        node.textContent = option.textContent;
        p.doc.getElementById("choices").remove();
      };
  };
  node.onkeydown = (event) => {
    if (event.key === "Escape") p.doc.getElementById("choices")?.remove();
  };
  const rules = p.w.JobsProfileAnswers;
  const asked = [];
  p.w.JobsProfileAnswers = {
    ...rules,
    resolve(text, profile, context) {
      if (String(text).startsWith(question))
        asked.push(context?.questionType ?? "exact label");
      return rules.resolve(text, profile, context);
    },
  };
  await p.fill(() => {});
  assert.equal(p.requests.length, 1, "the field reached AI with its options");
  assert.deepEqual(
    Array.from(p.requests[0].fields[0].options, (option) => option.label),
    ["Yes", "No"],
  );
  assert.deepEqual(
    asked,
    ["exact label", "age_minimum"],
    "the rules were asked by label and by the named type, then never again",
  );
});

test("keeping a value on a quiet page reads the field twice, not on every tick", async (t) => {
  const { w, root } = page(
    t,
    '<div data-automation-id="formField-age"><label for="age">Age*</label><button type="button" id="age" aria-haspopup="listbox">Yes</button></div>',
  );
  const node = w.document.getElementById("age");
  w.JobsWorkdayControls.listbox(node);
  const before = w.JobsControlFields.scans();
  assert.equal(await w.JobsFormPipeline.held(root, node), true);
  assert(
    w.JobsControlFields.scans() - before <= 2,
    "scans: " + (w.JobsControlFields.scans() - before),
  );
});

for (const outcome of ["kept", "changed", "dropped", "open", "invalid"])
  test(`a pending dropdown commit is verified from its actual value: ${outcome}`, async (t) => {
    const { w, root } = page(
      t,
      '<div data-automation-id="formField-choice"><label for="choice">Decision*</label><button type="button" id="choice" aria-haspopup="listbox" aria-expanded="true">Yes</button></div>',
    );
    const node = w.document.getElementById("choice");
    w.JobsWorkdayControls.listbox(node);
    w.setTimeout(() => {
      if (outcome === "changed") node.textContent = "No";
      if (outcome === "dropped") node.textContent = "Select One";
      if (outcome === "invalid") node.setAttribute("aria-invalid", "true");
      if (outcome !== "open") node.removeAttribute("aria-expanded");
    }, 20);
    const result = await w.JobsFormPipeline.held(root, node, {
      quiet: 40,
      timeout: 150,
    });
    assert.equal(result, outcome === "kept");
  });

test("a duplicate binding fails only that write and later fields still fill", async (t) => {
  const { w, root } = page(
    t,
    '<label>First<input id="a"></label><label>Second<input id="b"></label>',
  );
  const book = w.JobsFormPipeline.ledger(root);
  await w.JobsFormPipeline.within(
    { root, ledger: book, canProceed: () => true },
    () =>
      w.JobsFormPipeline.bind([
        { name: "first", find: () => root.querySelector("#a"), answer: "One" },
        {
          name: "duplicate",
          find: () => root.querySelector("#a"),
          answer: "Wrong",
          replace: true,
        },
        { name: "second", find: () => root.querySelector("#b"), answer: "Two" },
      ]),
  );
  assert.equal(root.querySelector("#a").value, "One");
  assert.equal(root.querySelector("#b").value, "Two");
  assert.equal(book.peek(root.querySelector("#a")).decider, "binding:first");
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

for (const visibility of ["visible", "hidden"])
  test(`a dropdown that commits after the usual wait is judged by page visibility: ${visibility}`, async (t) => {
    const { w, root } = page(
      t,
      '<div data-automation-id="formField-choice"><label for="choice">Decision*</label><button type="button" id="choice" aria-haspopup="listbox" aria-expanded="true">Yes</button></div>',
    );
    Object.defineProperty(w.document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const node = w.document.getElementById("choice");
    w.JobsWorkdayControls.listbox(node);
    // A background tab's throttled timers commit the selection late.
    w.setTimeout(() => node.removeAttribute("aria-expanded"), 300);
    const result = await w.JobsFormPipeline.held(root, node, {
      quiet: 40,
      timeout: 150,
    });
    // A visible page that has not settled in time did not keep the value;
    // a hidden page gets its throttled period before being judged.
    assert.equal(result, visibility === "hidden");
  });

test("a field record follows a replacement only when both sides identify one field", (t) => {
  const { w, root } = page(t, "");
  const field = "<label>School<input></label>";
  for (const oldCount of [1, 2, 3])
    for (const newCount of [0, 1, 2, 3]) {
      root.innerHTML = field.repeat(oldCount);
      const book = w.JobsFormPipeline.ledger(root);
      for (const [i, node] of Array.from(
        root.querySelectorAll("input"),
      ).entries()) {
        book.claim(node, "binding:" + i);
        book.decide(node, "binding:" + i);
      }
      root.innerHTML = field.repeat(newCount);
      for (const node of root.querySelectorAll("input")) {
        assert.equal(
          book.peek(node)?.decider,
          oldCount === 1 && newCount === 1 ? "binding:0" : undefined,
          `${oldCount} old, ${newCount} new`,
        );
      }
    }
});

for (const kind of ["checkbox", "radio"]) {
  test(`an unnamed ${kind} cannot take the option of an adjacent named question`, async (t) => {
    const { w, root } = page(
      t,
      `<fieldset><legend>Interests</legend><label><input type="${kind}">Course</label>
      <label><input type="${kind}" name="other">Music</label></fieldset>`,
    );
    const result = await w.JobsFormPipeline.write(
      root.querySelector("input"),
      { specs: [{ tiers: [["Music"]] }] },
      { root, decider: "binding:interest" },
    );
    assert.equal(root.querySelector(":checked"), null);
    assert.equal(result.ok, false);
  });
  test(
    "a " +
      kind +
      " binding cannot select an option outside the active step with the same input name",
    async (t) => {
      const { w, root } = page(
        t,
        `<section><fieldset><legend>Track</legend><label><input name="track" type="${kind}">Studio</label><label><input name="track" type="${kind}">Lab</label></fieldset></section>
 <fieldset><legend>Next record</legend><label><input name="track" type="${kind}">Tour</label></fieldset>`,
      );
      const scope = root.querySelector("section");
      const first = scope.querySelector("input");
      const result = await w.JobsFormPipeline.write(
        first,
        { specs: [{ tiers: [["Tour"]] }] },
        { root: scope, decider: "binding:track" },
      );
      assert.equal(root.querySelector(":checked"), null);
      assert.equal(result.ok, false);
    },
  );
}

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
