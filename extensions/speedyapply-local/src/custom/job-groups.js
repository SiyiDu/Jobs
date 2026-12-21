import { applicationRunKey } from "./application-run.js";
import { storePanelRecord } from "./panel-state.js";
import { JobsBrand } from "./brand.js";
import { consoleSnapshot } from "./console-background.js";
import { queueGroup, queueLabels } from "./console-model.js";
import { JobsTabProfiles } from "./tab-profiles.js";

const key = "jobsKeepWindows";
const styles = {
  main: { title: "投递中", color: "blue" },
  check: { title: queueLabels.check, color: "red" },
  deferred: { title: queueLabels.deferred, color: "grey" },
};

// A worker restart preserves session storage. Reloading an unpacked extension
// clears it while Chrome keeps the actual tabs and groups. Back up only IDs
// and counters, never links, form data or a pending fill reservation.
let pending = Promise.resolve();
const opening = new Map();
function change(fn) {
  const task = pending.then(async () => {
    const active = (await chrome.storage.session.get(key))[key];
    const windows = active || (await chrome.storage.local.get(key))[key] || {};
    if (!active) {
      for (const state of /** @type {any[]} */ (Object.values(windows))) {
        delete state.revision;
        state.recovering = true;
      }
    }
    let before = active ? JSON.stringify(windows) : "";
    async function checkpoint() {
      const next = JSON.stringify(windows);
      if (next === before) return;
      const backup = structuredClone(windows);
      for (const state of /** @type {any[]} */ (Object.values(backup)))
        delete state.revision;
      await chrome.storage.local.set({ [key]: backup });
      await chrome.storage.session.set({ [key]: windows });
      before = next;
    }
    try {
      return await fn(windows, checkpoint);
    } finally {
      await checkpoint();
    }
  });
  pending = task.then(
    () => {},
    () => {},
  );
  return task;
}

async function place(state, name, tabs) {
  if (!tabs.length) return;
  const groupId = state.groups[name];
  const tabIds = tabs.filter((t) => t.groupId !== groupId).map((t) => t.id);
  if (!tabIds.length) return;
  if (groupId !== undefined) {
    try {
      await chrome.tabs.group({ groupId, tabIds });
      return;
    } catch {
      // Chrome deletes empty groups, including when their last job moves.
      if (await chrome.tabGroups.get(groupId).catch(() => null))
        throw Error("无法移动岗位标签页");
    }
  }
  const id = await chrome.tabs.group({
    tabIds,
    createProperties: { windowId: state.windowId },
  });
  state.groups[name] = id;
  await chrome.tabGroups.update(id, {
    ...styles[name],
    collapsed: name !== "main" && !tabs.some((t) => t.active),
  });
}

// Upgrade windows created before durable tracking. The title and colour alone
// cannot identify a Jobs group. Only recover tabs launched by this extension.
// Multiple old groups may exist after a reload. Move their verified members
// into the first surviving group of each kind without closing any tabs.
async function adoptGroups(state, tabs) {
  const groups = await chrome.tabGroups.query({ windowId: state.windowId });
  // A group dragged to a new window is no longer a destination here.
  for (const name of Object.keys(state.groups))
    if (!groups.some((group) => group.id === state.groups[name]))
      delete state.groups[name];
  const kinds = new Map();
  for (const group of groups) {
    const name = Object.keys(styles).find(
      (k) => styles[k].title === group.title && styles[k].color === group.color,
    );
    if (name) kinds.set(group.id, name);
  }
  const candidates = tabs.filter(
    (tab) => kinds.has(tab.groupId) && !state.jobs[tab.id],
  );
  if (!candidates.length) return;
  const runs = /** @type {Record<string,{fromJobs?:boolean,id?:string}>} */ (
    await chrome.storage.local.get(
      candidates.map((t) => applicationRunKey(t.id)),
    )
  );
  const launched = candidates.filter(
    (tab) => runs[applicationRunKey(tab.id)]?.fromJobs,
  );
  const identities = await JobsTabProfiles.groupIdentities(launched);
  const byRun = new Map();
  for (const tab of launched) {
    const run = runs[applicationRunKey(tab.id)];
    if (run.id && identities[tab.id]) byRun.set(run.id, identities[tab.id]);
  }
  for (const tab of launched) {
    const run = runs[applicationRunKey(tab.id)];
    const name = kinds.get(tab.groupId);
    const id =
      identities[tab.id] ||
      byRun.get(run.id) ||
      (run.id ? "run:" + run.id : "tab:" + tab.id);
    state.jobs[tab.id] = id;
    state.groups[name] ??= tab.groupId;
    if (name === "deferred") (state.restoreDeferred ??= {})[tab.id] = true;
    if (name !== "main") (state.lastGroup ??= {})[id] = name;
  }
}

