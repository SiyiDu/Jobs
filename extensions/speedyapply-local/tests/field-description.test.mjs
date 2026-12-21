import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

function fixture(t, html, url = "https://fixture.myworkdayjobs.com/apply") {
  const w = new JSDOM(`<form>${html}</form>`, {
    url,
  }).window;
  t.after(() => w.close());
  const root = w.document.querySelector("form");
  const reader = JobsControlFields.create(w.document, () => root);
  return { w, root, reader };
}

test("Greenhouse links each visible question description by field id without reading the select or adjacent fields", (t) => {
  const { w, root, reader } = fixture(
    t,
    `<div class="application--questions">
      <div class="field-wrapper">
        <div class="select"><label for="question_1">Site*</label>
          <div class="select__single-value">Previous selection</div>
          <input role="combobox" id="question_1" aria-describedby="question_1-error">
          <span class="helper-text--error" id="question_1-error">Required</span>
        </div>
        <div class="body body__secondary">
          <div class="question-description" id="question_1-description"><p>Can you attend <b>in person</b> on Fridays?&nbsp;</p></div>
        </div>
      </div>
      <div class="field-wrapper">
        <label for="question_2">Site*</label><input id="question_2" aria-describedby="question_2-description">
        <div class="question-description" id="question_2-description">List your preferred offices.</div>
      </div>
      <div class="field-wrapper">
        <label for="question_3">Site*</label><input id="question_3">
        <div class="question-description" id="question_4-description">Another question.</div>
      </div>
    </div>`,
    "https://job-boards.greenhouse.io/fixture/jobs/1",
  );
  const rows = reader.scan();
  const expected = [
    "Can you attend in person on Fridays?",
    "List your preferred offices.",
    "",
  ];
  assert.deepEqual(
    Array.from(rows, (row) => row.description),
    expected,
  );
  const questions = JobsControlFields.describeQuestions(
    rows.map(({ node }) => ({ node })),
    { root },
  );
  assert.deepEqual(
    Array.from(questions, (item) => item.description),
    expected,
  );
  root.querySelector(".question-description").hidden = true;
  assert.equal(reader.scan()[0].description, "");
});

test("explicit description references stay in their own shadow tree", (t) => {
  const h = fixture(
    t,
    '<p id="help">Wrong document description</p><div id="host"></div>',
  );
  const shadow = h.w.document
    .getElementById("host")
    .attachShadow({ mode: "open" });
  shadow.innerHTML =
    '<p id="help">Shadow description</p><label>I agree<input type="checkbox" aria-describedby="help"></label>';
  const reader = JobsControlFields.create(h.w.document, () => shadow);
  assert.equal(reader.scan()[0].description, "Shadow description");
});
