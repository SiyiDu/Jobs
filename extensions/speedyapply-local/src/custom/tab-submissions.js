import { applicationStorage } from "./application-storage.js";
import { JobsJobMatch } from "./job-match.js";
import {
  isWorkdayReceipt,
  receiptRequiresAttempt,
  receiptMatchesAttempt,
  RECEIPT_WINDOW_MS,
  workdayCompletionPath,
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

export function workdaySubmitDocument(sender, jobUrl) {
  if (
    sender?.frameId !== 0 ||
    !sender.documentId ||
    (sender.documentLifecycle && sender.documentLifecycle !== "active")
  )
    return undefined;
  for (const value of [sender.tab?.url, sender.url]) {
    if (!JobsJobMatch.same(value, jobUrl)) continue;
    const { origin, pathname } = new URL(value);
    const scope = pathname.match(/^(.*)\/job\/[^?]+\/apply(?:\/|$)/i)?.[1];
    if (
      scope != null &&
      workdayReceiptMatchesAttempt(
        origin + scope + "/jobTasks/completed/application",
        jobUrl,
      )
    )
      return { id: sender.documentId, url: origin + pathname };
  }
}

export function workdayCompletionMatchesAttempt(attempt, live, documentId) {
  if (!attempt?.workdayDocument || !live?.url) return false;
  const completion = new URL(live.url);
  if (
    !workdayCompletionPath.test(completion.pathname) ||
    !workdayReceiptMatchesAttempt(live.url, attempt.jobUrl)
  )
    return false;
  const from =
    documentId === attempt.workdayDocument.id
      ? live.previousUrl
      : live.navigationType === "navigate"
        ? live.referrer
        : "";
  if (!from) return false;
  const { origin, pathname } = new URL(from);
  return origin + pathname === attempt.workdayDocument.url;
}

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
export function submissionJobForPage(job, attempt, url, matched = undefined) {
  const receipt = isWorkdayReceipt(url);
  if (
    receipt &&
    !(
      submitAttemptMatchesPage(attempt, url) &&
      JobsJobMatch.same(job?.appUrl, attempt?.jobUrl)
    )
  )
    return undefined;
  if (
    matched?.company &&
    matched.key === JobsJobMatch.key(job?.appUrl) &&
    (receipt || matched.key === JobsJobMatch.key(url))
  )
    return { ...job, company: matched.company };
  return job;
}

/** @returns {Promise<{jobUrl:string,at:number,id?:string,confirmed?:boolean,receiptDocument?:string,workdayDocument?:{id:string,url:string}}|null>} */
export async function readSubmitAttempt(tabId) {
  const value = (await applicationStorage.get(key(tabId)))[key(tabId)];
  return /** @type {any} */ (value) || null;
}
export async function rememberSubmitAttempt(
  tabId,
  jobUrl,
  id,
  workdayDocument = undefined,
) {
  if (!Number.isInteger(tabId) || typeof jobUrl !== "string") return;
  return update(tabId, async () => {
    const previous = await readSubmitAttempt(tabId);
    // The form observer records a posting link while the guard can record
    // its /apply URL. A late observation must not erase a verified outcome.
    const sameWorkdayForm =
      workdayDocument &&
      previous?.workdayDocument?.url === workdayDocument.url &&
      JobsJobMatch.same(previous.jobUrl, jobUrl);
    if (
      (previous?.jobUrl === jobUrl || sameWorkdayForm) &&
      (previous.confirmed || (id && previous.id === id))
    )
      return;
    await applicationStorage.set({
      [key(tabId)]: {
        jobUrl,
        at: Date.now(),
        ...(id ? { id } : {}),
        ...(workdayDocument ? { workdayDocument } : {}),
      },
    });
  });
}
export async function confirmSubmitAttempt(
  tabId,
  attempt,
  receiptDocument = undefined,
) {
  return update(tabId, async () => {
    if (!sameSubmitAttempt(await readSubmitAttempt(tabId), attempt))
      return false;
    await applicationStorage.set({
      [key(tabId)]: {
        ...attempt,
        confirmed: true,
        ...(receiptDocument ? { receiptDocument } : {}),
      },
    });
    return true;
  });
}
export async function forgetSubmitAttempt(tabId) {
  await update(tabId, () => applicationStorage.remove(key(tabId)));
}
export const submitAttemptKey = key;
