import { fixtureSource } from "./helpers/fixture.mjs";

import test from "node:test";
import assert from "node:assert/strict";

import vm from "node:vm";
import { randomUUID } from "node:crypto";
const source = await fixtureSource(
  ["private-session", "diagnostics-background"],
  { start: ["initializeDiagnosticsBackground"] },
);
function harness() {
  const data = {},
    listeners = [],
    calls = [];
  let response;
  const chrome = {
    runtime: {
      id: "test",
      getURL: (path) => "chrome-extension://test/" + path,
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    storage: {
      session: {
        getKeys: async () => Object.keys(data),
        get: async (key) =>
          key == null
            ? structuredClone(data)
            : { [key]: structuredClone(data[key]) },
        remove: async (keys) => {
          for (const key of keys) delete data[key];
        },
        set: async (value) => Object.assign(data, structuredClone(value)),
      },
    },
    tabs: {
      sendMessage: async (...args) => {
        calls.push(args);
        return response;
      },
    },
  };
  const context = vm.createContext({
    chrome,
    TextEncoder,
    URL,
    setTimeout,
    clearTimeout,
    Date,
    JSON,
  });
  vm.runInContext(source, context);
  const send = (
    msg,
    sender = { id: "test", url: chrome.runtime.getURL("diagnostics.html") },
  ) => new Promise((resolve) => listeners[0](msg, sender, resolve));
  return {
    data,
    context,
    send,
    calls,
    respond: (value) => {
      response = value;
    },
  };
}
function report() {
  return {
    schemaVersion: 2,
    sessionId: randomUUID(),
    valuePolicy: "values_omitted",
    verdict: "observation_only",
    pageUrl: "https://jobs.ashbyhq.com/example/job",
    fields: [],
    events: [],
    observedAt: Date.now(),
  };
}
test("IForm reports are stored under their Chrome sender's public job without form tokens", async () => {
  const h = harness(),
    value = { ...report(), pageUrl: "", ats: "icims" };
  const sender = {
    id: "test",
    tab: {
      id: 8,
      url: "https://careers-fixture.icims.com/jobs/123/example/form?hashed=private",
    },
    frameId: 42,
    documentId: "inner",
    url: "https://fixture.icims.com/forms?token=private&csrf=private&user=123",
  };
  assert.equal(
    (await h.send({ type: "jobs:diagnostics-push", report: value }, sender))
      .data.ok,
    true,
  );
  const records = Object.values(h.data.jobsDiagnosticsV1.reports);
  assert.equal(
    records[0].report.pageUrl,
    "https://careers-fixture.icims.com/jobs/123/example/form",
  );
  assert.equal(JSON.stringify(records).includes("private"), false);
});

test("connection change during refresh cannot restore a private report", async () => {
  const h = harness(),
    value = report();
  await h.send(
    { type: "jobs:diagnostics-push", report: value },
    {
      id: "test",
      tab: { id: 8 },
      frameId: 0,
      documentId: "doc-8",
      url: value.pageUrl,
    },
  );
  const id = (await h.send({ type: "jobs:diagnostics-list" })).data.reports[0]
    .id;
  const late = Promise.withResolvers();
  h.respond(late.promise);
  const task = h.send({ type: "jobs:diagnostics-refresh", id });
  while (!h.calls.length) await new Promise((resolve) => setImmediate(resolve));
  await h.context.JobsPrivateSession.clear();
  late.resolve({
    data: { ...value, fields: [{ value: "OLD_PRIVATE_VALUE" }] },
  });
  assert.match((await task).error, /连接已改变/);
  assert.equal(h.data.jobsDiagnosticsV1, undefined);
});

test("closing the page discards raw traces and rejects a refresh already in flight", async () => {
  const h = harness(),
    value = report();
  await h.send(
    { type: "jobs:diagnostics-push", report: value },
    {
      id: "test",
      tab: { id: 8 },
      frameId: 0,
      documentId: "doc-8",
      url: value.pageUrl,
    },
  );
  const id = (await h.send({ type: "jobs:diagnostics-list" })).data.reports[0]
    .id;
  const late = Promise.withResolvers();
  h.respond(late.promise);
  const task = h.send({ type: "jobs:diagnostics-refresh", id });
  while (!h.calls.length) await new Promise((resolve) => setImmediate(resolve));
  await h.context.JobsDiagnosticsBackground.releasePage(8, "doc-8");
  late.resolve({
    data: { ...value, fields: [{ value: "OLD_PRIVATE_VALUE" }] },
  });
  assert.match((await task).error, /页面已离开/);
  assert.equal(Object.keys(h.data.jobsDiagnosticsV1.reports).length, 0);
});
