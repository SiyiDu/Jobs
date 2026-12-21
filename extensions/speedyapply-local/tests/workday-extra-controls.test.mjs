import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["workday-controls"]);

async function fixture(
  kind,
  {
    classic = true,
    reverse = false,
    placeholderOnly = false,
    uncommitted = false,
    missing = false,
  } = {},
) {
  const content =
    kind === "month"
      ? '<section id="section"><div data-automation-id="formField-startDate"><label>Start month*</label><div id="control" data-automation-id="dateInputWrapper"><input id="year" data-automation-id="dateSectionYear-input" aria-required="true"><input id="month" data-automation-id="dateSectionMonth-input" aria-required="true"></div></div></section>'
      : kind === "paste"
        ? '<div data-automation-id="formField-company"><label for="control">Company*</label><input id="control" data-automation-id="company" required></div>'
        : kind === "today"
          ? '<div data-automation-id="formField-date"><label>Date*</label><div id="control" data-automation-id="dateInputWrapper"><input id="month" data-automation-id="dateSectionMonth-input" required><input id="day" data-automation-id="dateSectionDay-input" required><input id="year" data-automation-id="dateSectionYear-input" required><button type="button" id="icon" data-automation-id="dateIcon"></button></div></div><button type="button" id="today" data-automation-id="datePickerSelectedToday">Today</button>'
          : kind === "checkbox"
            ? '<fieldset id="control" data-automation-id="disabilityStatus-CheckboxGroup" aria-required="true"><legend>Please check one of the boxes below:*</legend><div role="cell"><input type="checkbox" id="choice0" style="display:none"><label for="choice0">First choice</label></div><div role="cell"><input type="checkbox" id="choice1" style="display:none"><label for="choice1">Second choice</label></div></fieldset>'
            : '<div data-automation-id="formField-language"><label for="control" data-automation-id="richText">Proficiency*</label><button type="button" id="control" data-automation-id="languageProficiency-0" aria-haspopup="listbox" aria-controls="levels" aria-required="true">Select one</button></div><ul id="levels" role="listbox"></ul>';
  const dom = new JSDOM(
    `<form ${classic ? 'data-automation-id="ApplyFlowPage"' : ""}>${content}</form>`,
    {
      url: "https://fixture.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    trace = [],
    control = doc.getElementById("control");
  w.DataTransfer = class {
    constructor() {
      this.data = {};
    }
    setData(type, value) {
      this.data[type] = value;
    }
    getData(type) {
      return this.data[type];
    }
  };
  w.ClipboardEvent = class extends w.Event {
    constructor(type, options) {
      super(type, options);
      this.clipboardData = options.clipboardData;
    }
  };
  const all = (query, base = doc) => {
    const result = doc.evaluate(
      query,
      base,
      null,
      w.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: result.snapshotLength }, (_, index) =>
      result.snapshotItem(index),
    );
  };
  const find = (query, base) => all(query, base)[0] || null;
  const labels = reverse
    ? ["Fluent", "Advanced", "Beginner"]
    : ["Beginner", "Advanced", "Fluent"];
  const mountOptions = () => {
    doc.querySelector("ul").innerHTML =
      '<li id="select-one" role="option">Select one</li>' +
      labels
        .map(
          (label, index) =>
            `<li id="level${index}" role="option">${label}</li>`,
        )
        .join("");
    for (const option of doc.querySelectorAll("li:not(#select-one)"))
      option.onclick = () => {
        if (!uncommitted) control.textContent = option.textContent;
      };
  };
  if (kind === "language") {
    if (placeholderOnly)
      doc.querySelector("ul").innerHTML =
        '<li id="select-one" role="option">Select one</li>';
    else mountOptions();
  }
  for (const type of [
    "click",
    "focus",
    "focusin",
    "keydown",
    "keypress",
    "keyup",
    "input",
    "change",
    "blur",
    "focusout",
    "paste",
  ])
    doc.addEventListener(
      type,
      (event) => {
        if (event.target.id)
          trace.push([
            "event",
            type,
            event.target.id,
            event.key || "",
            event.keyCode || 0,
            event.cancelable,
            ...(type === "paste"
              ? [event.clipboardData.getData("text/plain")]
              : []),
          ]);
      },
      true,
    );
  const click = (query, useXPath = false) => {
    trace.push(["click", query, useXPath]);
    const element = useXPath ? find(query) : doc.querySelector(query);
    element?.click();
    return element;
  };
  Object.assign(w, {
    jobsFindXPath: find,
    jobsClick: click,
    jobsLanguageProficiencyLevels: [
      "Beginner",
      "Intermediate",
      "Advanced",
      "Fluent",
    ],
    jobsWaitAndClick: async (selector) => {
      trace.push(["waitAndClick", selector]);
      return click(selector);
    },
    jobsWaitForXPathNodes: async (query) => {
      trace.push(["waitXPath", query]);
      if (placeholderOnly && query.includes("not(@id")) mountOptions();
      return all(query);
    },
    jobsWaitForCssNodes: async (selector) => {
      trace.push(["waitCss", selector]);
      return [...doc.querySelectorAll(selector)];
    },
    jobsWriteInput: async (value, query, useXPath) => {
      trace.push(["writeInput", value, query, useXPath]);
      const input = find(query);
      if (input) input.value = value;
      return input;
    },
    jobsWriteText: async (value, query, ...args) => {
      trace.push(["writeText", value, query, ...args]);
      const input = find(query);
      if (input) input.value = value;
      return input;
    },
    jobsDelay: async (delay) => trace.push(["delay", delay]),
  });
  w.eval(pageSource);
  if (missing) {
    if (kind === "month") doc.getElementById("year").remove();
    else control.remove();
  }
  // Each kind is one binding, as the Workday adapter declares it.
  const answers = w.JobsProfileAnswers,
    declare = {
      month: (answer = "2027-05") => ({
        find: () => doc.getElementById("control"),
        answer,
        replace: true,
      }),
      checkbox: (answer = "Second") => ({
        find: "#control",
        answer: answers.literalSpec("known-answer", answer),
      }),
      paste: (answer = "Example company") => ({
        find: "#control",
        answer,
        replace: true,
      }),
      today: () => ({
        find: () => doc.getElementById("control"),
        answer: () => answers.today(),
        replace: true,
      }),
      language: (answer = "Advanced") => ({
        find: () =>
          w.JobsWorkdayControls.listbox(doc.getElementById("control")),
        answer: answers.languageSpec(answer),
      }),
    }[kind];
  const run = async (answer) =>
    (await w.JobsFormPipeline.bind([{ name: kind, ...declare(answer) }]))[0];
  return {
    w,
    doc,
    control,
    trace,
    run,
    reader: w.JobsControlFields.create(doc, () => doc.querySelector("form"), {
      write: true,
    }),
    close: () => w.close(),
  };
}

test("a full calendar temporarily missing Day is not reclassified as a month picker", async () => {
  const h = await fixture("today");
  try {
    h.doc.getElementById("day").remove();
    assert.equal(h.w.JobsWorkdayControls.isMonth(h.control), false);
    assert.equal(h.w.JobsWorkdayControls.describe(h.control), null);
    assert.equal(
      h.reader.scan().some((row) => row.public.type === "month"),
      false,
    );
  } finally {
    h.close();
  }
});

test("Workday refuses two distinct options with the same visible label", async (t) => {
  const h = await fixture("language");
  t.after(() => h.close());
  h.doc.getElementById("level0").textContent = "Advanced";
  assert.equal(await chooseAnswer(h.control, "Advanced"), null);
  assert.equal(h.control.textContent, "Select one");
});

test("Workday does not combine unrelated required consents in a layout grid", async (t) => {
  const h = await fixture("checkbox");
  t.after(() => h.close());
  h.control.setAttribute("data-automation-id", "custom-814");
  h.control.querySelector("legend").textContent = "Terms";
  for (const input of h.control.querySelectorAll("input")) {
    input.style.display = "";
    input.required = true;
  }
  const rows = h.reader.scan();
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every((row) => row.public.type === "checkbox" && row.public.required),
  );
});
