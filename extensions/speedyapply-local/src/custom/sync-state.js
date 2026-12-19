// The worker owns one persistent outbox and serializes all connection changes,
// including token expiry observed by the HTTP client. Reads never expose storage to pages.
import { publicJobUrl } from "./public-job-url.js";
import { oracleCareersTenantPosting } from "./oracle-site.js";
const KEY = "jobsSyncV1";
let queue = Promise.resolve();
/** @template T @param {()=>T|Promise<T>} fn @returns {Promise<T>} */
const serial = (fn) => {
  const task = queue.then(fn);
  queue = task.then(
    () => {},
    () => {},
  );
  return task;
};
const read = async () =>
  /** @type {import('./sync-types').SyncState} */ (
    (await chrome.storage.local.get(KEY))[KEY] || {
      deviceId: crypto.randomUUID(),
      outbox: [],
      connected: false,
    }
  );
const write = (state) => chrome.storage.local.set({ [KEY]: state });

export const syncState = Object.freeze({ serial, read, write });
export const submissionUrl = (value) => {
  const url = publicJobUrl(value);
  return url ? oracleCareersTenantPosting(new URL(url)) || url : url;
};
