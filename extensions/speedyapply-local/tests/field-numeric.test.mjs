import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { questionTypeRuntime } from "./helpers/question-types.mjs";

import { prepareAnswerBatch } from "../src/custom/prepare-answers.js";
const pageSource = await formSource();

function fixture(t, html, url = "https://jobs.example.test/apply") {
  const w = new JSDOM(`<form>${html}</form>`, {
    url,
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  w.eval(pageSource);
  w.chrome = questionTypeRuntime();
  const root = w.document.querySelector("form");
  return {
    w,
    root,
    reader: w.JobsControlFields.create(w.document, () => root, { write: true }),
  };
}

test("sensitive labels filter typed values but preserve choices", (t) => {
  const h = fixture(t, `
    <label>Password<input type="text"></label>
    <label>Code<input type="number" autocomplete="one-time-code"></label>
    <label>Verification code<textarea></textarea></label>
    <label>Login<input type="password"></label>
    <input role="combobox" aria-label="Verification code">
    <button type="button" role="combobox" aria-label="Password reset method">Email</button>
    <fieldset><legend>Have a social security number?</legend>
      <label><input type="radio" name="ssn" value="yes">Yes</label>
      <label><input type="radio" name="ssn" value="no">No</label>
    </fieldset>
    <label>Password reset method<select><option>Email</option></select></label>
    <label><input type="checkbox">Allow one-time verification codes</label>
  `);
  const rows = h.reader.scan();
  assert.equal(rows.find((row) => row.public.type === "combobox")?.node.tagName, "BUTTON");
  assert.deepEqual(
    Array.from(rows, (row) => row.public.type).sort(),
    ["checkbox", "combobox", "radio", "select-one"],
  );
});

test("numeric amount stays numeric through scan, first-pass rules and supplemental request", async (t) => {
  const h = fixture(
    t,
    `<fieldset><legend>What is your desired salary?</legend>
    <label>Currency<select><option value="USD">USD</option></select></label>
    <label>Amount (Numbers only)<input id="amount" required></label>
    <label>Time Frame<select><option value="annual">Year</option></select></label>
  </fieldset>`,
  );
  let events = 0;
  for (const type of ["focus", "click", "input", "change"])
    h.root.addEventListener(type, () => events++);
  const row = h.reader.scan().find((row) => row.node.id === "amount");
  assert.match(row.public.question, /Amount \(Numbers only\)/);
  assert.equal(row.public.type, "number");
  assert.equal(row.node.type, "text", "do not mutate the site's native input");
  const [question] = h.w.JobsControlFields.describeQuestions(
    [{ node: row.node, question: "Salary expectations", type: "text" }],
    { root: h.root },
  );
  assert.equal(question.type, "number");
  assert.equal(question.inputType, "number");
  const results = await h.w.JobsAnswerResolver.resolve([question], {
    applicationData: { salaryPreference: "negotiable" },
  });
  assert.equal(results.length, 0, "a preference is not a numeric amount");
  const [submitted] = await prepareAnswerBatch([row], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    leave() {
      assert.fail("numeric text input should be answerable");
    },
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  assert.equal(row.node.value, "");
  assert.equal(events, 0);
});

test("a site-rejected text answer restores the previous value and leaves any later edit alone", async (t) => {
  const h = fixture(
    t,
    `
    <div class="input-row"><label for="duration">Duration available</label><input id="duration"></div>`,
    "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Example/job/23/apply/section/1",
  );

  const input = h.root.querySelector("input");
  const values = [];
  input.addEventListener("input", () => values.push(input.value));
  input.addEventListener("focusout", () => {
    input.parentElement.querySelector(".input-row__validation")?.remove();
    input.parentElement.classList.toggle(
      "input-row--invalid",
      input.value === "Long-term",
    );
    if (input.value === "Long-term")
      input.insertAdjacentHTML(
        "afterend",
        '<span class="input-row__validation">Enter a whole number.</span>',
      );
  });
  for (const before of ["", "6"]) {
    input.value = before;
    await assert.rejects(
      h.reader.apply(h.reader.field(input), "Long-term", undefined, {
        replace: !!before,
      }),
      /fails validation/,
    );
    assert.equal(input.value, before);
    assert.equal(h.reader.field(input).public.type, "number");
    assert.equal(h.reader.field(input).public.invalid, false);
  }
  assert.deepEqual(values, ["Long-term", "", "Long-term", "6"]);
  input.addEventListener(
    "focusout",
    () => {
      input.value = "9";
    },
    { once: true },
  );
  await assert.rejects(
    h.reader.apply(h.reader.field(input), "Long-term", undefined, {
      replace: true,
    }),
    /fails validation/,
  );
  assert.equal(input.value, "9");
});

test("numeric patterns do not turn formatted identifiers into scalar numbers", (t) => {
  const h = fixture(
    t,
    String.raw`
    <label>Reference<input id="zip" pattern="\d{5}(-\d{4})?"></label>
    <label>Reference<input id="any" pattern="[0-9]+."></label>
    <label>Reference<input id="alternatives" pattern="[0-9]+|letters"></label>
    <label>Value<input id="signed" pattern="^[+-]?[0-9]+(\.[0-9]{1,2})?$"></label>
    <label>Value<input id="integer" pattern="^\d{1,8}$"></label>`,
  );
  const types = Object.fromEntries(
    h.reader.scan().map((row) => [row.node.id, row.public.type]),
  );
  for (const id of ["zip", "any", "alternatives"])
    assert.equal(types[id], "text", id);
  for (const id of ["signed", "integer"]) assert.equal(types[id], "number", id);
});
