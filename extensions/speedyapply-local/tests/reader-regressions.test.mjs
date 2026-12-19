import { adapterPage } from "./helpers/adapter-run.mjs";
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

for (const [component, url, field] of [
  [
    "ashby-saved",
    "https://jobs.ashbyhq.com/fixture/application",
    '<div data-field-path="name"><label for="name">Name</label><input type="text" id="name"></div>',
  ],
  [
    "tinymce",
    "https://careers.example.com/en_US/careers/Register?jobId=1",
    '<div class="fieldSpec"><label for="work" class="WizardFieldLabel">Responsibilities *</label><textarea id="work" style="display:none"></textarea><div class="tox-tinymce"><div class="tox-edit-area"><iframe></iframe></div></div></div>',
  ],
  [
    "select2-multiple",
    "https://careers.example.com/en_US/careers/Register?jobId=1",
    '<label for="choice">Choice</label><select id="choice" class="select2-hidden-accessible" multiple aria-hidden="true"></select><span class="select2-container"><span class="select2-selection--multiple" role="combobox"><input class="select2-search__field" type="search"></span></span>',
  ],
]) {
  test("adapter and offline readers agree on " + component, async (t) => {
    const html = '<form class="tpt_wizard">' + field + "</form>";
    const adapter = await adapterPage(t, { html, url });
    const offline = new JSDOM(html, {
      url,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    });
    t.after(() => offline.window.close());
    offline.window.eval(readerSource);
    function rows(w) {
      const doc = w.document;
      doc
        .querySelector("iframe")
        ?.contentDocument.body.setAttribute("contenteditable", "true");
      return Array.from(
        w.JobsControlFields.create(doc).scan(),
        ({ public: r }) => [
          r.component,
          r.type,
          r.question,
          r.required,
          r.supported,
        ],
      );
    }
    const reference = rows(offline.window);
    assert.deepEqual(
      reference.map((r) => r[0]),
      [component],
    );
    assert.deepEqual(rows(adapter.w), reference);
  });
}