async function reconcile(state, starting = false) {
  const tabs = await chrome.tabs.query({ windowId: state.windowId });
  if (starting || state.recovering) await adoptGroups(state, tabs);
  const managed = tabs.filter((t) => state.jobs[t.id]);
  if (state.recovering) {
    for (const tab of managed) {
      if (tab.groupId === state.groups.deferred)
        (state.restoreDeferred ??= {})[tab.id] = true;
    }
    delete state.recovering;
  }
  // Closing a whole group looks like a burst of tab removals. Don't
  // reconstruct it when all main jobs disappeared together.
  if (
    !starting &&
    state.main.length > 1 &&
    !managed.some((t) => state.main.includes(state.jobs[t.id]))
  ) {
    delete state.owner;
  }
  state.jobs = Object.fromEntries(managed.map((t) => [t.id, state.jobs[t.id]]));
  const rows = await consoleSnapshot({
    reviews: false,
    queueTabs: managed,
  });
  const byJob = new Map();
  const reported = new Set();
  for (const row of rows) {
    const job = state.jobs[row.tabId];
    reported.add(job);
    // Deferred is a user decision. Restore its panel record once the current
    // page publishes its identity, even when that happens after the board.
    if (state.restoreDeferred?.[row.tabId] && row.queueId) {
      if (!row.deferred) {
        await storePanelRecord(row.tabId, "deferred", row.queueId);
        row.deferred = true;
      }
      delete state.restoreDeferred[row.tabId];
    }
    const group = queueGroup(row);
    if (
      group === "deferred" ||
      (group === "check" && byJob.get(job) !== "deferred")
    )
      byJob.set(job, group);
  }
  const buckets = { main: [], check: [], deferred: [] };
  // Status observers may not yet have reattached. Absence of a fresh status
  // must not move a red/grey tab back into the main group.
  for (const tab of managed) {
    const job = state.jobs[tab.id];
    if (!reported.has(job) && !byJob.has(job)) {
      const prior =
        state.lastGroup?.[job] ||
        ["check", "deferred"].find(
          (name) => state.groups[name] === tab.groupId,
        );
      if (prior) byJob.set(job, prior);
    }
    buckets[byJob.get(job) || "main"].push(tab);
  }
  state.lastGroup = Object.fromEntries(byJob);
  if (state.restoreDeferred)
    for (const id of Object.keys(state.restoreDeferred))
      if (!state.jobs[id]) delete state.restoreDeferred[id];
  state.main = [...new Set(buckets.main.map((t) => state.jobs[t.id]))];
  for (const [name, members] of Object.entries(buckets))
    await place(state, name, members);
}

function publish(state, stopped = false, error = "") {
  const owner = state.owner;
  if (!owner) return;
  void chrome.tabs
    .sendMessage(
      owner.tabId,
      {
        type: "jobs:keep-changed",
        session: owner.session,
        main: state.main.length,
        stopped,
        error,
      },
      { documentId: owner.documentId },
    )
    .catch(() => {});
}

async function command(windows, message, sender, controller, checkpoint) {
  const { windowId, id: tabId } = sender.tab;
  const { documentId } = sender;
  const { session, action, count, revision } = message;
  if (action !== "start" && !windows[windowId]) return { stopped: true };
  if (
    ["start", "sync", "resume"].includes(action) &&
    (!Number.isInteger(count) || count < 1 || count > 50)
  )
    throw Error("数量无效");
  const state = (windows[windowId] ??= {
    windowId,
    jobs: {},
    main: [],
    groups: {},
  });
  const owns =
    state.owner?.tabId === tabId &&
    state.owner.documentId === documentId &&
    state.owner.session === session;
  if (action === "resume" || (action === "stop" && !owns)) {
    if (state.owner?.tabId !== tabId || state.owner.session !== session)
      return { stopped: true };
    const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
    if (!frame || frame.documentId !== documentId) return { stopped: true };
    state.owner.documentId = documentId;
    delete state.revision;
  } else if (action === "start") {
    if (state.owner && state.owner.tabId !== tabId) {
      const live = await chrome.tabs
        .sendMessage(
          state.owner.tabId,
          { type: "jobs:keep-owner" },
          { documentId: state.owner.documentId },
        )
        .catch(() => null);
      if (live?.session === state.owner.session)
        throw Error("本窗口已有岗位列表在补充，请先停止那一页");
    }
    state.owner = { tabId, documentId, session };
  } else if (!owns) return { stopped: true };
  if (action === "stop") {
    delete state.owner;
    return { stopped: true };
  }
  if (action === "cancel") {
    delete state.revision;
    return {};
  }
  await reconcile(state, action === "start");
  if (!state.owner) return { stopped: true };
  if (["start", "sync", "resume"].includes(action)) {
    state.count = count;
    if (revision) state.revision = revision;
    else delete state.revision;
    return { main: state.main.length };
  }
  if (action !== "fill" || !Array.isArray(message.links))
    throw Error("无效的补充请求");
  const room =
    revision && state.revision === revision
      ? Math.max(0, state.count - state.main.length)
      : 0;
  delete state.revision;
  const links = message.links.slice(0, room);
  const untried = message.links.slice(room).map((link) => link.jobId);
  if (!links.length)
    return { opened: [], skipped: [], untried, main: state.main.length };
  const result = await JobsTabProfiles.openBatch({ links }, sender, {
    known: new Set(Object.values(state.jobs)),
    current: () => !controller.signal.aborted,
    async track(id, jobId) {
      state.jobs[id] = jobId;
      state.main.push(jobId);
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab) await place(state, "main", [tab]);
      // A reload can interrupt a batch before openBatch returns.
      await checkpoint();
    },
  });
  return {
    ...result,
    untried: [...result.untried, ...untried],
    main: state.main.length,
  };
}

