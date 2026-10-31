import { signInScope } from "./sign-in-scope.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsBrand } from "./brand.js";

// One application per tab: whether it has started, whether the person paused
// it, whether the Jobs website opened it, and which posting's Apply it has
// pressed. It follows the tab through the employer's own pages (sign-in,
// steps, a reload) and a child tab its Apply opens, and ends when the tab
// reaches another employer or closes. A record without a state is an
// application that has not started.
const storageKey = (tabId) => "jobsApplicationRun:" + tabId;
const states = { start: "started", resume: "started", pause: "paused" };
// Only pending operations live here. Session storage remains the durable state.
const pending = new Map();
const opening = new Map();
function serialize(key, operation) {
  const task = (pending.get(key) || Promise.resolve())
    .catch(() => {})
    .then(operation);
  pending.set(key, task);
  const release = () => {
    if (pending.get(key) === task) pending.delete(key);
  };
  void task.then(release, release);
  return task;
}
/** @typedef {{state:string, company:string, host:string, at:number, fromJobs?:boolean, entered?:string}} ApplicationRecord */

function scope(url) {
  const key = JobsJobMatch.key(url);
  const page = new URL(url);
  const dayforceTenant =
    /(^|\.)dayforcehcm\.com$/.test(page.hostname) &&
    page.pathname.match(/^\/[^/]+\/([^/]+)\/candidateportal(?:\/|$)/)?.[1];
  return {
    company:
      (key && JobsJobMatch.companyFromKey(key)) ||
      (dayforceTenant ? JSON.stringify(["dayforce", dayforceTenant]) : ""),
    host: page.host,
  };
}
const accountSite = (host) =>
  /(^|\.)dayforcehcm\.com$/.test(host)
    ? "dayforce"
    : /^(careers\.tiktok\.com|lifeattiktok\.com)$/.test(host)
      ? "tiktok"
      : "";
const posting = (url) =>
  JobsJobMatch.key(url) || new URL(url).origin + new URL(url).pathname;
// Sign-in and account pages carry no posting identity; within one site they
// still belong to the application that led there. A tab Jobs opened belongs
// to the first employer it reaches.
function sameApplication(record, current) {
  if (!record.state) return true;
  return record.company && current.company
    ? record.company === current.company
    : record.host === current.host ||
        (!!accountSite(record.host) &&
          accountSite(record.host) === accountSite(current.host));
}

/** @param {number} tabId @param {string} url @param {"read"|"start"|"pause"|"resume"|"enter"} action */
export async function applicationRun(tabId, url, action) {
  await opening.get(tabId);
  return serialize(storageKey(tabId), () =>
    changeApplication(tabId, url, action),
  );
}
async function changeApplication(tabId, url, action) {
  const key = storageKey(tabId);
  const current = scope(url);
  const stored = /** @type {ApplicationRecord | undefined} */ (
    (await chrome.storage.session.get(key))[key]
  );
  const record = stored && sameApplication(stored, current) ? stored : null;
  if (stored && !record) await chrome.storage.session.remove(key);
  if (action === "read")
    return {
      state: record?.state || "",
      fromJobs: !!record?.fromJobs,
      entered: !!record?.entered && record.entered === posting(url),
    };
  if (action === "enter") {
    if (record?.state !== "started") throw Error("申请尚未开始");
    if (record.entered === posting(url)) return { ok: false };
    await chrome.storage.session.set({
      [key]: { ...record, entered: posting(url) },
    });
    return { ok: true };
  }
  const state = states[action];
  if (!state) throw Error("Unknown application action");
  await chrome.storage.session.set({
    [key]: {
      ...record,
      ...(record?.state ? {} : current),
      state,
      at: Date.now(),
    },
  });
  // Every frame of the tab belongs to this application and follows it.
  void chrome.tabs
    .sendMessage(tabId, { type: "jobs:application-run-changed", state })
    .catch(() => {});
  return { state };
}

// A tab opened from the Jobs website is an application Jobs started; a tab an
// application's Apply opens continues that application.
async function opened(tab) {
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  const parentKey = storageKey(tab.openerTabId);
  await pending.get(parentKey)?.catch(() => {});
  const [opener, saved] = await Promise.all([
    chrome.tabs.get(tab.openerTabId).catch(() => null),
    chrome.storage.session.get(parentKey),
  ]);
  const parent = /** @type {ApplicationRecord | undefined} */ (
    saved[parentKey]
  );
  const website = (() => {
    try {
      return new URL(opener?.url || "").origin === JobsBrand.origin;
    } catch {
      return false;
    }
  })();
  const record = website
    ? { state: "", company: "", host: "", fromJobs: true, at: Date.now() }
    : parent?.state
      ? { ...parent, at: Date.now() }
      : null;
  if (record)
    await chrome.storage.session.set({ [storageKey(tab.id)]: record });
}

// Identification and accounts without a known Profile/scope fall back to
// one press per browser session. Leaving a form never clears this attempt.
/** @param {string} url @param {"check"|"begin"|"reset"} action @param {string} kind */
export async function signInAttempt(
  url,
  action,
  kind = "sign-in",
  storage = chrome.storage.session,
) {
  const host = new URL(url).host;
  const key =
    "jobsSignIn:" +
    (kind === "identify" ? host : signInScope(url) || host) +
    ":" +
    kind;
  const legacyKey = "jobsSignIn:" + host + ":" + kind;
  return serialize("jobsSignIn:operations", async () => {
    const attempted = !!(
      (await storage.get(key))[key] || (await storage.get(legacyKey))[legacyKey]
    );
    if (action === "check") return { attempted };
    if (action === "reset") {
      await storage.remove([key, legacyKey]);
      return { ok: true };
    }
    if (action !== "begin") throw Error("Unknown application action");
    if (attempted) return { ok: false };
    await storage.set({ [key]: Date.now() });
    return { ok: true };
  });
}
export async function clearSignInAttempts(storage = chrome.storage.session) {
  return serialize("jobsSignIn:operations", async () => {
    const keys = storage.getKeys
      ? await storage.getKeys()
      : Object.keys(await storage.get(null));
    await storage.remove(keys.filter((key) => key.startsWith("jobsSignIn:")));
  });
}

export function initializeApplicationRuns() {
  chrome.tabs.onCreated.addListener((tab) => {
    const task = opened(tab).catch(() => {});
    opening.set(tab.id, task);
    void task.then(() => {
      if (opening.get(tab.id) === task) opening.delete(tab.id);
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void chrome.storage.session.remove(storageKey(tabId)).catch(() => {});
  });
}
