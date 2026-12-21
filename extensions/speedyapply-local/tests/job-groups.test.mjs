import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fixtureSource } from "./helpers/fixture.mjs";

const source = await fixtureSource(["job-groups"], {
  start: ["initializeJobGroups"],
  doubles: {
    "console-background": ["consoleSnapshot"],
    "panel-state": ["storePanelRecord"],
    "tab-profiles": ["JobsTabProfiles"],
  },
});
const origin = "https://jobs.siyidu.com";
const owner = {
  tab: { id: 7, windowId: 1 },
  origin,
  frameId: 0,
  id: "jobs",
  documentId: "board",
};
const key = "jobsKeepWindows";

function environment() {
  const local = {},
    tabs = [],
    groups = [],
    statuses = [],
    opened = [],
    parked = [];
  const storage = (data) => ({
    async get(keys) {
      return Object.fromEntries(
        [keys].flat().map((k) => [k, structuredClone(data[k])]),
      );
    },
    async set(update) {
      Object.assign(data, structuredClone(update));
    },
  });
  let doc = owner.documentId;
  function install(session = {}) {
    let receive;
    const ignore = { addListener() {} };
    const chrome = {
      runtime: {
        id: owner.id,
        onStartup: ignore,
        onMessage: {
          addListener(fn) {
            receive = fn;
          },
        },
      },
      storage: {
        session: storage(session),
        local: storage(local),
        onChanged: ignore,
      },
      webNavigation: {
        onCreatedNavigationTarget: ignore,
        getFrame: async () => ({ documentId: doc }),
      },
      windows: { onRemoved: ignore },
      tabGroups: {
        query: async () => structuredClone(groups),
        update: async (id, style) =>
          Object.assign(
            groups.find((g) => g.id === id),
            style,
          ),
        get: async (id) => groups.find((g) => g.id === id),
      },
      tabs: {
        onRemoved: ignore,
        onUpdated: ignore,
        onDetached: ignore,
        query: async ({ windowId }) =>
          structuredClone(tabs.filter((t) => t.windowId === windowId)),
        get: async (id) => tabs.find((t) => t.id === id),
        async group({ tabIds, groupId }) {
          const id = groupId ?? groups.length + 11;
          if (groupId === undefined) groups.push({ id, windowId: 1 });
          for (const tab of tabs) if (tabIds.includes(tab.id)) tab.groupId = id;
          return id;
        },
      },
    };
    const JobsTabProfiles = {
      groupIdentities: async (list) =>
        Object.fromEntries(list.map((t) => [t.id, t.jobId])),
      async openBatch({ links }, _, keeper) {
        for (const link of links) {
          const id = 100 + opened.length;
          tabs.push({ windowId: 1, id, groupId: -1 });
          opened.push(link.jobId);
          await keeper.track(id, link.jobId);
        }
        return { opened: links.map((l) => l.jobId), skipped: [], untried: [] };
      },
    };
    vm.runInNewContext(source, {
      chrome,
      structuredClone,
      AbortController,
      URL,
      JobsTabProfiles,
      consoleSnapshot: async () => structuredClone(statuses),
      storePanelRecord: async (...args) => parked.push(args),
    });
    return async (action, more = {}, sender = owner) => {
      const result = await new Promise((resolve) =>
        receive(
          { type: "jobs:keep", action, session: "one", count: 2, ...more },
          sender,
          resolve,
        ),
      );
      assert.equal(result.error, undefined);
      return result.data;
    };
  }
  return {
    install,
    local,
    tabs,
    groups,
    statuses,
    opened,
    parked,
    document: (id) => {
      doc = id;
    },
  };
}
const fill = { revision: "old", links: [{ jobId: "a" }, { jobId: "b" }] };

test("a fresh worker and board reclaim only their own keeper, without reusing old fill reservations", async () => {
  const h = environment();
  let send = h.install();
  await send("start");
  await send("sync", { revision: "old" });
  await send("fill", fill);
  const ids = h.groups.map((g) => g.id);
  await send("sync", { revision: "old" });
  assert.equal(h.local[key][1].revision, undefined);
  h.tabs.pop();
  send = h.install();
  const fresh = { ...owner, documentId: "fresh" };
  h.document(fresh.documentId);
  assert.equal((await send("resume", {}, owner)).stopped, true);
  assert.equal(
    (await send("resume", {}, { ...fresh, tab: { id: 8, windowId: 1 } }))
      .stopped,
    true,
  );
  assert.equal(
    (await send("resume", { session: "wrong" }, fresh)).stopped,
    true,
  );
  assert.equal((await send("resume", { revision: "new" }, fresh)).main, 1);
  assert.equal((await send("fill", fill, owner)).stopped, true);
  assert.equal((await send("fill", fill, fresh)).opened.length, 0);
  await send("sync", { revision: "current" }, fresh);
  await send(
    "fill",
    { revision: "current", links: [{ jobId: "c" }, { jobId: "d" }] },
    fresh,
  );
  assert.deepEqual(h.opened, ["a", "b", "c"]);
  assert.deepEqual(
    h.groups.map((g) => g.id),
    ids,
  );
  await send("stop", {}, fresh);
  assert.equal((await h.install()("resume", {}, fresh)).stopped, true);
});

test("legacy recovery consolidates verified Jobs tabs, retains parked jobs and leaves unrelated groups alone", async () => {
  const h = environment();
  for (const [i, title, color] of [
    [1, "投递中", "blue"],
    [2, "投递中", "blue"],
    [3, "需要排查", "red"],
    [4, "已搁置", "grey"],
    [5, "投递中", "blue"],
  ]) {
    h.groups.push({ id: i, title, color, windowId: 1 });
    h.tabs.push({ id: i, groupId: i, jobId: "job" + i, windowId: 1 });
    if (i !== 5)
      h.local["jobsApplicationRun:" + i] = { fromJobs: true, id: String(i) };
  }
  const send = h.install();
  assert.equal((await send("start")).main, 2);
  assert.deepEqual(
    h.tabs.map((t) => t.groupId),
    [1, 1, 3, 4, 5],
  );
  const next = h.install();
  assert.equal((await next("resume")).main, 2);
  h.statuses.push({ tabId: 4, queueId: "q", status: { phase: "in-progress" } });
  assert.equal((await next("sync")).main, 2);
  assert.deepEqual(h.parked, [[4, "deferred", "q"]]);
  assert.deepEqual(h.opened, []);
});
