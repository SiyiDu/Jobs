import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readRuntime } from "./helpers/runtime-source.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import { typedAnswer } from "./helpers/typed-answer.mjs";
import { prepareAnswerBatch } from "../src/custom/prepare-answers.js";

const source = await readRuntime("src/custom/control-fields.js");
function fixture(t, html, url = "https://jobs.example.test/apply") {
  const w = new JSDOM(`<form>${html}</form>`, {
    url,
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  w.eval(source);
  installAnswerResolver(w);
  const root = w.document.querySelector("form");
  return {
    w,
    root,
    reader: w.JobsControlFields.create(w.document, () => root, { write: true }),
  };
}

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
  for (const salaryPreference of ["posted_range", "negotiable"]) {
    const results = await h.w.JobsAnswerResolver.resolve([question], {
      applicationData: { salaryPreference },
    });
    assert.equal(results.length, 0, "a preference is not a numeric amount");
  }
  const [submitted] = await prepareAnswerBatch([row], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    isChoice: () => false,
    leave() {
      assert.fail("numeric text input should be answerable");
    },
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  assert.equal(row.node.value, "");
  assert.equal(events, 0);
});

test("Breezy's text amount carries numeric semantics while period and prose questions stay distinct", async (t) => {
  const h = fixture(
    t,
    `
    <input name="cSalary" ng-model="candidate.salary.salary" type="text" ng-change="stripNonNumeric()" placeholder="期望薪资" required>
    <select ng-model="candidate.salary.period" required><option value="yearly">Yearly</option></select>
    <label>What is your salary expectation?<input id="prose" required></label>`,
    "https://fixture.breezy.hr/p/role/apply",
  );
  const rows = h.reader.scan(),
    amount = rows.find((r) => r.node.name === "cSalary"),
    period = rows.find((r) => r.node.tagName === "SELECT");
  assert.equal(amount.public.type, "number");
  assert.equal(amount.node.type, "text", "the website input stays untouched");
  assert.equal(period.public.question, "Salary period");
  assert.equal(period.public.completion, "filled");
  assert.equal(h.w.JobsControlFields.blocksCompletion(period.public), false);
  assert.equal(rows.find((r) => r.node.id === "prose").public.type, "text");
  const [question] = h.w.JobsControlFields.describeQuestions(
    [{ node: amount.node, question: "Salary expectations", type: "text" }],
    { root: h.root },
  );
  const p = { applicationData: { salaryPreference: "posted_range" } };
  assert.equal((await h.w.JobsAnswerResolver.resolve([question], p)).length, 0);
  assert.ok(
    typedAnswer(h.w.JobsProfileAnswers, "What is your salary expectation?", p)
      ?.answer,
  );
  const [submitted] = await prepareAnswerBatch([amount], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    isChoice: () => false,
    leave() {
      assert.fail("amount must reach the chooser");
    },
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  assert.equal(
    amount.node.value,
    "",
    "a preference must not become an invented amount",
  );
});

test("Oracle extra-information single rates reach the first answer request as numbers", async (t) => {
  const row = (id, label, control = "input") =>
    `<div class="input-row input-row--text">
      <form-element-label><label class="input-row__label" for="${id}">${label}</label></form-element-label>
      <div class="input-row__control-container">
        <${control} class="input-row__control" id="${id}" aria-required="true" aria-describedby="${id}-error">${control === "textarea" ? "</textarea>" : ""}
      </div>
    </div>`;
  const question = "What is your expected hourly rate?";
  const h = fixture(
    t,
    `<div class="apply-flow-block--extra-information">
      <div role="region" aria-label="Salary Information "><form-builder>
        ${row("rate", question)}
        ${row("wage", "Desired hourly wage")}
        ${row("range", "What is your expected hourly rate range?")}
        ${row("optional", "Expected hourly rate or negotiable")}
        ${row("currency", "Hourly rate currency")}
        ${row("details", question, "textarea")}
        ${row("other", "Additional information")}
      </form-builder></div>
    </div>${row("ordinary", question)}`,
    "https://example.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
  );
  h.w.eval(await readRuntime("src/custom/oracle-controls.js"));
  const read = (id) => h.reader.scan().find((item) => item.node.id === id);
  const rate = read("rate");
  assert.equal(rate.public.type, "number");
  assert.equal(rate.node.type, "text");
  assert.equal(read("wage").public.type, "number");
  for (const id of ["range", "optional", "currency", "ordinary", "other"])
    assert.equal(read(id).public.type, "text", id);
  assert.equal(read("details").public.type, "textarea");
  const [submitted] = await prepareAnswerBatch([rate], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    isChoice: () => false,
    leave: assert.fail,
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  assert.equal(submitted.field.question, question);
  assert.equal(submitted.field.section, "Salary Information");
  assert.equal(rate.node.value, "");
  rate.node.value = "42.50";
  assert.equal(read("rate").public.completion, "filled");
  rate.node.closest(".input-row").classList.add("input-row--invalid");
  assert.equal(read("rate").public.completion, "invalid");
  const other = read("other").node;
  other.insertAdjacentHTML(
    "afterend",
    '<span class="input-row__validation">Enter a valid number. Use a dot as a separator.</span>',
  );
  assert.equal(read("other").public.type, "number");
  assert.equal(read("range").public.type, "text");
});

test("Oracle relocation length reaches the first answer request with a whole-number constraint", async (t) => {
  const h = fixture(
    t,
    `
    <section role="region" aria-label="Work Preferences">
      <div class="input-row"><label for="length">Length of Willing to Relocate</label><input id="length"></div>
      <div class="input-row"><label for="reason">Relocation Reason</label><input id="reason"></div>
    </section>`,
    "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Example/job/23/apply/section/1",
  );
  const read = (id) => h.reader.field(h.root.querySelector("#" + id));
  const row = read("length");
  assert.equal(row.public.type, "number");
  assert.equal(row.node.type, "text");
  assert.equal(read("reason").public.type, "text");
  const [submission] = await prepareAnswerBatch([row], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    isChoice: () => false,
    leave: assert.fail,
    note() {},
  });
  assert.equal(submission.field.type, "number");
  assert.match(submission.field.description, /whole number/);
  let edits = 0;
  row.node.addEventListener("input", () => edits++);
  for (const invalid of ["Long-term", "长期", "2.5", "12 months"]) {
    await assert.rejects(
      h.reader.apply(read("length"), invalid),
      /whole number/,
    );
    assert.equal(row.node.value, "");
  }
  assert.equal(edits, 0);
  await h.reader.apply(read("length"), "12");
  assert.equal(row.node.value, "12");
});

test("a site-rejected text answer restores the previous value and leaves any later edit alone", async (t) => {
  const h = fixture(
    t,
    `
    <div class="input-row"><label for="duration">Duration available</label><input id="duration"></div>`,
    "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Example/job/23/apply/section/1",
  );
  h.w.eval(await readRuntime("src/custom/oracle-controls.js"));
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

test("unlabelled native selections remain readable without becoming answerable", (t) => {
  const h = fixture(
    t,
    '<select required><option value="">Choose</option><option value="night" selected>Night</option></select><input required value="fixture">',
  );
  let rows = h.reader.scan();
  for (const row of rows) {
    assert.equal(row.public.question, "Unlabelled control");
    assert.equal(row.public.supported, false);
    assert.equal(row.public.capabilities.read, true);
    assert.equal(row.public.completion, "filled");
    assert.equal(h.w.JobsControlFields.blocksCompletion(row.public), false);
  }
  rows[0].node.value = "";
  rows[1].node.setCustomValidity("Rejected by site");
  rows = h.reader.scan();
  assert.ok(
    rows.every((row) => h.w.JobsControlFields.blocksCompletion(row.public)),
    "blank or invalid required fields still block",
  );
});

test("numeric semantics use only the field's own help and numeric widget attributes", (t) => {
  const h = fixture(
    t,
    `<p id="numeric-help">Only numbers are accepted.</p>
    <label>Expected compensation<input id="help" aria-describedby="numeric-help"></label>
    <label>Comment<input id="other"></label>
    <label>Quantity<input id="spin" role="spinbutton"></label>
    <label>Reference<input id="digits" pattern="[0-9]+"></label>
    <label>Measurement<input id="decimal" pattern="-?\\d+(?:\\.\\d+)?"></label>
    <label>Code<input id="keyboard" inputmode="numeric"></label>
    <label>Phone (digits only)<input id="phone" type="tel" inputmode="numeric"></label>
    <label>Start date<input id="date" type="date"></label>
    <label>Choice (Numbers only)<select id="choice"><option>One</option></select></label>
    <label>Reference<input id="mixed" pattern="[A-Z0-9]+"></label>`,
  );
  const rows = h.reader.scan();
  const types = Object.fromEntries(
    rows.map((row) => [row.node.id, row.public.type]),
  );
  for (const id of ["help", "spin", "digits", "decimal"])
    assert.equal(types[id], "number", id);
  for (const id of ["other", "keyboard", "mixed"])
    assert.equal(types[id], "text", id);
  assert.equal(types.phone, "tel");
  assert.equal(types.date, "date");
  assert.equal(types.choice, "select-one");
  assert.equal(h.w.document.getElementById("digits").value, "");
});

test("local numeric formatting works for direct collectors as well as scanned controls", (t) => {
  const h = fixture(t, "");
  const api = h.w.JobsProfileAnswers;
  const fixed = {
    applicationData: {
      salaryPreference: "custom",
      salaryCurrency: "USD",
      salaryBaseRange: "100000-120000",
    },
  };
  for (const hint of [
    "Numbers only",
    "Number only",
    "Digits only",
    "Only numbers",
    "Numeric value",
  ]) {
    const question = `Expected annual base salary in USD (${hint})`;
    assert.equal(
      typedAnswer(api, question, fixed, { inputType: "text" })?.answer,
      "110000",
      hint,
    );
  }
  for (const salaryPreference of ["posted_range", "negotiable"]) {
    const p = { applicationData: { salaryPreference } };
    const limited = typedAnswer(api, "Salary expectations (Numbers only)", p, {
      inputType: "text",
    });
    assert.equal(limited?.answer, null);
    assert.equal(limited?.reason, "salary_amount_unspecified");
    assert.ok(typedAnswer(api, "Salary expectations", p)?.answer);
  }
});

test("numeric wording does not narrow mixed text or option questions", (t) => {
  const h = fixture(
    t,
    `<label>Use letters and numbers only<input id="mixed"></label>
    <label>Do not enter numbers only<input id="negative"></label>
    <label>Only numbers or letters are accepted<input id="alternatives"></label>
    <label>Phone number<input id="ordinary"></label>`,
  );
  for (const row of h.reader.scan())
    assert.equal(row.public.type, "text", row.node.id);
});

test("field-linked validation reveals numeric meaning without changing the question or help", (t) => {
  const h = fixture(
    t,
    '<div><label for="amount">What are your current compensation requirements?*</label>' +
      '<input id="amount" required aria-describedby="amount-error" aria-invalid="true"></div>' +
      '<p role="alert" id="amount-error">Please enter a number using only the digits 0 to 9 with a value between -2147483648 and 2147483647. Do not include any commas, decimals, or letters.</p>' +
      '<label>Comment<input id="comment"></label>',
  );
  let row = h.reader.scan().find((row) => row.node.id === "amount");
  assert.equal(row.public.type, "number");
  assert.equal(row.description, "");
  assert.equal(
    row.public.question,
    "What are your current compensation requirements?*",
  );
  assert.equal(
    h.reader.scan().find((row) => row.node.id === "comment").public.type,
    "text",
  );
  h.w.document.getElementById("amount-error").remove();
  row.node.removeAttribute("aria-invalid");
  row = h.reader.scan().find((row) => row.node.id === "amount");
  assert.equal(
    row.public.type,
    "number",
    "the constraint survives a successful value/error update",
  );
  h.root.querySelector('label[for="amount"]').textContent =
    "Free text explanation";
  assert.equal(
    h.reader.scan().find((row) => row.node.id === "amount").public.type,
    "text",
    "a reused control with a different question does not inherit the constraint",
  );
});

test("local inline validation is scoped to a single control and does not narrow its neighbors", (t) => {
  const h = fixture(
    t,
    '<div><p class="error-message">Enter a valid number.</p>' +
      '<label>Measurement<input id="measurement"></label></div>' +
      '<div><label>Comment<input id="comment"></label></div>' +
      '<div role="alert">A different form field needs numbers only.</div>',
  );
  const rows = h.reader.scan();
  assert.equal(
    rows.find((row) => row.node.id === "measurement").public.type,
    "number",
  );
  assert.equal(
    rows.find((row) => row.node.id === "comment").public.type,
    "text",
  );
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

test("JazzHR questionnaire amounts reach the chooser as numbers before submission and field errors block beside verification", async (t) => {
  const h = fixture(
    t,
    `
    <div class="form-group"><label for="fee">Consulting fee *</label>
    <input id="fee" required name="resumator-questionnaire[7]" class="resumator-field resumator-textfield-small" type="text"></div>
    <label>Reference<input id="ref" name="resumator-questionnaire[8]" class="resumator-field" value="ABC" type="text"></label>
    <label>Appointment<input id="date" name="resumator-questionnaire[9]" class="resumator-field resumator-textfield-small resumator-datepicker" type="text"></label>
    <label>Postal code<input id="postal" class="resumator-field resumator-textfield-small" type="text"></label>
    <iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?size=normal"></iframe>`,
    "https://fixture.applytojob.com/apply/example",
  );
  const read = (id) => h.reader.scan().find((row) => row.node.id === id);
  let fee = read("fee");
  assert.equal(fee.public.type, "number");
  assert.equal(read("ref").public.type, "text");
  assert.notEqual(read("date").public.type, "number");
  assert.equal(read("postal").public.type, "text");
  const [submitted] = await prepareAnswerBatch([fee], {
    book: { entry: () => ({}), peek: () => ({ state: "open" }) },
    reader: h.reader,
    binding: async () => {},
    operation: {},
    current: () => true,
    assertCurrent() {},
    isChoice: () => false,
    leave() {
      assert.fail();
    },
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  fee.node.value = "30–50 per hour";
  assert.equal(
    read("fee").public.completion,
    "invalid",
    "a restored range cannot pass a fresh pre-submit check",
  );
  fee.node.insertAdjacentHTML(
    "beforebegin",
    '<div id="div_error_resumator-questionnaire[7]" class="dv_error"><span>Your answer must be a number.</span></div>',
  );
  fee = read("fee");
  assert.equal(fee.public.completion, "invalid");
  assert.equal(read("ref").public.invalid, false);
  assert.equal(h.reader.state().phase, "human-verification");
  assert.equal(h.reader.state().readyExceptVerification, false);
  fee.node.value = "40.50";
  assert.equal(
    read("fee").public.invalid,
    true,
    "a visible field error still needs attention",
  );
  fee.node.previousElementSibling.remove();
  assert.equal(h.reader.state().readyExceptVerification, true);
});

test("a site's scalar requirement applies only to the field it describes", (t) => {
  const h = fixture(
    t,
    `<div><label>Weight<input id="weight"></label><span role="alert">Your answer must be a number.</span></div>
    <label>An identifier must be a number or a word<input id="mixed"></label>
    <label>Display name must not be a number<input id="name"></label>`,
  );
  const types = Object.fromEntries(
    h.reader.scan().map((row) => [row.node.id, row.public.type]),
  );
  assert.deepEqual(types, { weight: "number", mixed: "text", name: "text" });
});
