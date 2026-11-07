// Small application identities and action claims must survive extension reloads.
// Profile facts, attachments and page contents stay in their existing stores.
export const applicationStorage = {
  async get(key) {
    const saved = await chrome.storage.local.get(key);
    if (saved[key] !== undefined) return saved;
    const previous = await chrome.storage.session.get(key);
    if (previous[key] !== undefined) await this.set({ [key]: previous[key] });
    return previous;
  },
  async set(values) {
    await chrome.storage.local.set(values);
    await chrome.storage.session.remove(Object.keys(values));
  },
  async remove(keys) {
    await chrome.storage.session.remove(keys);
    await chrome.storage.local.remove(keys);
  },
  async getKeys() {
    const keys = async (storage) =>
      storage.getKeys
        ? storage.getKeys()
        : Object.keys(await storage.get(null));
    return [
      ...new Set([
        ...(await keys(chrome.storage.local)),
        ...(await keys(chrome.storage.session)),
      ]),
    ];
  },
};

// Missed tab-close events must not retain application claims indefinitely.
// Returns the IDs of applications whose tabs are still open.
export async function pruneApplicationStorage() {
  const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
  const keys = await applicationStorage.getKeys();
  const live = new Set(),
    remove = [];
  for (const key of keys) {
    const tab = key.match(/^(jobsApplicationRun|jobsTabSubmit):(\d+)$/);
    if (!tab) continue;
    if (!open.has(Number(tab[2]))) remove.push(key);
    else if (tab[1] === "jobsApplicationRun") {
      const record = /** @type {{id?:string}} */ (
        (await applicationStorage.get(key))[key]
      );
      if (record?.id) live.add(record.id);
    }
  }
  for (const key of keys) {
    if (key.startsWith("jobsAccountRun:")) {
      try {
        if (!live.has(JSON.parse(key.slice("jobsAccountRun:".length))[0]))
          remove.push(key);
      } catch {
        remove.push(key);
      }
    } else if (
      key.startsWith("jobsApplicationSignIn:") &&
      !live.has(key.split(":")[1])
    )
      remove.push(key);
  }
  if (remove.length) await applicationStorage.remove(remove);
  return live;
}
