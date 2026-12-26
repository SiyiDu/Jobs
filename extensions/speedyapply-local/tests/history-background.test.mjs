import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
const source = await fixtureSource(["event-log-background"], {
  start: ["initializeEventLogBackground"],
  doubles: { brand: ["JobsBrand"] },
});
function setup(local = {}, session = {}, now = Date.now()) {
  const context = vm.createContext({
    JobsBrand: { origin: "https://synthetic.example" },
    URL,
    TextEncoder,
    console,
    crypto: webcrypto,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    chrome: {
      storage: {
        local: {
          getKeys: async () => Object.keys(local),
          get: async (keys) =>
            structuredClone(
              Object.fromEntries([keys].flat().map((k) => [k, local[k]])),
            ),
          remove: async (keys) => {
            for (const k of [keys].flat()) delete local[k];
          },
          set: async (data) => Object.assign(local, structuredClone(data)),
        },
        session: {
          getKeys: async () => Object.keys(session),
          get: async () => structuredClone(session),
          remove: async (keys) => {
            for (const key of keys) delete session[key];
          },
          set: async (data) => Object.assign(session, structuredClone(data)),
        },
      },
    },
  });
  vm.runInContext(source, context);
  return { api: context.JobsEventLog, local, session, context };
}
function archive(local) {
  const index = local.jobsDiagnosticHistoryV1;
  return index.version === 2
    ? {
        applications: Object.fromEntries(
          Object.entries(index.applications).map(([k, v]) => [
            k,
            local[v.storageKey],
          ]),
        ),
      }
    : index;
}
function report(job = 1, at = Date.now()) {
  return {
    valuePolicy: "fill_trace_values_only",
    sessionId: "doc-1",
    runId: "run-1",
    ats: "workday",
    startedAt: at,
    observedAt: at,
    pageUrl: `https://example.wd1.myworkdayjobs.com/en-US/careers/job/Role_R${job}/apply`,
    phase: "complete-manually",
    step: "myExperiencePage",
    fields: [
      {
        id: "f1",
        question: "Company",
        kind: "text",
        required: true,
        hasValue: true,
        invalid: true,
        status: "validation_error",
        attempts: 1,
        value: "PRIVATE_ANSWER",
      },
    ],
    events: [
      { at, type: "phase", detail: "complete-manually" },
      {
        at: at + 1,
        type: "auto_known_answer_applied",
        fieldId: "f1",
        detail: "PRIVATE_EVENT_DETAIL",
      },
    ],
  };
}

test("synthetic tokens retain equality and distinctions across traces and restart without leaking options", async () => {
  const h = setup(),
    r = report();
  r.fields[0].decision = {
    status: "answered",
    source: "profile",
    reason: "profile",
    field: "educationData.degree",
    extra: "dropped",
  };
  r.fields[0].traces = [
    {
      source: "adapter",
      topic: "degree",
      answer: "PRIVATE_ANSWER",
      result: "committed",
      chosen: "PRIVATE_OPTION",
      readback: "PRIVATE_ANSWER",
      method: "exact",
      optionCount: 30,
      options: ["PRIVATE_OPTION", "OTHER_OPTION"],
      at: 5,
    },
  ];
  await h.api.capture(r);
  const field = (await h.api.pending(300000)).items[0].events.find(
    (e) => e.type === "field_observed",
  ).field;
  assert.deepEqual(
    { ...field.decision },
    {
      status: "answered",
      source: "profile",
      reason: "profile",
      field: "educationData.degree",
    },
  );
  assert.equal(field.trace.answer, field.value);
  assert.equal(field.trace.readback, field.value);
  assert.equal(field.trace.options[0], field.trace.chosen);
  assert.notEqual(field.trace.options[1], field.trace.chosen);
  assert.equal(field.trace.at, 5);
  const restarted = setup(h.local, h.session);
  await restarted.api.capture({
    ...r,
    observedAt: r.observedAt + 1000,
    phase: "checked",
  });
  assert.equal(
    (await restarted.api.pending(300000)).items[0].events.findLast(
      (e) => e.type === "field_observed",
    ).field.value,
    field.value,
  );
  assert(!JSON.stringify(h.local).includes("PRIVATE_"));
  assert(!JSON.stringify(h.local).includes("OTHER_OPTION"));
  const anotherSession = setup();
  await anotherSession.api.capture(r);
  assert.notEqual(
    (await anotherSession.api.pending(300000)).items[0].events.find(
      (e) => e.type === "field_observed",
    ).field.value,
    field.value,
  );
});

