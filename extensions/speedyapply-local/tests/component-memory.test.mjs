import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { fixture } from "./helpers/ats-choice-fixtures.mjs";

const memoryCode = (
  await Promise.all(
    ["job-match-rules", "job-match", "answer-memory"].map((name) =>
      readWithDependencies(
        new URL("../src/custom/" + name + ".js", import.meta.url),
        "utf8",
      ),
    ),
  )
).join("\n");
function observe(h) {
  h.w.history.replaceState(
    null,
    "",
    h.w.location.hostname.endsWith("eightfold.ai")
      ? "/careers?pid=123"
      : "/en-US/jobs/job/Test/Role_R123/apply",
  );
  const records = [],
    renewed = [],
    handlers = {};
  const add = h.doc.addEventListener.bind(h.doc);
  h.doc.addEventListener = (type, listener, ...rest) => {
    handlers[type] = listener;
    return add(type, listener, ...rest);
  };
  h.w.eval(memoryCode);
  h.w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  const memory = h.w.JobsAnswerMemory.start(
    h.doc,
    true,
    (rows) => {
      records.push(
        ...JSON.parse(JSON.stringify(rows)).map(
          ({ origin, context, ruleVersion, operatorEpoch, ...answer }) =>
            answer,
        ),
      );
      return Promise.resolve();
    },
    () => h.root,
    (rows) => {
      renewed.push(...JSON.parse(JSON.stringify(rows)));
      return Promise.resolve({ ok: true });
    },
  );
  return { records, renewed, handlers, memory };
}
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

test("automatic component multiselect does not learn intermediate or final answers before review", async () => {
  const h = await fixture("eightfold-choice", { multi: true });
  try {
    h.w.history.replaceState(null, "", "/careers?pid=123");
    const { records, memory } = observe(h),
      row = h.reader.scan()[0];
    assert.equal(row.public.type, "select-multiple");
    await h.reader.apply(row, ["Daytime", "Nighttime"]);
    memory.flush();
    await settle();
    assert.deepEqual(
      records,
      [],
      "native trusted input/change from programmatic clicks are not user answers",
    );
    memory.remember(row.public.question, h.control, { requireReview: true });
    memory.flush();
    await settle();
    assert.deepEqual(records, []);
    memory.confirmReview([h.control]);
    await settle();
    assert.deepEqual(records, [
      {
        question: row.public.question,
        response: "Daytime; Nighttime",
        options: ["Daytime", "Nighttime"],
        jobKey: h.w.JobsJobMatch.key(h.w.location.href),
      },
    ]);
  } finally {
    h.close();
  }
});

test("an answer confirmed on a review card keeps the options the field shows, though the page was never touched", async () => {
  const question = "Are you legally authorized to work in this country?";
  const dom = new JSDOM(
    `<form><label for="control">${question}</label><select id="control" required><option value="y">Yes</option><option value="n">No</option></select></form>`,
    { url: "https://fixture.eightfold.ai/careers", runScripts: "outside-only" },
  );
  const w = dom.window,
    h = { w, doc: w.document, root: w.document.querySelector("form") };
  try {
    for (const name of ["dom-wait", "control-fields"])
      w.eval(
        await readWithDependencies(
          new URL("../src/custom/" + name + ".js", import.meta.url),
          "utf8",
        ),
      );
    const { records, memory } = observe(h),
      control = h.doc.getElementById("control");
    // The review card wrote the person's choice: no trusted event reached
    // the page, so no interaction read this field's row.
    control.value = "n";
    memory.remember(question, control, { requireReview: true });
    memory.confirmReview([control]);
    await settle();
    assert.deepEqual(
      records.map(({ response, options }) => ({ response, options })),
      [{ response: "No", options: ["Yes", "No"] }],
      "the same question with the same options can reuse it exactly",
    );
  } finally {
    w.close();
  }
});

for (const [choice, saved] of [
  [
    { scope: "global", via: "review" },
    { scope: "global", via: "review" },
  ],
  [{ scope: "company" }, {}],
])
  test(`a reviewed answer carries ${saved.scope || "no"} scope when the page asks for ${choice.scope}`, async () => {
    const h = await fixture("eightfold-choice", { multi: true });
    try {
      h.w.history.replaceState(null, "", "/careers?pid=123");
      const { records, memory } = observe(h),
        row = h.reader.scan()[0];
      await h.reader.apply(row, ["Daytime"]);
      memory.remember(row.public.question, h.control, {
        requireReview: true,
        ...choice,
      });
      memory.confirmReview([h.control]);
      await settle();
      assert.deepEqual(
        records.map(({ response, scope, via }) => ({ response, scope, via })),
        [{ response: "Daytime", scope: undefined, via: undefined, ...saved }],
      );
    } finally {
      h.close();
    }
  });

test("an unchanged preselected saved answer is renewed only for the person, never learned anew", async () => {
  const h = await fixture("eightfold-choice", { multi: true });
  try {
    h.w.history.replaceState(null, "", "/careers?pid=123");
    const { records, renewed, memory } = observe(h);
    await h.reader.apply(h.reader.scan()[0], ["Daytime"]);
    memory.reconfirm([
      { node: h.control, savedKey: "saved-1", value: ["Daytime"] },
    ]);
    await settle();
    assert.deepEqual(renewed, [
      {
        savedKey: "saved-1",
        value: ["Daytime"],
        response: "Daytime",
        operatorEpoch: "fixture",
      },
    ]);
    h.w.JobsOperator.update({ mode: "agent", epoch: "agent-run" });
    memory.reconfirm([
      { node: h.control, savedKey: "saved-1", value: ["Daytime"] },
    ]);
    await settle();
    assert.equal(renewed.length, 1);
    memory.flush();
    await settle();
    assert.deepEqual(records, []);
  } finally {
    h.close();
  }
});

