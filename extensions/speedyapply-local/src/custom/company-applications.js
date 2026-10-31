// One active application per employer, across tabs and frames. Durable rows
// survive worker suspension; only the in-flight storage transaction is in memory.
const key = "jobsCompanyApplicationsV1";
/** @type {Promise<unknown>} */
let pending = Promise.resolve();
const phase = (data, tab) => {
  const row = data.rows[tab];
  if (!row) return "";
  if (row.handedOff) return "handed-off";
  if (row.paused) return "paused";
  return data.owners[row.scope] === Number(tab) ? "started" : "queued";
};
function promote(data) {
  for (const scope of new Set([
    ...Object.keys(data.owners),
    ...Object.values(data.rows).map((row) => row.scope),
  ])) {
    const owner = data.rows[data.owners[scope]];
    // Pausing or awaiting a person retains the active application's position.
    if (owner?.scope === scope && !owner.handedOff) continue;
    delete data.owners[scope];
    const next = Object.entries(data.rows)
      .filter(([, row]) => row.scope === scope && !row.paused && !row.handedOff)
      .sort((a, b) => a[1].order - b[1].order)[0];
    if (next) data.owners[scope] = Number(next[0]);
  }
}
export function companyApplication(tabId, scope, action, options = {}) {
  const work = async () => {
    const storage = chrome.storage.session;
    const data =
      /** @type {{rows:Record<string,{scope:string,order:number,paused:boolean,handedOff?:number}>,owners:Record<string,number>,sequence:number}} */ (
        (await storage.get(key))[key]
      ) || { rows: {}, owners: {}, sequence: 0 };
    const before = Object.fromEntries(
      Object.keys(data.rows).map((tab) => [tab, phase(data, tab)]),
    );
    const row = data.rows[tabId];
    if (action === "release") delete data.rows[tabId];
    else if (action === "claim") {
      if (!row || row.scope !== scope) {
        const parent = data.rows[options.fromTab];
        const transfer =
          parent?.scope === scope && data.owners[scope] === options.fromTab;
        data.rows[tabId] = {
          scope,
          order: transfer ? parent.order : ++data.sequence,
          paused: options.paused === true,
        };
        if (transfer) {
          parent.handedOff = tabId;
          data.owners[scope] = tabId;
        }
      } else {
        row.paused = options.paused === true;
        if (options.resume && row.handedOff) {
          delete row.handedOff;
          row.order = ++data.sequence;
        }
      }
    } else if (action === "prune") {
      const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
      for (const tab of Object.keys(data.rows))
        if (!open.has(Number(tab))) delete data.rows[tab];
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
