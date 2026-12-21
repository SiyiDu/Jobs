import test from "node:test";
import assert from "node:assert/strict";

import { fixture } from "./helpers/ats-choice-fixtures.mjs";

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
