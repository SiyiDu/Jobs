import { embeddedPosting } from "./embedded-posting.js";
import { readSubmitAttempt } from "./tab-submissions.js";
import { leverReturn } from "./receipt-decision.js";
import { settleApplication } from "./application-run.js";
import { ultiproAuthDigest, ultiproHostedOrigin } from "./ultipro-account.js";

// Only routing metadata and progress are retained. Answers stay in their source
// document and are read on demand, including after a service-worker restart.
export const panelKey = (tabId, kind) => `jobsPanel:${tabId}:${kind}`;
export async function panelStatusLocation(url) {
  if (!ultiproHostedOrigin(url)) return url;
  return "ukg-auth:" + (await ultiproAuthDigest(url));
}
/** @returns {Promise<{id:string,documentId:string,url:string,documentUrl?:string,phase?:string,closeReason?:string,applicationId?:string,jobUrl?:string,text?:string,canRestore?:boolean,canRetrySignIn?:boolean,signInMethods?:string[],dismissible?:boolean,verification?:{id:string,length:number,numeric?:boolean},blockers?:Array<{fieldId:string,question:string,reason:string}>}|null>} */
export async function readPanelRecord(tabId, kind) {
  const key = panelKey(tabId, kind);
  return (
    /** @type {any} */ ((await chrome.storage.session.get(key))[key]) || null
  );
}
export async function notifyPanel(tabId) {
  try {
    await chrome.runtime.sendMessage({ type: "jobs:panel-changed", tabId });
  } catch {}
}
export async function storePanelRecord(tabId, kind, value) {
  const key = panelKey(tabId, kind);
  if (value) await chrome.storage.session.set({ [key]: value });
  else await chrome.storage.session.remove(key);
  await notifyPanel(tabId);
}
// A listing iframe can report idle after its parent has established that the
// requested posting is gone. Serialize publications so that race stays terminal.
const statusWrites = new Map();
// Only the document whose redirect was verified and durably recorded
// can finish the original application and release its company queue.
export async function receiptRunUrl(tabId, url, documentId) {
  if (url && documentId && leverReturn(url)) {
    const attempt = await readSubmitAttempt(tabId);
    if (attempt?.confirmed && attempt.receiptDocument === documentId)
      return attempt.jobUrl;
  }
  return url;
}

export async function storePanelStatus(tabId, value, sender = null) {
  const write = (statusWrites.get(tabId) || Promise.resolve()).then(
    async () => {
      const current = /** @type {any} */ (
        await readPanelRecord(tabId, "status")
      );
      if (
        current?.phase === "job-unavailable" &&
        current.url === value.url &&
        current.documentId !== value.documentId &&
        value.phase !== "job-unavailable"
      )
        return current;
      // Serialize the receipt transition with its publication. A completed
      // status may be replayed, but cannot finish a replacement application.
      if (
        current?.applicationId &&
        current.documentId === value.documentId &&
        current.url === value.url &&
        current.id === value.id
      )
        value.applicationId = current.applicationId;
      if (value.closeReason === "submitted") {
        // Runs belong to the top tab. Keep the frame URL for the live
        // document check and use the verified wrapper only for settlement.
        const wrapper =
          sender?.frameId > 0 &&
          sender.tab.url === value.url &&
          (await embeddedPosting(sender, true))?.profileUrl;
        const run = await settleApplication(
          tabId,
          wrapper
            ? value.url
            : await receiptRunUrl(tabId, value.documentUrl, value.documentId),
          value.applicationId,
        );
        if (run) {
          value.run = "finished";
          value.applicationId = run.id;
        }
        if (!run?.fromJobs) value.closeReason = "";
      }
      await storePanelRecord(tabId, "status", value);
      return value;
    },
  );
  const settled = write.catch(() => {});
  statusWrites.set(tabId, settled);
  try {
    return await write;
  } finally {
    if (statusWrites.get(tabId) === settled) statusWrites.delete(tabId);
  }
}
// The answer console is the side panel for every open application at once;
// it uses the same versioned review and status commands.
export const consoleUrl = () => chrome.runtime.getURL("console.html");
export function isConsole(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    sender.url === consoleUrl()
  );
}
export function isPanel(sender) {
  return (
    (sender.id === chrome.runtime.id &&
      !sender.tab &&
      sender.url === chrome.runtime.getURL("popup.html")) ||
    isConsole(sender)
  );
}
