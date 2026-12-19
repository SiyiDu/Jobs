import test from "node:test";
import assert from "node:assert/strict";
import { requestAnswerBatch } from "../src/custom/request-answers.js";
import { historyEventMetrics } from "../src/custom/history-event-metrics.js";

const usage = { fieldCount: 1, cacheHits: 1, modelFields: 0, modelCalls: 0 };
const message = { fields: [{ fieldId: "f", required: true }] };
const answers = [{ fieldId: "f", state: "answer", value: "current-id" }];
for (const mode of [
  "success",
  "server-failure",
  "transport-failure",
  "invalid",
  "optional",
]) {
  test(`batch usage survives ${mode} without changing answer policy`, async () => {
    globalThis.chrome = {
      runtime: {
        sendMessage: async () => {
          if (mode === "transport-failure") throw Error("transport");
          if (["server-failure", "optional"].includes(mode))
            return { error: "failed", answerUsage: usage };
          return {
            data: {
              answers: mode === "invalid" ? [] : answers,
              answerUsage: usage,
            },
          };
        },
      },
    };
    const records = [];
    const pending = requestAnswerBatch(
      mode === "optional"
        ? { fields: [{ fieldId: "f", required: false }] }
        : message,
      ({ timing, ...value }) => {
        assert(Number.isInteger(timing.requestMs));
        records.push(value);
      },
    );
    if (mode === "success") assert.deepEqual(await pending, answers);
    else if (mode === "optional")
      assert.equal((await pending)[0].kind, "unknown");
    else await assert.rejects(pending);
    assert.deepEqual(records, [
      mode === "transport-failure" ? { unavailable: true } : usage,
    ]);
  });
}
test("a missing optional reply does not discard a required answer in the same batch", async () => {
  const request = {
    fields: [...message.fields, { fieldId: "extra", required: false }],
  };
  let returned = answers;
  globalThis.chrome = {
    runtime: { sendMessage: async () => ({ data: { answers: returned } }) },
  };
  const result = await requestAnswerBatch(request);
  assert.equal(result[0], answers[0]);
  assert.deepEqual(result[1], {
    fieldId: "extra",
    kind: "unknown",
    value: null,
    source: "unknown",
    interruptionReason: "answer_missing",
  });
  for (returned of [
    [{ fieldId: "extra" }],
    [...answers, ...answers],
    [...answers, { fieldId: "unrelated" }],
  ])
    await assert.rejects(requestAnswerBatch(request), {
      answerFailure: "answer_invalid",
    });
});
test("telemetry failure does not block a valid answer", async () => {
  globalThis.chrome = {
    runtime: {
      sendMessage: async () => ({ data: { answers, answerUsage: usage } }),
    },
  };
  assert.deepEqual(
    await requestAnswerBatch(message, () => {
      throw Error("journal");
    }),
    answers,
  );
});
test("usage metrics allow only bounded integers and never carry private payloads", () => {
  assert.deepEqual(
    historyEventMetrics("auto_answer_batch", {
      ...usage,
      answer: "PRIVATE",
      url: "PRIVATE",
    }),
    { answerUsage: usage },
  );
  const mixed = { fieldCount: 2, cacheHits: 0, modelFields: 2, modelCalls: 3 };
  assert.deepEqual(historyEventMetrics("auto_answer_batch", mixed), {
    answerUsage: mixed,
  });
  for (const invalid of [
    null,
    "{broken",
    {},
    { ...usage, cacheHits: true },
    { ...usage, fieldCount: 31 },
    { ...usage, modelCalls: 4 },
    { ...usage, modelFields: 1 },
    { unavailable: true, answer: "PRIVATE" },
  ])
    assert.deepEqual(historyEventMetrics("auto_answer_batch", invalid), {
      answerUsage: { unavailable: true },
    });
  assert.deepEqual(historyEventMetrics("other", usage), {});
});

test("batch latency survives failures and only bounded phase measurements reach the journal", async () => {
  globalThis.chrome = {
    runtime: {
      sendMessage: async () => ({
        error: "failed",
        answerUsage: usage,
        answerTimings: {
          queueMs: 15,
          processingMs: 28,
          modelMs: 12,
          privateText: "PRIVATE",
        },
      }),
    },
  };
  let measured;
  await assert.rejects(
    requestAnswerBatch(message, (value) => {
      measured = historyEventMetrics("auto_answer_batch", value);
    }),
    /failed/,
  );
  assert.deepEqual(measured.answerUsage, usage);
  assert.equal(measured.timing.queueMs, 15);
  assert.equal(measured.timing.modelMs, 12);
  assert(Number.isInteger(measured.timing.requestMs));
  assert(!JSON.stringify(measured).includes("PRIVATE"));
  assert.deepEqual(
    historyEventMetrics("auto_answer_batch", {
      timing: {
        requestMs: 50,
        queueMs: -1,
        storageMs: Infinity,
        modelMs: 86400001,
      },
    }),
    { answerUsage: { unavailable: true }, timing: { requestMs: 50 } },
  );
});
