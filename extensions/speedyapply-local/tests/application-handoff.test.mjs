import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationRun,
  finishApplication,
  initializeApplicationRuns,
  signInAttempt,
} from "../src/custom/application-run.js";
import { companyApplication } from "../src/custom/company-applications.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../src/custom/job-match.js";

initializeJobMatchRules();
initializeJobMatch();
const posting = (job = "1") =>
  `https://example.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R${job}/apply`;
const activation =
  "https://example.wd5.myworkdayjobs.com/careers/activate/synthetic-token/";
const queueKey = "jobsCompanyApplicationsV1";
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

test("entry timing follows only a confirmed, timely application into its first form", async () => {
  const form = (tab, url = posting()) =>
    applicationRun(tab, url, "read", undefined, undefined, true);
  for (const mode of [
    "same",
    "child",
    "other",
    "expired",
    "replaced",
    "login",
    "paused",
    "unconfirmed",
  ]) {
    const f = fixture();
    await f.start(1);
    assert.equal((await form(1)).entryAt, undefined);
    const verified = mode !== "unconfirmed";
    const claim = await applicationRun(
      1,
      posting(),
      "enter",
      undefined,
      undefined,
      verified,
    );
    assert(claim.ok);
    const row = f.values["jobsApplicationRun:1"];
    if (!verified) {
      assert.equal(row.entry, undefined);
      assert.equal((await form(1)).entryAt, undefined);
      continue;
    }
    assert.deepEqual(Object.keys(row.entry).sort(), ["at", "id"]);
    assert.equal(row.entry.id, row.id);
    if (mode === "expired") row.entry.at -= 10000;
    if (mode === "replaced") row.entry.id = "other";
    if (mode === "paused") await applicationRun(1, posting(), "pause");
    const next =
      mode === "other"
        ? posting("2")
        : mode === "login"
          ? activation
          : posting();
    const child = mode === "child" || mode === "other";
    if (child) await f.child(2, 1, next);
    const tab = child ? 2 : 1;
    const result = await form(tab, next);
    assert.equal(
      result.entryAt,
      ["same", "child"].includes(mode) ? row.entry.at : undefined,
      mode,
    );
    assert.equal((await form(tab, next)).entryAt, undefined);
  }
});

test("an account or verification tab the application opens acts for it until closed, then the original continues", async () => {
  for (const url of [
    activation,
    activation.replace("activate/synthetic-token/", "login"),
  ]) {
    const f = fixture();
    await f.start(1);
    await f.start(2, posting("2"));
    const original = await f.read(1);
    const child = await f.child(3, 1, url);
    assert.equal(child.state, "started");
    assert.equal(child.id, original.id);
    assert.equal((await f.read(1)).state, "handed-off");
    assert.equal((await f.read(2)).state, "queued");
    // The opener hears that its click opened the application elsewhere; a
    // tab opened from a page without an application tells nobody.
    const told = () =>
      f.messages
        .filter((message) => message.type === "jobs:application-tab-opened")
        .map((message) => message.id);
    assert.deepEqual(told(), [1]);
    await f.child(9, 50, url);
    assert.deepEqual(told(), [1]);
    f.messages.length = 0;
    await f.close(3);
    assert.equal((await f.read(1)).state, "started");
    assert(
      f.messages.some(
        (message) => message.id === 1 && message.state === "started",
      ),
    );
    assert.equal((await f.read(2)).state, "queued");
  }
});

test("a deferred account child can continue the same posting, then closing it restores the original identity and login quota", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  const original = await f.read(1);
  assert.equal(
    (
      await signInAttempt(
        posting(),
        "begin",
        "sign-in",
        chrome.storage.local,
        original.id,
      )
    ).ok,
    true,
  );
  await f.child(3, 1, activation);
  f.tabs.get(3).url = posting();
  const continued = await f.read(3);
  assert.equal(continued.state, "started");
  assert.equal(continued.id, original.id);
  assert.equal((await f.read(1)).state, "handed-off");
  await f.close(3);
  const restored = await f.read(1);
  assert.equal(restored.state, "started");
  assert.equal(restored.id, original.id);
  assert.equal(
    (
      await signInAttempt(
        posting(),
        "begin",
        "sign-in",
        chrome.storage.local,
        original.id,
      )
    ).ok,
    false,
  );
  assert.equal((await f.read(2)).state, "queued");
  assert(
    f.messages.some(
      (message) => message.id === 1 && message.state === "started",
    ),
  );
});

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

test("closing an intermediate child preserves the live continuation and later returns to the original", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await f.child(3, 1);
  await f.child(4, 3);
  await f.close(3);
  assert.equal((await f.read(1)).state, "handed-off");
  assert.equal((await f.read(4)).state, "started");
  await f.close(4);
  assert.equal((await f.read(1)).state, "started");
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

test("leaving the employer returns the continuation slot to its predecessor", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await f.child(3, 1);
  f.tabs.get(3).url = "https://other.example/";
  assert.equal((await f.read(3)).state, "");
  assert.equal((await f.read(1)).state, "started");
  assert.equal((await f.read(2)).state, "queued");
});

test("startup pruning restores a continuation closed while the worker was asleep", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await f.child(3, 1);
  f.tabs.delete(3);
  const restarted =
    await import("../src/custom/company-applications.js?handoff-restart");
  await restarted.companyApplication(0, "", "prune");
  assert.equal((await f.read(1)).state, "started");
  assert.equal((await f.read(2)).state, "queued");
});

test("starting a waiting tab moves its application there without queueing it again", async () => {
  const f = fixture();
  await f.start(1);
  await f.start(2, posting("2"));
  await f.child(3, 1);
  assert.equal((await applicationRun(1, posting(), "start")).state, "started");
  assert.equal((await f.read(3)).state, "handed-off");
  assert.equal((await f.read(2)).state, "queued");
});

test("starting again after a receipt is a new application with its own place", async () => {
  const f = fixture();
  await f.start(1);
  const first = await f.read(1);
  await f.start(2, posting("2"));
  await finishApplication(1, posting());
  assert.equal((await f.read(2)).state, "started");
  const again = await applicationRun(1, posting(), "start");
  assert.equal(again.state, "queued");
  assert.notEqual((await f.read(1)).id, first.id);
});

test("closing a just-created verification tab waits for inheritance before removing its record", async () => {
  const f = fixture();
  await f.start(1);
  const get = chrome.tabs.get;
  let releaseLookup;
  chrome.tabs.get = async (id) => {
    await new Promise((resolve) => (releaseLookup = resolve));
    return get(id);
  };
  const opening = f.child(3, 1, activation);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const closing = f.close(3);
  releaseLookup();
  await Promise.all([opening, closing]);
  assert.equal(f.values["jobsApplicationRun:3"], undefined);
  assert.equal(f.values[queueKey].rows[3], undefined);
  assert.equal((await f.read(1)).state, "started");
});
