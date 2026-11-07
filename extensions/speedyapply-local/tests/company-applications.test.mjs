import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationRun,
  finishApplication,
  initializeApplicationRuns,
  signInAttempt,
} from "../src/custom/application-run.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../src/custom/job-match.js";
initializeJobMatchRules();
initializeJobMatch();
const url = (tenant, job = "1") =>
  `https://${tenant}.wd504.myworkdayjobs.com/en-US/jobs/job/Remote/Engineer_R${job}/apply/applyManually`;
function fixture() {
  const values = {},
    tabs = new Map(),
    messages = [];
  const handlers = {};
  globalThis.chrome = {
    storage: {
      session: {
        get: async () => ({}),
        getKeys: async () => [],
        remove: async () => {},
      },
      local: {
        get: async (key) =>
          structuredClone(key === null ? values : { [key]: values[key] }),
        getKeys: async () => Object.keys(values),
        set: async (data) => Object.assign(values, structuredClone(data)),
        remove: async (keys) => {
          for (const key of [keys].flat()) delete values[key];
        },
      },
    },
    tabs: {
      get: async (id) => tabs.get(id),
      query: async () => [...tabs.values()],
      sendMessage: async (id, message) => messages.push({ id, ...message }),
      onCreated: { addListener: (fn) => (handlers.created = fn) },
      onRemoved: { addListener: (fn) => (handlers.removed = fn) },
      onUpdated: { addListener: (fn) => (handlers.updated = fn) },
    },
  };
  initializeApplicationRuns();
  const start = async (id, tenant, job = String(id)) => {
    const page = url(tenant, job);
    tabs.set(id, { id, url: page });
    return applicationRun(id, page, "start");
  };
  const read = (id) => applicationRun(id, tabs.get(id).url, "read");
  const finish = (id) => finishApplication(id, tabs.get(id).url);
  const close = async (id) => {
    tabs.delete(id);
    handlers.removed(id);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { values, tabs, messages, handlers, start, read, finish, close };
}

test("three same-company applications run FIFO while another company proceeds independently", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.start(1, "walmart"),
    f.start(2, "walmart"),
    f.start(3, "walmart"),
    f.start(4, "salesforce"),
  ]);
  assert.deepEqual(
    results.map((x) => x.state),
    ["started", "queued", "queued", "started"],
  );
  await assert.rejects(
    applicationRun(2, f.tabs.get(2).url, "enter"),
    /尚未开始/,
  );
  await f.finish(1);
  assert.equal((await f.read(2)).state, "started");
  assert.equal((await f.read(3)).state, "queued");
  assert.equal((await f.read(4)).state, "started");
  assert(f.messages.some((x) => x.id === 2 && x.state === "started"));
  await f.close(2);
  assert.equal((await f.read(3)).state, "started");
});

test("waiting for a person and pausing the owner retain the slot; pausing a queued item skips it", async () => {
  const f = fixture();
  await f.start(1, "walmart");
  await f.start(2, "walmart");
  await f.start(3, "walmart");
  await applicationRun(1, f.tabs.get(1).url, "pause");
  assert.equal((await f.read(2)).state, "queued");
  await applicationRun(2, f.tabs.get(2).url, "pause");
  await f.close(1);
  assert.equal((await f.read(2)).state, "paused");
  assert.equal((await f.read(3)).state, "started");
  await applicationRun(2, f.tabs.get(2).url, "resume");
  assert.equal((await f.read(2)).state, "queued");
  await f.finish(3);
  assert.equal((await f.read(2)).state, "started");
});

test("new application gets a fresh login without closing the browser; retries within one application do not repeat", async () => {
  const f = fixture();
  await f.start(1, "walmart");
  await f.start(2, "walmart");
  const first = await f.read(1);
  const login = "https://walmart.wd504.myworkdayjobs.com/en-US/jobs/login";
  const once = (app) =>
    signInAttempt(login, "begin", "sign-in", chrome.storage.local, app.id);
  assert.equal((await once(first)).ok, true);
  assert.equal((await once(await applicationRun(1, login, "read"))).ok, false);
  await f.finish(1);
  const next = await f.read(2);
  assert.notEqual(next.id, first.id);
  assert.equal((await once(next)).ok, true);
  f.tabs.set(2, { id: 2, url: url("walmart", "new") });
  await applicationRun(2, f.tabs.get(2).url, "start");
  assert.equal((await once(await f.read(2))).ok, true);
});

