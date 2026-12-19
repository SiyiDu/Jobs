import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readerSource } from "../scripts/reader-source.mjs";

// Component readings observed on real pages, kept as synthetic markup.
function read(origin, html, prepare = () => {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: origin,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  try {
    const w = dom.window;
    w.TextEncoder = TextEncoder;
    w.CSS = {
      escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c),
    };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.eval(readerSource);
    prepare(w.document);
    const target = w.document.querySelector("[data-target]");
    const matches = w.JobsControlFields.create(w.document)
      .scan()
      .filter(
        (r) =>
          r.node === target ||
          r.group?.includes(target) ||
          r.node.contains(target),
      );
    assert.equal(matches.length, 1, "the target is read as one field");
    const row = matches[0].public;
    return {
      kind: row.type,
      component: row.component || "unknown",
      required: !!row.required,
      hasValue: !!row.filled,
      invalid: !!row.invalid,
      completion: w.JobsControlFields.completion(row),
    };
  } finally {
    dom.window.close();
  }
}

test("a Workday checkbox group that allows one choice reads as a required empty radio", () => {
  const option = (label) =>
    `<label><input name="fixture-id-1" type="checkbox" aria-required="true">${label}</label>`;
  assert.deepEqual(
    read(
      "https://example.myworkdayjobs.com",
      `<fieldset data-target data-automation-id="disability-CheckboxGroup">
        <legend>Select one: Fixture text 1 *</legend>
        ${option("Fixture text 2")}${option("Fixture text 3")}
      </fieldset>`,
    ),
    {
      kind: "radio",
      component: "radio",
      required: true,
      hasValue: false,
      invalid: false,
      completion: "required-empty",
    },
  );
});

test("Greenhouse search text in a react-select input is not a committed answer", () => {
  assert.deepEqual(
    read(
      "https://job-boards.greenhouse.io",
      `<div class="field"><div class="select">
        <label for="fixture-id-2">Fixture text 2 *</label>
        <div class="select__value-container">
          <input data-target id="fixture-id-2" aria-controls="fixture-id-1"
            role="combobox" aria-required="true" class="select__input">
        </div>
      </div></div>
      <div id="fixture-id-1" role="listbox"><div role="option">Fixture text 1</div></div>`,
      (doc) => {
        doc.getElementById("fixture-id-2").value = "Fixture value";
      },
    ),
    {
      kind: "combobox",
      component: "react-select",
      required: true,
      hasValue: false,
      invalid: false,
      completion: "required-empty",
    },
  );
});

test("Avature scans a whole document before a form root has been selected", () => {
  const row = read(
    "https://example.avature.net/careers",
    '<form class="tpt_wizard"><label>Role<input class="WizardFieldInput" required data-target></label></form>',
  );
  assert.equal(row.required, true);
  assert.equal(row.hasValue, false);
});
