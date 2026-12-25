import { applicationStorage } from "./application-storage.js";
// One active application per employer, across tabs and frames. An application
// can span tabs (Apply's new tab, an account or verification page): the tab
// that joined it last acts and its other tabs wait, so closing that tab hands
// back to the previous one. A receipt ends the application in all its tabs.
// Durable rows survive worker suspension; only the in-flight storage
// transaction is in memory.
const key = "jobsCompanyApplicationsV1";
/** @type {Promise<unknown>} */
let pending = Promise.resolve();
/** @typedef {{scope:string,app:string,order:number,seq:number,paused:boolean,posting?:string}} Row */
/** @typedef {{rows:Record<string,Row>,owners:Record<string,string>,finished:Record<string,boolean>,sequence:number}} Queue */
/** @param {Queue} data @param {string} tab */
const phase = (data, tab) => {
  const row = data.rows[tab];
  if (!row) return "";
  if (data.finished[row.app]) return "finished";
  if (row.paused) return "paused";
  if (duplicate(data, row)) return "handed-off";
  if (data.owners[row.scope] !== row.app) return "queued";
  const latest = Object.values(data.rows).every(
    (other) => other.app !== row.app || other.seq <= row.seq,
  );
  return latest ? "started" : "handed-off";
};
// Keep the first form in control when another board reaches the same
// requisition. Independent tabs keep their own Profile and action claims.
/** @param {Queue} data @param {Row} row */
function duplicate(data, row) {
  return (
    !!row.posting &&
    Object.values(data.rows).some(
      (other) =>
        other.scope === row.scope &&
        other.posting === row.posting &&
        other.order < row.order &&
        !data.finished[other.app],
    )
  );
}
/** @param {Queue} data */
function promote(data) {
  const live = Object.values(data.rows).filter(
    (row) => !data.finished[row.app] && !duplicate(data, row),
  );
  for (const scope of new Set([
    ...Object.keys(data.owners),
    ...live.map((row) => row.scope),
  ])) {
    // Pausing or awaiting a person retains the active application's position.
    if (
      live.some((row) => row.scope === scope && row.app === data.owners[scope])
    )
      continue;
    delete data.owners[scope];
    const next = live
      .filter((row) => row.scope === scope && !row.paused)
      .sort((a, b) => a.order - b.order)[0];
    if (next) data.owners[scope] = next.app;
  }
}
export function companyApplication(tabId, scope, action, options = {}) {
  const work = async () => {
    const storage = applicationStorage;
    /** @type {Queue} */
    const data = {
      rows: {},
      owners: {},
      finished: {},
      sequence: 0,
      .../** @type {Partial<Queue>} */ ((await storage.get(key))[key]),
    };
    const before = Object.fromEntries(
      Object.keys(data.rows).map((tab) => [tab, phase(data, tab)]),
    );
    const row = data.rows[tabId];
    if (action === "release") {
      if (!row && options.finished) return { state: "" };
      if (options.finished) {
        data.finished[row.app] = true;
        if (row.posting) {
          for (const other of Object.values(data.rows))
            if (other.scope === row.scope && other.posting === row.posting)
              data.finished[other.app] = true;
        }
      }
      delete data.rows[tabId];
    } else if (action === "claim") {
      const app = String(options.application);
      if (!row || row.scope !== scope || row.app !== app) {
        // A tab joining a running application keeps that application's place.
        const joined = Object.values(data.rows).find(
          (other) => other.app === app && other.scope === scope,
        );
        data.rows[tabId] = {
          scope,
          app,
          order: joined?.order ?? ++data.sequence,
          seq: ++data.sequence,
          paused: options.paused === true,
          ...(options.posting ? { posting: options.posting } : {}),
        };
      } else {
        if (options.posting) row.posting = options.posting;
        row.paused = options.paused === true;
        // The tab where the person starts or resumes acts for its application.
        if (options.resume) row.seq = ++data.sequence;
      }
    } else if (action === "prune") {
      const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
      for (const tab of Object.keys(data.rows))
        if (
          !open.has(Number(tab)) ||
          (options.applications &&
            !options.applications.has(data.rows[tab].app))
        )
          delete data.rows[tab];
    } else throw Error("Unknown company queue action");
    promote(data);
    if (Object.keys(data.rows).length) await storage.set({ [key]: data });
    else await storage.remove(key);
    // Save before waking a successor. A missed message is recovered on its read.
    for (const tab of Object.keys(data.rows)) {
      const state = phase(data, tab);
      if (state !== before[tab])
        void chrome.tabs
          .sendMessage(Number(tab), {
            type: "jobs:application-run-changed",
            state,
          })
          .catch(() => {});
    }
    return { state: phase(data, tabId) };
  };
  const result = pending.catch(() => {}).then(work);
  pending = result;
  return result;
}
