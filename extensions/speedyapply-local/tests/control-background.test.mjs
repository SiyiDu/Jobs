import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import vm from "node:vm";
import { randomUUID, webcrypto } from "node:crypto";

const source = await fixtureSource(
  ["event-log-background", "control-background"],
  {
    start: ["initializeEventLogBackground", "initializeControlBackground"],
    doubles: { "control-config": ["JobsControlConfig"], brand: ["JobsBrand"] },
  },
);
const KEY = "jobsBrowserControlV1";

const page = (id, extra = {}) => ({
  tabId: id,
  frameId: 0,
  documentId: "document-" + id,
  revision: 1,
  url: "https://jobs.ashbyhq.com/test/job-" + id + "/application",
  title: "Engineer",
  profileId: "ng",
  profileName: "Newgrad",
  ats: "ashby",
  phase: "autofill-complete",
  visibility: "hidden",
  coverage: "partial",
  fields: [],
  counts: { total: 2, unfilled: 0, unsupported: 0 },
  actions: ["inspect", "submit"],
  observedAt: Date.now(),
  ...extra,
});
function harness({
  enabled = true,
  initial = {},
  respond,
  send,
  getTab,
  pages = [page(1)],
  requested = pages,
  clock = Date.now,
} = {}) {
  const session = structuredClone(initial),
    local = { jobsSyncV1: { profileToken: "x".repeat(64) } };
  let message,
    removed,
    updated,
    nextTimer = 0;
  const requests = [],
    deliveries = [],
    alarms = [],
    timers = new Map();
  for (const p of pages)
    session["profile_" + p.tabId] ||= { id: "ng", profileName: "Newgrad" };
  const chrome = {
    runtime: {
      id: "private-extension",
      onMessage: {
        addListener: (f) => {
          message = f;
        },
      },
    },
    storage: {
      session: {
        getKeys: async () => Object.keys(session),
        get: async () => structuredClone(session),
        remove: async (keys) => {
          for (const key of keys) delete session[key];
        },
        set: async (data) => Object.assign(session, structuredClone(data)),
      },
      local: {
        get: async () => structuredClone(local),
        set: async (data) => Object.assign(local, structuredClone(data)),
        remove: async (key) => {
          delete local[key];
        },
      },
    },
    tabs: {
      get: async (id) => (getTab ? getTab(id) : { id }),
      sendMessage: async (id, msg, target) => {
        deliveries.push({ id, msg, target });
        if (send) return send(id, msg, target);
        if (msg.type === "jobs:control-inspect") {
          const p = pages.find((p) => p.tabId === id);
          return { data: structuredClone(p) };
        }
        return {
          id: msg.command.id,
          state: "completed",
          data: {
            action: msg.command.action,
            phase: "submission_pending",
            evidence: { type: "none", text: "" },
          },
        };
      },
      onRemoved: {
        addListener: (f) => {
          removed = f;
        },
      },
      onUpdated: {
        addListener: (f) => {
          updated = f;
        },
      },
    },
    alarms: {
      create: (...args) => alarms.push(args),
      onAlarm: { addListener() {} },
    },
  };
  const context = vm.createContext({
    chrome,
    crypto: webcrypto,
    TextEncoder,
    structuredClone,
    JobsTabProfiles: undefined,
    JobsDiagnosticsBackground: undefined,

    JobsBrand: { origin: "https://jobs.siyidu.com" },
    setTimeout: (fn, ms) => {
      timers.set(++nextTimer, { fn, ms, at: clock() + ms });
      return nextTimer;
    },
    clearTimeout: (id) => timers.delete(id),
    Date: class extends Date {
      static now() {
        return clock();
      }
    },
    JSON,
    URL,
    AbortSignal,
    console,
    fetch: async (url, options) => {
      const payload = JSON.parse(options.body);
      requests.push({ url, payload, options });
      return respond
        ? respond(payload, requests.length)
        : { ok: true, json: async () => ({ enabled: true, commands: [] }) };
    },
  });
  context.JobsControlConfig = { enabled, observe: true };

  vm.runInContext(source, context);
  const register = async (p) =>
    new Promise((resolve) =>
      message(
        { type: "jobs:control-register", documentId: p.documentId },
        {
          id: chrome.runtime.id,
          tab: { id: p.tabId },
          frameId: p.frameId,
          documentId: "chrome-" + p.documentId,
          url: p.url,
        },
        resolve,
      ),
    );
  return {
    context,
    session,
    local,
    requests,
    deliveries,
    alarms,
    timers,
    register,
    message: (msg, sender) =>
      new Promise((resolve) => message(msg, sender, resolve)),
    tick: () => context.JobsBrowserControl.tick(),
    ready: async () => {
      for (const p of pages) await register(p);
      session[KEY].snapshotRequests = requested.map(
        ({ tabId, frameId, documentId }) => ({ tabId, frameId, documentId }),
      );
    },
    removed: (id) => removed(id),
    updated: (id) => updated(id, { status: "loading" }),
  };
}
const command = (sessionId, p, id = randomUUID()) => ({
  id,
  sessionId,
  target: {
    tabId: p.tabId,
    frameId: p.frameId,
    documentId: p.documentId,
    revision: p.revision,
  },
  action: "submit",
  args: {},
  expiresAt: Date.now() + 30000,
});
const response = (commands) => ({
  ok: true,
  json: async () => ({ enabled: true, commands }),
});