test("a saved answer is renewed only while the page still shows the value it was given", async () => {
  const h = await fixture("eightfold-choice", { multi: true });
  try {
    h.w.history.replaceState(null, "", "/careers?pid=123");
    const { renewed, memory } = observe(h);
    await h.reader.apply(h.reader.scan()[0], ["Daytime"]);
    // The card offered Nighttime; the page now shows something else.
    memory.reconfirm([
      { node: h.control, savedKey: "saved-1", value: ["Nighttime"] },
    ]);
    await settle();
    assert.deepEqual(renewed, []);
    memory.reconfirm([
      { node: h.control, savedKey: "saved-1", value: ["Daytime"] },
    ]);
    await settle();
    assert.equal(renewed.length, 1);
    assert.deepEqual(Array.from(renewed[0].value), ["Daytime"]);
  } finally {
    h.close();
  }
});

test("manual component multiselect still learns the committed complete selection", async () => {
  const h = await fixture("eightfold-choice", { multi: true });
  try {
    const { records, handlers } = observe(h);
    for (const input of h.control.querySelectorAll("input")) {
      handlers.pointerdown({
        type: "pointerdown",
        isTrusted: true,
        target: input,
      });
      input.click();
      await settle();
    }
    assert.equal(records.length, 2);
    assert.equal(records[0].response, "Daytime");
    assert.equal(records[1].response, "Daytime; Nighttime");
    assert.deepEqual(Array.from(h.reader.scan()[0].raw), [
      "Daytime",
      "Nighttime",
    ]);
  } finally {
    h.close();
  }
});

const workdayCode = await Promise.all(
  ["dom-wait", "control-fields", "workday-controls"].map((name) =>
    readWithDependencies(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
function workdayFixture(exclusive) {
  const question = exclusive
    ? "Please choose one option"
    : "Select all relevant options";
  const dom = new JSDOM(
    `<form data-automation-id="ApplyFlowPage"><fieldset id="control" data-automation-id="${exclusive ? "disabilityStatus" : "ethnicityMulti"}-CheckboxGroup" aria-required="true"><legend>${question}</legend>${["First choice", "Second choice"].map((label, index) => `<div role="cell"><input type="checkbox" id="choice-${index}"><label for="choice-${index}">${label}</label></div>`).join("")}</fieldset></form>`,
    {
      url: "https://fixture.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector("form"),
    control = doc.getElementById("control");
  for (const code of workdayCode) w.eval(code);
  return {
    w,
    doc,
    root,
    control,
    reader: w.JobsControlFields.create(doc, () => root, { write: true }),
    close: () => w.close(),
  };
}

for (const exclusive of [false, true]) {
  test(`Workday ${exclusive ? "exclusive" : "multiple"} checkbox label forwarding from automatic writes requires user intent before memory capture`, async () => {
    const h = workdayFixture(exclusive);
    try {
      const { records, memory } = observe(h),
        row = h.reader.scan()[0],
        forwarded = [];
      h.doc.addEventListener("click", (event) => {
        if (event.target.matches('input[type="checkbox"]'))
          forwarded.push(event.isTrusted);
      });
      assert.equal(
        row.public.type,
        exclusive ? "custom-radio" : "select-multiple",
      );
      await h.reader.apply(
        row,
        exclusive ? "First choice" : ["First choice", "Second choice"],
      );
      memory.flush();
      await settle();
      assert(
        forwarded.includes(true),
        "real label.click() forwards a native trusted input click in this fixture",
      );
      assert.deepEqual(
        records,
        [],
        "automatic shared writer must not learn a label-forwarded trusted click",
      );
      for (const input of h.control.querySelectorAll("input"))
        input.checked = false;
      await chooseAnswer(h.control, "First choice");
      if (!exclusive)
        await chooseAnswer(h.control, ["First choice", "Second choice"], {
          replace: true,
        });
      memory.flush();
      await settle();
      assert.deepEqual(
        records,
        [],
        "the component writer must not learn either the intermediate or final answer",
      );
      const final = h.reader.scan()[0];
      assert.equal(final.public.completion, "filled");
      assert.equal(
        h.reader.response(final).response,
        exclusive ? "First choice" : "First choice; Second choice",
      );
    } finally {
      h.close();
    }
  });

  test(`Workday ${exclusive ? "exclusive" : "multiple"} checkbox manual pointer intent and real label clicks capture the complete answer`, async () => {
    const h = workdayFixture(exclusive);
    try {
      const { records, handlers, memory } = observe(h),
        labels = [...h.control.querySelectorAll("label")];
      for (const label of exclusive ? labels.slice(0, 1) : labels) {
        handlers.pointerdown({
          type: "pointerdown",
          isTrusted: true,
          target: label,
        });
        label.click();
        await settle();
      }
      memory.flush();
      await settle();
      assert(records.length > 0);
      assert.equal(records[0].response, "First choice");
      assert.equal(
        records.at(-1).response,
        exclusive ? "First choice" : "First choice; Second choice",
      );
      assert.equal(records.at(-1).question, h.reader.scan()[0].public.question);
      assert.equal(h.reader.scan()[0].public.completion, "filled");
    } finally {
      h.close();
    }
  });
}
