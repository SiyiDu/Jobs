import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import { prepareAnswerBatch } from "../src/custom/prepare-answers.js";

const source = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
const pages = [
  ["applyFlowPrimaryQuestionsPage", "primaryQuestionnaire"],
  ["applyFlowSecondaryQuestionsPage", "secondaryQuestionnaire"],
  ["applyFlowSupplementaryQuestionsPage", "supplementaryQuestionnaire"],
];
function question(prefix, key, label, control = "input") {
  const id = `${prefix}--${key}`;
  return `<div data-automation-id="formField-${key}" data-fkit-id="${id}">
    <fieldset><label for="${id}">${label}</label><div><div>
      ${control === "input" ? `<input type="text" id="${id}" aria-required="true">` : control}
    </div></div></fieldset></div>`;
}
function fixture(
  t,
  html,
  url = "https://fixture.wd12.myworkdayjobs.com/apply",
) {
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
    reader: w.JobsControlFields.create(w.document, () => root),
  };
}

for (const [page, prefix] of pages) {
  test(`${page} exposes numeric question semantics without changing the native input`, (t) => {
    const h = fixture(
      t,
      `<div data-automation-id="${page}">${question(prefix, "quantity", "How many items?")}</div>`,
    );
    const before = h.root.innerHTML;
    let events = 0;
    for (const event of ["input", "change", "click", "focus"])
      h.root.addEventListener(event, () => events++, true);
    const [row] = h.reader.scan();
    assert.equal(row.public.type, "number");
    assert.equal(row.node.type, "text");
    const [described] = h.w.JobsControlFields.describeQuestions(
      [{ node: row.node, question: "How many items?", type: "text" }],
      { root: h.root },
    );
    assert.equal(described.inputType, "number");
    assert.equal(described.type, "number");
    assert.equal(h.root.innerHTML, before);
    assert.equal(events, 0);
  });
}

test("Workday numeric semantics reach both answer sources and preserve an explicit numeric write", async (t) => {
  const h = fixture(
    t,
    `<div data-automation-id="applyFlowPrimaryQuestionsPage">${question("primaryQuestionnaire", "amount", "What is your desired annual base salary in USD?*")}</div>`,
  );
  const [row] = h.reader.scan();
  const [described] = h.w.JobsControlFields.describeQuestions(
    [{ node: row.node, question: row.public.question, type: "text" }],
    { root: h.root },
  );
  // Calypso NumberInput removes non-digits before its blur handler reads value.
  row.node.addEventListener("input", () => {
    row.node.value = row.node.value.replace(/\D*/g, "");
  });
  for (const salaryPreference of ["posted_range", "negotiable"]) {
    const answers = await h.w.JobsAnswerResolver.resolve([described], {
      applicationData: { salaryPreference },
    });
    assert.equal(
      answers.length,
      0,
      "a prose preference is not a numeric amount",
    );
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
      assert.fail("the numeric question must still reach AI fallback");
    },
    note() {},
  });
  assert.equal(submitted.field.type, "number");
  assert.equal(
    row.node.value,
    "",
    "classification never writes or invents an amount",
  );
  const answers = await h.w.JobsAnswerResolver.resolve([described], {
    applicationData: {
      salaryPreference: "custom",
      salaryCurrency: "USD",
      salaryPeriod: "annual_base",
      salaryMin: "123456",
    },
  });
  assert.equal(answers.length, 1);
  await h.w.JobsControlFields.chooseSpec(row.node, answers[0].optionSpec);
  assert.equal(row.node.value, "123456");
  assert.equal(h.reader.scan()[0].public.filled, true);
});

test("Workday numeric declaration excludes prose, dates, search inputs and unrelated text fields", (t) => {
  const h = fixture(
    t,
    `<div data-automation-id="applyFlowPrimaryQuestionsPage">
      ${question("primaryQuestionnaire", "prose", "Explain your preference", '<textarea id="primaryQuestionnaire--prose"></textarea>')}
      ${question("primaryQuestionnaire", "date", "Available date", '<div data-automation-id="dateInputWrapper"><input id="primaryQuestionnaire--date-dateSectionMonth-input" data-automation-id="dateSectionMonth-input"><input id="primaryQuestionnaire--date-dateSectionDay-input" data-automation-id="dateSectionDay-input"><input id="primaryQuestionnaire--date-dateSectionYear-input" data-automation-id="dateSectionYear-input"></div>')}
      ${question("primaryQuestionnaire", "search", "Choose a location", '<div role="combobox"><input type="text" id="primaryQuestionnaire--search"></div>')}
      ${question("primaryQuestionnaire", "prompt", "Choose an item", '<input type="text" role="combobox" id="primaryQuestionnaire--prompt">')}
      ${question("primaryQuestionnaire", "mixed", "Other input", '<input type="text" id="primaryQuestionnaire--mixed"><select><option>Unit</option></select>')}
      ${question("primaryQuestionnaire", "wrong-id", "Unknown widget", '<input type="text" id="different-control">')}
      ${question("secondaryQuestionnaire", "wrong-step", "Mismatched step")}
      ${question("contact", "email", "Email")}
    </div>
    <div data-automation-id="applyFlowMyInfoPage">${question("primaryQuestionnaire", "outside", "Name")}</div>
    <div data-automation-id="primaryQuestionnairePage">${question("primaryQuestionnaire", "legacy", "Legacy question")}</div>`,
  );
  const platform = h.w.JobsPlatformConfig.detect(h.w.document);
  for (const node of h.root.querySelectorAll("input,textarea"))
    assert.equal(platform.inputType?.(node), undefined, node.id);
  assert.equal(
    h.reader.scan().find((r) => r.node.tagName === "TEXTAREA").public.type,
    "textarea",
  );
});

test("matching form-kit markup on another platform does not imply a numeric control", (t) => {
  const h = fixture(
    t,
    `<div data-automation-id="applyFlowPrimaryQuestionsPage">${question("primaryQuestionnaire", "ordinary", "Comment")}</div>`,
    "https://example.test/apply",
  );
  assert.equal(h.reader.scan()[0].public.type, "text");
});