test("observation-only mode reports pages but never dispatches commands returned by the server", async () => {
  const h = harness({
    enabled: false,
    respond: (payload) =>
      response([command(payload.sessionId, payload.pages[0])]),
  });
  await h.ready();
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert(
    h.deliveries.every((item) => item.msg.type === "jobs:control-inspect"),
  );
});

test("same command is executed once across repeated polls and worker restart", async () => {
  let cmd;
  const respond = (payload) => {
    cmd ||= command(payload.sessionId, page(1));
    return response([cmd]);
  };
  const h = harness({ respond });
  await h.ready();
  await h.tick();
  await h.tick();
  assert.equal(
    h.deliveries.filter((d) => d.msg.type === "jobs:control-execute").length,
    1,
  );
  assert.equal(h.requests[1].payload.results[0].state, "completed");
  const restarted = harness({ initial: h.session, respond });
  await restarted.tick();
  assert.equal(
    restarted.deliveries.filter((d) => d.msg.type === "jobs:control-execute")
      .length,
    0,
  );
});

test("uncertain delivery is reported without sending a second click", async () => {
  let cmd;
  const h = harness({
    respond: (p) => response([(cmd ||= command(p.sessionId, page(1)))]),
    send: async (_, message) => {
      if (message.type === "jobs:control-inspect") return { data: page(1) };
      throw Error("Connection closed after dispatch");
    },
  });
  await h.ready();
  await h.tick();
  await h.tick();
  assert.equal(h.requests[1].payload.results[0].state, "unknown");
  assert.equal(
    h.deliveries.filter((d) => d.msg.type === "jobs:control-execute").length,
    1,
  );
});

test("same Profile name with different bound ID removes mutation capabilities", async () => {
  const h = harness({
    pages: [page(1, { profileId: "intern", profileName: "Newgrad" })],
  });
  await h.ready();
  await h.tick();
  assert.equal(h.requests[0].payload.pages[0].profileId, null);
  assert.deepEqual(h.requests[0].payload.pages[0].actions, ["inspect"]);
});

test("disconnect during exchange prevents delivery of the returned command", async () => {
  let h;
  h = harness({
    respond: (payload) => {
      h.local.jobsSyncV1.disabled = true;
      return response([command(payload.sessionId, page(1))]);
    },
  });
  await h.ready();
  await h.tick();
  assert.equal(
    h.deliveries.filter((d) => d.msg.type === "jobs:control-execute").length,
    0,
  );
});

test("an oversized review card cannot be confirmed with missing choices", async () => {
  const field = {
    id: "school",
    question: "School?",
    type: "select-one",
    required: true,
    filled: false,
    invalid: false,
    supported: true,
    options: Array.from({ length: 5001 }, (_, i) => ({
      value: "s" + i,
      label: "University " + i,
    })),
  };
  const review = {
    id: "review",
    ready: true,
    action: "submit",
    items: [{ itemId: "one", fieldId: "school", version: 1 }],
  };
  const h = harness({
    pages: [
      page(1, {
        fields: [field],
        review,
        actions: ["inspect", "answer_review", "confirm_review"],
      }),
    ],
  });
  await h.ready();
  await h.tick();
  const observed = h.requests[0].payload.pages[0];
  assert.deepEqual(observed.actions, ["inspect"]);
  assert(observed.events.some((e) => e.type === "remote_snapshot_truncated"));
});

test("different tabs execute concurrently but each tab executes sequentially with maximum three active", async () => {
  const pages = Array.from({ length: 5 }, (_, i) => page(i + 1));
  let active = 0,
    maximum = 0;
  const byTab = new Set();
  const h = harness({
    pages,
    respond: (payload) =>
      response(
        pages.flatMap((p) => [
          command(payload.sessionId, p),
          command(payload.sessionId, p),
        ]),
      ),
    send: async (id, message) => {
      if (message.type === "jobs:control-inspect")
        return { data: pages[id - 1] };
      assert(!byTab.has(id));
      byTab.add(id);
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setImmediate(resolve));
      byTab.delete(id);
      active--;
      return {
        id: message.command.id,
        state: "completed",
        data: {
          action: "submit",
          phase: "submission_pending",
          evidence: { type: "none", text: "" },
        },
      };
    },
  });
  await h.ready();
  await h.tick();
  assert(maximum > 1 && maximum <= 3);
  assert.equal(
    h.deliveries.filter((d) => d.msg.type === "jobs:control-execute").length,
    10,
  );
});
