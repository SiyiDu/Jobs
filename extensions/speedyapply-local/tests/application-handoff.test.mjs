import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationRun,
  finishApplication,
  initializeApplicationRuns,
} from "../src/custom/application-run.js";
import { companyApplication } from "../src/custom/company-applications.js";

const posting = (job = "1") =>
  `https://example.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R${job}/apply`;

function fixture() {
  const values = {},
    tabs = new Map(),
    messages = [],
    handlers = {};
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
  const read = (id) => applicationRun(id, tabs.get(id).url, "read");
  const start = async (id, url = posting()) => {
    tabs.set(id, { id, url });
    return applicationRun(id, url, "start");
  };
  const child = async (id, parent, url = posting()) => {
    tabs.set(id, { id, url });
    // Chrome may create a tab before its URL is available.
    handlers.created({ id, openerTabId: parent });
    return read(id);
  };
  const close = async (id) => {
    tabs.delete(id);
    handlers.removed(id);
    // Drain the serialized application transaction without starting a run.
    await applicationRun(999, posting(), "read");
  };
  return { values, tabs, messages, read, start, child, close };
}

test("a child for another posting gets its own application without handing off its opener", async () => {
  const f = fixture();
  await f.start(1);
  const original = await f.read(1);
  assert.equal((await f.child(3, 1, posting("other"))).state, "");
  await f.start(3, posting("other"));
  assert.equal((await f.read(3)).state, "queued");
  assert.notEqual((await f.read(3)).id, original.id);
  assert.equal((await f.read(1)).state, "started");
});

test("closing a continuation restores a paused predecessor without starting the next application", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await applicationRun(1, posting(), "pause");
  assert.equal((await f.child(3, 1)).state, "paused");
  await f.close(3);
  assert.equal((await f.read(1)).state, "paused");
  assert.equal((await f.read(2)).state, "queued");
});

test("a confirmed continuation finishes its predecessors and cannot revive them after closure or pruning", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await f.child(3, 1);
  await f.child(4, 3);
  await finishApplication(4, posting());
  for (const id of [1, 3, 4])
    assert.equal((await f.read(id)).state, "finished");
  assert.equal((await f.read(2)).state, "started");
  await f.close(4);
  await companyApplication(0, "", "prune");
  for (const id of [1, 3]) assert.equal((await f.read(id)).state, "finished");
  assert.equal((await f.read(2)).state, "started");
});