test("Apply's child tab continues the same application and takes its slot without deadlocking behind its parent", async () => {
  const f = fixture();
  await f.start(1, "walmart");
  await f.start(2, "walmart");
  const original = await f.read(1);
  f.tabs.set(3, { id: 3, url: f.tabs.get(1).url });
  f.handlers.created({ id: 3, openerTabId: 1 });
  const child = await f.read(3);
  assert.equal(child.state, "started");
  assert.equal(child.id, original.id);
  assert.equal((await f.read(1)).state, "handed-off");
  assert.equal((await f.read(2)).state, "queued");
  await f.close(1);
  assert.equal((await f.read(2)).state, "queued");
  await f.finish(3);
  assert.equal((await f.read(2)).state, "started");
});

test("leaving the employer releases its slot, stale completion cannot finish a different job", async () => {
  const f = fixture();
  await f.start(1, "walmart");
  await f.start(2, "walmart");
  const previous = f.tabs.get(1).url;
  await applicationRun(1, url("salesforce"), "read");
  assert.equal((await f.read(2)).state, "started");
  await f.start(1, "salesforce", "new");
  await f.start(3, "salesforce");
  await finishApplication(1, previous);
  assert.equal((await f.read(3)).state, "queued");
});

test("queue survives worker module restart and prunes a closed owner before admission", async () => {
  const f = fixture();
  await f.start(1, "walmart");
  await f.start(2, "walmart");
  const restarted =
    await import("../src/custom/company-applications.js?restart-fixture");
  const { id } = await f.read(2);
  assert.equal(
    (
      await restarted.companyApplication(2, "workday:walmart", "claim", {
        application: id,
      })
    ).state,
    "queued",
  );
  f.tabs.delete(1);
  await restarted.companyApplication(0, "", "prune");
  assert.equal((await f.read(2)).state, "started");
});

test("Workday paths and subdomains share a tenant, SuccessFactors companies do not block each other", async () => {
  fixture();
  const urls = [
    url("walmart"),
    "https://wd1.myworkdaysite.com/en-US/recruiting/walmart/site/job/Engineer_R9/apply",
    "https://career5.successfactors.eu/career?company=One",
    "https://career5.successfactors.eu/career?company=Two",
  ];
  const states = [];
  for (let i = 0; i < urls.length; i++)
    states.push((await applicationRun(i + 1, urls[i], "start")).state);
  assert.deepEqual(states, ["started", "queued", "started", "started"]);
});

test("SuccessFactors tenant changes on the same host release the prior company slot", async () => {
  fixture();
  const a = "https://career5.successfactors.eu/career?company=One";
  const b = a.replace("One", "Two");
  await applicationRun(1, a, "start");
  await applicationRun(2, a, "start");
  assert.equal((await applicationRun(1, b, "read")).state, "");
  assert.equal((await applicationRun(2, a, "read")).state, "started");
});

test("a posting the service already confirmed ends its running application and frees the employer queue", async () => {
  const { endConfirmedApplication } =
    await import("../src/custom/application-run.js");
  const f = fixture();
  await f.start(1, "acme");
  assert.equal((await f.start(2, "acme")).state, "queued");
  f.messages.length = 0;
  assert.equal(await endConfirmedApplication(1, f.tabs.get(1).url), true);
  assert.equal((await f.read(1)).state, "finished");
  assert.equal((await f.read(2)).state, "started");
  assert.ok(
    f.messages.some(
      (message) =>
        message.id === 1 &&
        message.type === "jobs:application-run-changed" &&
        message.state === "finished",
    ),
  );
  // A finished application is not announced again on the next status read.
  f.messages.length = 0;
  assert.equal(await endConfirmedApplication(1, f.tabs.get(1).url), false);
  assert.equal(f.messages.filter((message) => message.id === 1).length, 0);
  // Another posting's receipt never ends this tab's application.
  assert.equal(await endConfirmedApplication(2, url("acme", "9")), false);
  assert.equal((await f.read(2)).state, "started");
});

test("after a browser restart, records from the previous session never attach to a reused tab ID", async () => {
  const { forgetEarlierBrowserSession } =
    await import("../src/custom/application-run.js");
  const f = fixture();
  await f.start(1, "acme");
  await f.start(2, "beta");
  f.values["jobsTabSubmit:1"] = { jobUrl: url("acme", "1"), at: 1 };
  const restarted = Date.now() + 1;
  // The previous session's tab IDs 1 and 2 now belong to new, unrelated tabs.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await f.start(3, "gamma");
  await forgetEarlierBrowserSession(restarted);
  assert.equal(f.values["jobsApplicationRun:1"], undefined);
  assert.equal(f.values["jobsApplicationRun:2"], undefined);
  assert.equal(f.values["jobsTabSubmit:1"], undefined);
  assert.equal((await f.read(3)).state, "started");
  const queue = f.values.jobsCompanyApplicationsV1;
  assert.deepEqual(Object.keys(queue.rows), ["3"]);
  // A reused ID starts its own application instead of inheriting one.
  assert.equal((await f.read(1)).state, "");
});