test("navigation stops survive restart once without free text", async () => {
  const h = setup(),
    r = report();
  r.events.push({
    at: r.observedAt,
    type: "auto_navigation_operator_changed",
    detail: "PRIVATE_REASON",
  });
  await h.api.capture(r);
  const restarted = setup(h.local, h.session);
  await restarted.api.capture(r);
  const events = (await restarted.api.pending(300000)).items[0].events;
  const stops = events.filter(
    (e) => e.type === "auto_navigation_operator_changed",
  );
  assert.equal(stops.length, 1);
  assert.equal(stops[0].detail, undefined);
  assert(!JSON.stringify(h.local).includes("PRIVATE_REASON"));
});

test("archive capacity never evicts pinned or unacknowledged runs", async () => {
  const h = setup();
  await h.api.capture(report());
  const prototype = Object.values(archive(h.local).applications)[0];
  h.local.jobsDiagnosticHistoryV1 = {
    applications: Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [
        "retained-" + i,
        { ...structuredClone(prototype), pinned: i % 2 === 0 },
      ]),
    ),
  };
  const before = JSON.stringify(h.local);
  await assert.rejects(h.api.capture(report(2)), /存储已满/);
  // Only the fixed failure cause is added for the service health report.
  const { jobsDiagnosticCaptureV1: failure, ...after } = h.local;
  assert.equal(JSON.stringify(after), before);
  assert.equal(failure.failure, "archive_full");
  assert.equal((await h.api.health()).archive.disposable, 0);
});

test("failed index publication preserves the previous run and can retry after restart", async () => {
  const h = setup(),
    first = report();
  await h.api.capture(first);
  const old = JSON.stringify(h.local.jobsDiagnosticHistoryV1),
    set = h.context.chrome.storage.local.set;
  h.context.chrome.storage.local.set = async (value) => {
    if (value.jobsDiagnosticHistoryV1) throw Error("synthetic index failure");
    return set(value);
  };
  await assert.rejects(
    h.api.capture({ ...first, phase: "page-complete" }),
    /index failure/,
  );
  assert.equal(JSON.stringify(h.local.jobsDiagnosticHistoryV1), old);
  const restarted = setup(h.local, h.session);
  assert.equal(
    (await restarted.api.pending(300000)).items[0].events.filter(
      (e) => e.type === "phase",
    ).length,
    1,
  );
  await restarted.api.capture({ ...first, phase: "page-complete" });
  assert.equal(
    (await restarted.api.pending(300000)).items[0].events.filter(
      (e) => e.type === "phase",
    ).length,
    2,
  );
});

function connectedHistory() {
  const h = setup({ jobsSyncV1: { profileToken: "synthetic-old-grant" } });

  h.context.AbortSignal = AbortSignal;
  h.context.fetch = async () => ({
    ok: true,
    json: async () => ({ historyAccepted: true, eventLog: 1 }),
  });
  return h;
}

test("a worker stopped after staging acknowledgements restores pending runs before cleanup", async () => {
  const h = connectedHistory();
  await h.api.capture(report());
  const storage = h.context.chrome.storage.local,
    set = storage.set,
    staged = Promise.withResolvers(),
    continueWrite = Promise.withResolvers();
  let captured = false;
  storage.set = async (value) => {
    await set(value);
    if (value.jobsDiagnosticHistoryV1 && !captured) {
      captured = true;
      staged.resolve(structuredClone(h.local));
      await continueWrite.promise;
    }
  };
  const upload = h.api.sync();
  const stoppedStorage = await staged.promise;
  const restarted = setup(stoppedStorage, structuredClone(h.session));
  const batch = await restarted.api.pending(300000);
  assert.equal(batch.items.length, 1);
  assert.equal(
    batch.items[0].events.filter((e) => e.type === "field_observed").length,
    1,
  );
  const live = Object.values(
    stoppedStorage.jobsDiagnosticHistoryV1.applications,
  )[0].storageKey;
  assert(stoppedStorage[live]);
  assert(
    stoppedStorage.jobsDiagnosticHistoryV1.garbage.every(
      (key) => !stoppedStorage[key],
    ),
  );
  continueWrite.resolve();
  await upload;
});

test("a rejected run does not block valid siblings and is never acknowledged", async () => {
  const h = connectedHistory();
  await h.api.capture(report(1));
  await h.api.capture({ ...report(2), runId: "good" });
  h.context.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    return body.history.some((r) => r.runId === "run-1")
      ? { ok: false, status: 400 }
      : {
          ok: true,
          json: async () => ({ historyAccepted: true, eventLog: 1 }),
        };
  };
  await h.api.sync();
  const pending = await h.api.pending(300000);
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].runId, "run-1");
  assert.equal((await h.api.health()).state, "rejected");
  assert((await h.api.health()).lastAckAt > 0);
});
