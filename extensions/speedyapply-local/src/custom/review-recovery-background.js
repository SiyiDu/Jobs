import { JobsPrivateSession } from "./private-session.js";
import { validOptionsZh } from "./review-recovery.js";

const prefix = "jobsReviewRecovery:";
let queue = Promise.resolve();
const serial = (action) => {
  const task = queue.then(action);
  queue = task.catch(() => {});
  return task;
};
// A stale saved answer the card offers for renewal: its record and the value
// the page was given.
const validReconfirm = (value) =>
  !!value &&
  typeof value === "object" &&
  Object.keys(value).every((key) => ["savedKey", "value"].includes(key)) &&
  typeof value.savedKey === "string" &&
  value.savedKey.length <= 5000 &&
  JSON.stringify(value.value ?? null).length <= 5000;
const validItems = (items) =>
  Array.isArray(items) &&
  items.length <= 90 &&
  JSON.stringify(items).length <= 250000 &&
  items.every(
    (item) =>
      typeof item.shape === "string" &&
      item.shape.length <= 20000 &&
      /^[a-f0-9]{64}$/.test(item.valueHash) &&
      [item.requirementHash, item.optionsHash].every(
        (hash) => hash === undefined || /^[a-f0-9]{64}$/.test(hash),
      ) &&
      Array.isArray(item.options) &&
      item.options.length <= 1000 &&
      item.options.every(
        (option) =>
          typeof option.value === "string" && typeof option.label === "string",
      ) &&
      item.meta &&
      Object.entries(item.meta).every(([key, value]) =>
        ["questionZh", "answerZh", "reason", "source", "failureLabel"].includes(
          key,
        )
          ? typeof value === "string" && value.length <= 2000
          : key === "reconfirm"
            ? validReconfirm(value)
            : key === "optionsZh"
              ? validOptionsZh(value)
              : ["failure", "omitted", "needsConfirmation"].includes(key) &&
                typeof value === "boolean",
      ),
  );

export async function reviewRecoveryRequest(message, sender) {
  if (
    sender.id !== chrome.runtime.id ||
    !Number.isInteger(sender.tab?.id) ||
    !sender.documentId ||
    !Number.isInteger(sender.frameId) ||
    (sender.documentLifecycle && sender.documentLifecycle !== "active") ||
    !/^[a-f0-9]{64}$/.test(message.scope || "") ||
    typeof message.owner !== "string" ||
    message.owner.length > 100
  )
    throw Error("Application document required");
  const epoch = JobsPrivateSession.epoch;
  const key = prefix + sender.tab.id + ":" + sender.frameId;
  return serial(async () => {
    JobsPrivateSession.assertCurrent(epoch);
    const stored = /** @type {any} */ (
      (await chrome.storage.local.get(key))[key]
    );
    JobsPrivateSession.assertCurrent(epoch);
    const same =
      stored?.documentId === sender.documentId &&
      stored?.scope === message.scope;
    if (message.action === "read")
      return {
        items: same && Date.now() - stored.at < 86400000 ? stored.items : [],
      };
    if (message.action === "clear") {
      if (same && stored.owner === message.owner)
        await chrome.storage.local.remove(key);
    } else if (message.action === "put" && Array.isArray(message.items)) {
      // Best-effort per row. Preserve small cards if a large directory or
      // malformed card exceeds this private journal's bounds.
      let size = 2;
      const accepted = [];
      for (const item of message.items.slice(0, 90)) {
        if (!item || !validItems([item])) continue;
        const cost = JSON.stringify(item).length + 1;
        if (size + cost > 250000) continue;
        accepted.push(item);
        size += cost;
      }
      if (message.items.length && !accepted.length)
        throw Error("Invalid review recovery");
      JobsPrivateSession.assertCurrent(epoch);
      await chrome.storage.local.set({
        [key]: {
          documentId: sender.documentId,
          scope: message.scope,
          owner: message.owner,
          at: Date.now(),
          items: accepted.map(
            ({
              shape,
              valueHash,
              options,
              meta,
              requirementHash,
              optionsHash,
            }) => ({
              ...(requirementHash ? { requirementHash } : {}),
              ...(optionsHash ? { optionsHash } : {}),
              shape,
              valueHash,
              options: options.map(({ value, label }) => ({ value, label })),
              meta,
            }),
          ),
        },
      });
      // A connection clear racing this local write cannot leave private text.
      if (epoch !== JobsPrivateSession.epoch)
        await chrome.storage.local.remove(key);
    } else throw Error("Invalid review recovery");
    return { ok: true };
  });
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "jobs:review-recovery") return;
  void (async () => {
    try {
      reply(await reviewRecoveryRequest(message, sender));
    } catch (error) {
      reply({ error: error.message });
    }
  })();
  return true;
});
const clearTab = (id) =>
  serial(async () => {
    const keys = (await chrome.storage.local.getKeys()).filter((key) =>
      key.startsWith(prefix + id + ":"),
    );
    if (keys.length) await chrome.storage.local.remove(keys);
  });
chrome.tabs.onRemoved.addListener((id) => void clearTab(id).catch(() => {}));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.url) void clearTab(id).catch(() => {});
});
// A new browser session has none of the documents these explanations belong to.
chrome.runtime?.onStartup?.addListener(() => {
  void serial(async () => {
    const keys = (await chrome.storage.local.getKeys()).filter((key) =>
      key.startsWith(prefix),
    );
    const saved = /** @type {Record<string,any>} */ (
      await chrome.storage.local.get(keys)
    );
    const earlier = keys.filter(
      (key) => !(saved[key]?.at >= performance.timeOrigin),
    );
    if (earlier.length) await chrome.storage.local.remove(earlier);
  }).catch(() => {});
});
// The cache is only for still-open documents, not a history of applications.
void serial(async () => {
  const keys = (await chrome.storage.local.getKeys()).filter((key) =>
    key.startsWith(prefix),
  );
  const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
  const saved = /** @type {Record<string,any>} */ (
    await chrome.storage.local.get(keys)
  );
  const expired = keys.filter(
    (key) =>
      !open.has(Number(key.split(":")[1])) ||
      Date.now() - saved[key].at >= 86400000,
  );
  if (expired.length) await chrome.storage.local.remove(expired);
}).catch(() => {});