let timer;
const dirty = new Set();
function schedule(id) {
  dirty.add(id);
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    const ids = [...dirty];
    dirty.clear();
    void change(async (windows) => {
      for (const state of /** @type {any[]} */ (Object.values(windows))) {
        if (!state.owner || !ids.some((id) => state.jobs[id])) continue;
        const prior = state.main.length,
          owner = state.owner;
        try {
          await reconcile(state);
          if (!state.owner) publish({ ...state, owner }, true);
          else if (state.main.length !== prior) publish(state);
        } catch {
          publish(state, false, "分组更新失败，将自动重试");
        }
      }
    }).catch(() => {});
  }, 120);
}

export function initializeJobGroups() {
  // A still-running unpacked install can load new source before Chrome
  // reloads the manifest. Keep other background modules working meanwhile.
  if (!chrome.webNavigation || !chrome.tabGroups) return;
  // Tab and group numbers can be reused in a different browser session.
  chrome.runtime.onStartup.addListener(() => {
    void change((windows) => {
      for (const id of Object.keys(windows)) delete windows[id];
    }).catch(() => {});
  });
  // Chrome can report the active tab as opener for a background Apply.
  // Use the navigation source for grouping only, never for Profile binding.
  chrome.webNavigation.onCreatedNavigationTarget.addListener(
    ({ sourceTabId, tabId }) => {
      void change(async (windows) => {
        const state = Object.values(windows).find(
          (s) => s.owner && s.jobs[sourceTabId],
        );
        if (!state) return;
        const tab = await chrome.tabs.get(tabId);
        if (tab.windowId !== state.windowId || state.jobs[tabId]) return;
        state.jobs[tabId] = state.jobs[sourceTabId];
        schedule(tabId);
      }).catch(() => {});
    },
  );
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (
      msg?.type !== "jobs:keep" ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !sender.documentId ||
      !sender.tab?.id ||
      sender.origin !== JobsBrand.origin ||
      !msg.session
    )
      return;
    if (["cancel", "stop"].includes(msg.action)) {
      const current = opening.get(sender.tab.id);
      if (
        current?.session === msg.session &&
        current.documentId === sender.documentId
      )
        current.controller.abort();
    }
    const inflight = msg.action === "fill" ? new AbortController() : null;
    if (inflight)
      opening.set(sender.tab.id, {
        controller: inflight,
        session: msg.session,
        documentId: sender.documentId,
      });
    change((windows, checkpoint) =>
      command(windows, msg, sender, inflight, checkpoint),
    )
      .finally(() => {
        if (inflight && opening.get(sender.tab.id)?.controller === inflight)
          opening.delete(sender.tab.id);
      })
      .then(
        (data) => reply({ data }),
        (error) => reply({ error: error.message }),
      );
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" && area !== "local") return;
    for (const name of Object.keys(changes)) {
      const match =
        /^(?:jobsPanel|jobsOperator|jobsTabBinding):(\d+)(?::(?:status|review|deferred))?$/.exec(
          name,
        );
      if (match) schedule(Number(match[1]));
    }
  });
  function leave(id) {
    opening.get(id)?.controller.abort();
    void change((windows) => {
      for (const state of /** @type {any[]} */ (Object.values(windows))) {
        if (state.owner?.tabId === id) delete state.owner;
        if (state.jobs[id]) schedule(id);
      }
    }).catch(() => {});
  }
  chrome.tabs.onRemoved.addListener(leave);
  chrome.tabs.onDetached.addListener(leave);
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (info.url && !info.url.startsWith(JobsBrand.origin + "/")) leave(id);
  });
  chrome.windows.onRemoved.addListener((id) => {
    void change((windows) => {
      delete windows[id];
    }).catch(() => {});
  });
}
