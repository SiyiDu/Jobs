import { applicationRun } from "./application-run.js";
import { effectiveAutofillSettings } from "./autofill-settings.js";
import { JobsSync } from "./sync.js";
import { JobsPrivateSession } from "./private-session.js";
import {
  readSubmitAttempt,
  submitAttemptMatchesPage,
} from "./tab-submissions.js";
import { receiptJobUrl, receiptPosting } from "./receipt-sites.js";
import { receiptContext } from "./receipt-context.js";
import { readPanelRecord } from "./panel-state.js";
import { savedUnavailable } from "./status-catalog.js";

const key = (id) => "jobsAutoClose:" + id;
/** @typedef {{url:string, sourceDocumentId:string, reason:string, application:string, documentId:string, token:string, after:number, kept:boolean}} CloseClaim */
/** @returns {Promise<CloseClaim|undefined>} */
const read = async (id) =>
  /** @type {CloseClaim|undefined} */ (
    (await chrome.storage.session.get(key(id)))[key(id)]
  );
const enabled = async () => {
  const settings = effectiveAutofillSettings(
    await chrome.storage.local.get(["settings", "autofillEnabled"]),
  );
  return (
    settings.enabled &&
    settings.autofillSettings.autoCloseFinishedPages !== false
  );
};

async function current(message, sender, token) {
  const tab = await chrome.tabs.get(sender.tab.id);
  if (tab.url !== message.url || tab.pendingUrl || !(await enabled()))
    return null;
  const application = await applicationRun(tab.id, message.url, "read");
  if (!application.fromJobs) return null;
  const status = await readPanelRecord(tab.id, "status");
  if (
    status?.url !== message.url ||
    status.closeReason !== message.reason ||
    status.documentId !== message.sourceDocumentId
  )
    return null;
  if (status.documentId !== sender.documentId) {
    if (!status.documentUrl) return null;
    const source = await chrome.tabs.sendMessage(
      tab.id,
      { type: "jobs:document-check" },
      { documentId: status.documentId },
    );
    if (source?.url !== status.documentUrl) return null;
  }
  const live = await chrome.tabs.sendMessage(
    tab.id,
    { type: "jobs:auto-close-check", token },
    { documentId: sender.documentId },
  );
  if (
    live?.url !== message.url ||
    live.reason !== message.reason ||
    live.sourceDocumentId !== message.sourceDocumentId
  )
    return null;
  return { application: application.id || "", status };
}

async function saved(status, sender) {
  if (status.closeReason === "unavailable") {
    const receipt = await JobsSync.availabilityStatus(status.url, sender);
    return savedUnavailable(receipt.state);
  }
  // A site can reject a duplicate for this posting even when Jobs cannot
  // match the earlier application to a saved record.
  if (
    ["already-applied", "applied-unmatched", "applied-record-closed"].includes(
      status.phase,
    )
  )
    return true;
  const sourceUrl = status.documentUrl || status.url;
  const attempt = await readSubmitAttempt(sender.tab.id);
  const context = receiptPosting(sourceUrl)
    ? await receiptContext(sender.tab.id, sourceUrl)
    : null;
  const url =
    status.jobUrl ||
    (submitAttemptMatchesPage(attempt, sourceUrl)
      ? attempt.jobUrl
      : context?.jobUrl || receiptJobUrl(sourceUrl) || sourceUrl);
  const result = await JobsSync.resolveJob(url, undefined, { fresh: true });
  return result?.application?.confirmed === true;
}

const sameOutcome = (a, b) =>
  a &&
  b &&
  a.application === b.application &&
  a.status.phase === b.status.phase &&
  a.status.jobUrl === b.status.jobUrl &&
  a.status.documentUrl === b.status.documentUrl;

// The page owns its five-second visible timer. The worker keeps only a
// session-persistent claim, and rechecks it before removing that exact tab.
export async function handleAutoClose(message, sender) {
  if (
    sender.id !== chrome.runtime.id ||
    !sender.tab?.id ||
    sender.frameId !== 0 ||
    !sender.documentId ||
    !message.sourceDocumentId ||
    !/^https?:\/\//.test(message.url || "") ||
    !["submitted", "unavailable"].includes(message.reason)
  )
    throw Error("Current application document required");
  const id = sender.tab.id;
  const old = await read(id);
  if (message.type === "jobs:auto-close-keep") {
    if (old?.token === message.token && old.documentId === sender.documentId)
      await chrome.storage.session.set({ [key(id)]: { ...old, kept: true } });
    return { state: "kept" };
  }
  const epoch = JobsPrivateSession.epoch;
  const outcome = await current(message, sender);
  if (!outcome) return { state: "ineligible" };
  const app = outcome.application;
  if (old?.url === message.url && old.application === app && old.kept)
    return { state: "kept" };
  if (message.type === "jobs:auto-close-prepare") {
    if (!(await saved(outcome.status, sender))) return { state: "pending" };
    if (!sameOutcome(outcome, await current(message, sender)))
      return { state: "pending" };
    JobsPrivateSession.assertCurrent(epoch);
    const row = {
      url: message.url,
      sourceDocumentId: message.sourceDocumentId,
      reason: message.reason,
      application: app,
      documentId: sender.documentId,
      token: crypto.randomUUID(),
      after: Date.now() + 5000,
      kept: false,
    };
    // A keep request can arrive while the server read is in flight.
    const latest = await read(id);
    if (latest?.url === row.url && latest.application === app && latest.kept)
      return { state: "kept" };
    await chrome.storage.session.set({ [key(id)]: row });
    return { state: "ready", token: row.token };
  }
  if (
    message.type !== "jobs:auto-close-finish" ||
    !old ||
    old.kept ||
    old.token !== message.token ||
    old.documentId !== sender.documentId ||
    old.url !== message.url ||
    old.reason !== message.reason ||
    old.sourceDocumentId !== message.sourceDocumentId ||
    old.application !== app ||
    Date.now() < old.after ||
    !(await saved(outcome.status, sender))
  )
    return { state: "ineligible" };
  // Keep remains available even during a slow final record check.
  if (!sameOutcome(outcome, await current(message, sender, old.token)))
    return { state: "ineligible" };
  const tab = await chrome.tabs.get(id);
  const latest = await read(id);
  JobsPrivateSession.assertCurrent(epoch);
  if (
    latest?.token !== old.token ||
    latest.kept ||
    tab.url !== old.url ||
    tab.pendingUrl
  )
    return { state: "ineligible" };
  await chrome.tabs.remove(id);
  await chrome.storage.session.remove(key(id));
  return { state: "closed" };
}

export function initializeAutoCloseBackground() {
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      ![
        "jobs:auto-close-prepare",
        "jobs:auto-close-keep",
        "jobs:auto-close-finish",
      ].includes(message?.type)
    )
      return;
    void (async () => {
      try {
        reply({ data: await handleAutoClose(message, sender) });
      } catch {
        reply({ error: "页面已保留，未自动关闭" });
      }
    })();
    return true;
  });
  chrome.tabs.onRemoved.addListener((id) => {
    void chrome.storage.session.remove(key(id)).catch(() => {});
  });
}
