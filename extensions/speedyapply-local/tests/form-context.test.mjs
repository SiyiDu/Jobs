import { answerContextForRow } from "../src/custom/field-description.js";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { captureFormDocument } from "../src/custom/form-context.js";

import { JobsControlFields } from "../src/custom/control-fields.js";

function fixture(t, html, url = "https://fixture.icims.com/forms") {
  const w = new JSDOM(
    `<nav>Outside navigation</nav><form>${html}</form><footer>Outside footer</footer>`,
    {
      url,
    },
  ).window;
  t.after(() => w.close());
  const root = w.document.querySelector("form");
  const reader = JobsControlFields.create(w.document, () => root);
  return { w, root, reader };
}

test("untouched checkbox defaults are not negative answers in model context", (t) => {
  const f = fixture(
    t,
    '<label>Required acknowledgement<input id="required" type="checkbox" required></label><label>Optional preference<input id="optional" type="checkbox"></label><label>Selected preference<input type="checkbox" checked></label><label>Custom preference<span role="checkbox" aria-checked="false" tabindex="0"></span></label><label>Explicit choice<select><option value="no" selected>No</option></select></label>',
  );
  const fields = captureFormDocument(f.root, f.reader).fields;
  assert.deepEqual(
    fields
      .filter((field) => /checkbox/.test(field.type))
      .map((field) => field.answer),
    ["", "", "Yes", ""],
  );
  assert.equal(
    fields.find((field) => field.type === "select-one").answer,
    "No",
  );
  const optional = f.root.querySelector("#optional");
  const ledger = {
    outcome: (node) => ({ state: node === optional ? "decided" : "open" }),
  };
  const explicit = captureFormDocument(f.root, f.reader, [], ledger);
  const negative = explicit.fields.find(
    (field) => field.question === "Optional preference",
  );
  assert.equal(negative.answer, "No", "a recorded negative remains context");
  assert.equal(
    captureFormDocument(
      f.root,
      f.reader,
      [{ field: negative }],
      ledger,
    ).fields.find((field) => field.fieldId === negative.fieldId).answer,
    "",
    "a field being asked again cannot supply its own old answer as evidence",
  );
});

test("a shared pay unit belongs to the scanned requirement used for writing and saved answers", (t) => {
  const f = fixture(
    t,
    "<h2>Pay</h2><p>Enter annual amounts</p><div><label>Expected compensation<input required></label></div>",
  );
  const field = () => f.reader.scan()[0];
  assert.match(answerContextForRow(field()).description, /annual amounts/);
  f.root.querySelector("p").textContent = "Enter monthly amounts";
  assert.match(answerContextForRow(field()).description, /monthly amounts/);
  assert.doesNotMatch(answerContextForRow(field()).description, /annual/);
});

test("explicit help cannot qualify a sibling answer through the shared instructions", (t) => {
  const f = fixture(
    t,
    '<p id="unit">Only numbers are accepted.</p><label>Pay<input aria-describedby="unit"></label><label>Comment<input></label>',
  );
  const [pay, comment] = f.reader.scan();
  assert.match(answerContextForRow(pay).description, /Only numbers/);
  assert.equal(answerContextForRow(comment).description, undefined);
});
