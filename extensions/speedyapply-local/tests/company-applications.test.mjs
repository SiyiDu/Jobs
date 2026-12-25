import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationRun,
  finishApplication,
  initializeApplicationRuns,
} from "../src/custom/application-run.js";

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

test("background Dover resolves branded and generic links into the same employer queue", async (t) => {
  const f = fixture();
  const requests = new Map();
  t.mock.method(globalThis, "fetch", async (address) => {
    const id = address.split("/").pop();
    const company = await new Promise((resolve) => requests.set(id, resolve));
    return Response.json({ id, is_private: false, client_name: company });
  });
  const open = async (id, brand, title = "Dover") => {
    const uuid = "00000000-0000-4000-8000-" + String(id).padStart(12, "0");
    const url = `https://jobs.dover.com/${brand}/${uuid}?src=app`;
    f.tabs.set(id, { id, url, title, active: false, status: "complete" });
    await applicationRun(id, url, "start");
    return requests.get(uuid);
  };
  const first = await open(1, "fixture");
  const second = await open(2, "job");
  const other = await open(3, "job");
  const closed = await open(4, "job");
  await f.close(4);
  second("Fixture Inc");
  other("Other");
  closed("Closed");
  first("Fixture Inc");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.read(1)).state, "started");
  assert.equal((await f.read(1)).doverCompany, "Fixture Inc");
  assert.equal((await f.read(2)).state, "queued");
  assert.equal((await f.read(3)).state, "started");
  assert.equal(f.values["jobsApplicationRun:4"], undefined);
  assert(f.messages.some((m) => m.id === 1 && m.state === "started"));
  await open(5, "fixture", "Apply for Intern at Fixture Inc");
  assert.equal((await f.read(5)).state, "queued");
  await f.finish(1);
  assert.equal((await f.read(2)).state, "started");
  assert.equal((await f.read(5)).state, "queued");
  await f.close(2);
  assert.equal((await f.read(5)).state, "started");
});

test("Dover ignores a mismatched posting and a late response after pause", async (t) => {
  const f = fixture();
  const id = "00000000-0000-4000-8000-000000000001";
  const url = "https://jobs.dover.com/job/" + id;
  f.tabs.set(1, { id: 1, url, title: "Dover", status: "complete" });
  let reply;
  const request = t.mock.method(globalThis, "fetch", async () => {
    if (request.mock.callCount() === 1)
      throw new DOMException("", "TimeoutError");
    if (request.mock.callCount() === 2)
      return Response.json({
        id: "other",
        is_private: false,
        client_name: "Wrong",
      });
    return new Promise((resolve) => (reply = resolve));
  });
  await applicationRun(1, url, "start");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.read(1)).state, "queued");
  await applicationRun(1, url, "pause");
  reply(Response.json({ id, is_private: false, client_name: "Fixture" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.read(1)).state, "paused");
  assert(!f.messages.some((m) => m.state === "started"));
  f.tabs.get(1).title = "Apply for Intern at Fixture";
  assert.equal((await applicationRun(1, url, "resume")).state, "started");
});

test("independent Workday URLs for the same requisition never start a second form after submission", async () => {
  const f = fixture();
  await f.start(1, "acme");
  const chooser = url("acme")
    .replace("/applyManually", "?source=Eightfold")
    .replace("Remote", "City");
  f.tabs.set(2, { id: 2, url: chooser });
  assert.equal((await applicationRun(2, chooser, "start")).state, "handed-off");
  assert.equal((await f.read(1)).state, "started");
  await f.start(3, "acme");
  await f.finish(1);
  assert.equal((await f.read(2)).state, "finished");
  assert.equal((await f.read(3)).state, "started");
  await assert.rejects(
    applicationRun(2, chooser, "continue-entry"),
    /尚未开始/,
  );
});
