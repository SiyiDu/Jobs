import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { historyEventMetrics } from "../src/custom/history-event-metrics.js";
import { shape } from "../src/custom/automatic-field-policy.js";

const usage = { fieldCount: 1, cacheHits: 1, modelFields: 0, modelCalls: 0 };

test("usage metrics allow only bounded integers and never carry private payloads", () => {
  assert.deepEqual(
    historyEventMetrics("auto_answer_batch", {
      ...usage,
      answer: "PRIVATE",
      url: "PRIVATE",
    }),
    { answerUsage: usage },
  );
  const mixed = { fieldCount: 2, cacheHits: 0, modelFields: 2, modelCalls: 5 };
  assert.deepEqual(historyEventMetrics("auto_answer_batch", mixed), {
    answerUsage: mixed,
  });
  for (const invalid of [
    null,
    "{broken",
    {},
    { ...usage, cacheHits: true },
    { ...usage, fieldCount: 31 },
    { ...usage, modelCalls: 6 },
    { ...usage, modelFields: 1 },
    { unavailable: true, answer: "PRIVATE" },
  ])
    assert.deepEqual(historyEventMetrics("auto_answer_batch", invalid), {
      answerUsage: { unavailable: true },
    });
  assert.deepEqual(historyEventMetrics("other", usage), {});
});

test("a field missing during batch validation remains eligible when it returns", async () => {
  const { prepareAnswerBatch } =
    await import("../src/custom/prepare-answers.js");
  const row = {
    node: {},
    public: {
      id: "a",
      question: "Describe a project",
      type: "textarea",
      required: true,
    },
  };
  const record = { state: "open", aiTried: false };
  let visible = false;
  const prepare = () =>
    prepareAnswerBatch([row], {
      book: { entry: () => record, peek: () => record },
      reader: { scan: () => (visible ? [row] : []) },
      assertCurrent() {},
      note() {},
    });
  assert.equal((await prepare()).length, 0);
  assert.equal(record.aiTried, false);
  visible = true;
  assert.equal((await prepare()).length, 1);
  assert.equal(record.aiTried, true);
});

test("opening a menu preserves a known fact only when its question is unchanged", async (t) => {
  const { prepareAnswerBatch } =
    await import("../src/custom/prepare-answers.js");
  const dom = new JSDOM(
    '<div class="select"><input class="select__input" role="combobox"></div>',
    { url: "https://job-boards.greenhouse.io/fixture/jobs/1" },
  );
  t.after(() => dom.window.close());
  const node = dom.window.document.querySelector("input");
  const options = [
    { label: "April 2027", value: "apr" },
    { label: "May 2027", value: "may" },
  ];
  const before = {
    node,
    public: {
      id: "date",
      question: "Earliest start date",
      required: true,
      type: "combobox",
    },
  };
  const fact = "2027-04-15";
  for (const [initialOptions, change, expected] of [
    [undefined, {}, fact],
    [[], {}, fact],
    [options, {}, fact],
    [[{ label: "March 2027", value: "mar" }], {}, undefined],
    [
      undefined,
      { public: { ...before.public, question: "Latest start date" } },
      undefined,
    ],
    [
      undefined,
      { description: "For an onsite role in another city." },
      undefined,
    ],
  ]) {
    const original = {
      ...before,
      public: { ...before.public, options: initialOptions },
    };
    const after = {
      ...before,
      ...change,
      public: { ...before.public, ...change.public, options },
    };
    const record = {
      state: "open",
      hint: { shape: shape(original), matchValue: fact },
    };
    const [submitted] = await prepareAnswerBatch([original], {
      book: { entry: () => record, peek: () => record },
      reader: { scan: () => [after], readOptions: async () => options },
      binding: async () => {},
      operation: { write: (read) => read() },
      current: () => true,
      assertCurrent() {},
      note() {},
    });
    assert.deepEqual(submitted.field.options, options);
    assert.equal(submitted.field.matchValue, expected, JSON.stringify(change));
  }
});

test("new option lists revisit rules once and bind newly recognized facts", async () => {
  const { fillRules } = await import("../src/custom/fill-rules.js");
  const calls = [];
  const menus = ["combobox", "select-multiple"].map((type) => {
    const row = {
      node: {},
      public: { type, question: "Degree", required: true, supported: true },
    };
    const options = ["Undergraduate", "Graduate"].map((label) => ({
      label,
      value: label,
    }));
    return { row, shape: shape(row), field: { type, options } };
  });
  const records = new Map(
    menus.map(({ row, shape }) => [
      row.node,
      {
        state: "open",
        ruled: true,
        ruledLabels: [],
        questionType: "degree",
        hint: { shape },
      },
    ]),
  );
  const { resolveOpenedMenus } = fillRules({
    book: {
      peek: (node) => records.get(node),
      entry: (row) => records.get(row.node),
    },
    reader: { read: (row) => row },
    flow: { move() {} },
    canFill: () => true,
    binding() {},
    assertCurrent() {},
    resolveAnswers(questions, profile, { onDecision }) {
      calls.push(questions.map((q) => q.options));
      questions.forEach((_, index) =>
        onDecision({
          index,
          status: "unmatched",
          profileAnswer:
            index === 0
              ? { theme: "education", answer: "Bachelor" }
              : {
                  theme: "skills",
                  answer: "Java, SQL",
                  answers: ["Java", "SQL"],
                },
        }),
      );
      return [];
    },
  });
  assert.equal(await resolveOpenedMenus(menus), false);
  assert.equal(menus[0].field.matchValue, "Bachelor");
  assert.deepEqual(menus[1].field.matchValue, ["Java", "SQL"]);
  await resolveOpenedMenus(menus);
  records.get(menus[0].row.node).state = "abstained";
  menus[0].field.options.push({ label: "Other", value: "other" });
  await resolveOpenedMenus(menus);
  const labels = ["Undergraduate", "Graduate"];
  assert.deepEqual(calls, [[labels, labels], [[...labels, "Other"]]]);
});
