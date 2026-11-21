import { applicationStorage } from "./application-storage.js";
import { JobsJobMatch } from "./job-match.js";
import {
  isWorkdayReceipt,
  receiptRequiresAttempt,
  receiptMatchesAttempt,
  RECEIPT_WINDOW_MS,
  workdayReceiptMatchesAttempt,
} from "./receipt-sites.js";

// The latest submit attempt in each tab. It is the only basis for attributing
// a receipt shown on a page that no longer names its posting, such as
// Workday's "Application Submitted" dialog over Candidate Home.
const key = (tabId) => "jobsTabSubmit:" + tabId;
export { RECEIPT_WINDOW_MS } from "./receipt-sites.js";
const writes = new Map();
function update(tabId, action) {
  const task = (writes.get(tabId) || Promise.resolve()).then(action);
  const settled = task.catch(() => {});
  writes.set(tabId, settled);
  void settled.finally(() => {
    if (writes.get(tabId) === settled) writes.delete(tabId);
  });
  return task;
}
export const sameSubmitAttempt = (a, b) =>
  !!a && !!b && a.jobUrl === b.jobUrl && a.at === b.at && a.id === b.id;

export function submitAttemptMatchesPage(attempt, url) {
  const age = Date.now() - attempt?.at;
  const key = attempt && JobsJobMatch.key(attempt.jobUrl);
  return (
    !!attempt &&
    Number.isFinite(attempt.at) &&
    age >= 0 &&
    age <= RECEIPT_WINDOW_MS &&
    !!key &&
    ((!receiptRequiresAttempt(url) && JobsJobMatch.same(attempt.jobUrl, url)) ||
      receiptMatchesAttempt(url, attempt.jobUrl) ||
      (JSON.parse(key)[1] === "workday" &&
        workdayReceiptMatchesAttempt(url, attempt.jobUrl)))
  );
}

// Preserved metadata is display context, not proof of a submission.
export function submissionJobForPage(job, attempt, url) {
  return !isWorkdayReceipt(url) ||
    (submitAttemptMatchesPage(attempt, url) &&
      JobsJobMatch.same(job?.appUrl, attempt?.jobUrl))
    ? job
    : undefined;
}

/** @returns {Promise<{jobUrl:string,at:number,id?:string,confirmed?:boolean}|null>} */
export async function readSubmitAttempt(tabId) {
  const value = (await applicationStorage.get(key(tabId)))[key(tabId)];
  return /** @type {any} */ (value) || null;
}
export async function rememberSubmitAttempt(tabId, jobUrl, id) {
  if (!Number.isInteger(tabId) || typeof jobUrl !== "string") return;
  return update(tabId, async () => {
    const previous = await readSubmitAttempt(tabId);
    if (
      previous?.jobUrl === jobUrl &&
      (previous.confirmed || (id && previous.id === id))
    )
      return;
    await applicationStorage.set({
      [key(tabId)]: { jobUrl, at: Date.now(), ...(id ? { id } : {}) },
    });
  });
}
export async function confirmSubmitAttempt(tabId, attempt) {
  return update(tabId, async () => {
    if (!sameSubmitAttempt(await readSubmitAttempt(tabId), attempt))
      return false;
    await applicationStorage.set({
      [key(tabId)]: { ...attempt, confirmed: true },
    });
    return true;
  });
}
export async function forgetSubmitAttempt(tabId) {
  await update(tabId, () => applicationStorage.remove(key(tabId)));
}
export const submitAttemptKey = key;
