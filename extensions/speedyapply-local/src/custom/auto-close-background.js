import { applicationRun } from "./application-run.js";
import { effectiveAutofillSettings } from "./autofill-settings.js";
import { JobsSync } from "./sync.js";
import { JobsPrivateSession } from "./private-session.js";
import { receiptRunUrl, readPanelRecord } from "./panel-state.js";
import { savedUnavailable } from "./status-catalog.js";

const enabled = async () => {
  const settings = effectiveAutofillSettings(
    await chrome.storage.local.get(["settings", "autofillEnabled"]),
  );
  return (
    settings.enabled &&
    settings.autofillSettings.autoCloseFinishedPages !== false
  );
};

export async function autoCloseApplication(
  tabId,
  url,
  documentId = undefined,
  postingUrl = undefined,
) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== url || tab.pendingUrl || !(await enabled())) return null;
  const application = await applicationRun(
    tabId,
    postingUrl || (await receiptRunUrl(tabId, url, documentId)),
    "read",
  );
  return application.fromJobs ? application : null;
}

async function current(message, sender, postingUrl) {
  const tab = sender.tab;
  const application = await autoCloseApplication(
    tab.id,
    message.url,
    message.sourceDocumentId,
    postingUrl,
  );
  if (!application) return null;
  const status = await readPanelRecord(tab.id, "status");
  if (
    status?.url !== message.url ||
    status.closeReason !== message.reason ||
    status.documentId !== message.sourceDocumentId ||
    (message.reason === "submitted" &&
      (application.state !== "finished" ||
        !status.applicationId ||
        status.applicationId !== application.id))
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
    { type: "jobs:auto-close-check" },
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

// Only concurrent requests share a result. A later request rechecks the
// persisted run and both documents, including after a worker restart.
const closing = new Map();

// Submitted outcomes are published for closing only after local persistence
// or a previously confirmed record. Availability can also be published while
// its observation is still in flight, so require the local event there.
export async function handleAutoClose(message, sender) {
  if (
    message.type !== "jobs:auto-close" ||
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
  const key = JSON.stringify([
    id,
    sender.documentId,
    message.sourceDocumentId,
    message.url,
    message.reason,
    JobsPrivateSession.epoch,
  ]);
  if (closing.has(key)) return closing.get(key);
  const task = closeCurrent(message, sender);
  closing.set(key, task);
  try {
    return await task;
  } finally {
    closing.delete(key);
  }
}

async function closeCurrent(message, sender) {
  const id = sender.tab.id;
  const epoch = JobsPrivateSession.epoch;
  let postingUrl;
  if (message.reason === "unavailable") {
    const receipt = await JobsSync.availabilityStatus(message.url, sender);
    if (
      !savedUnavailable(receipt.state) ||
      (receipt.state === "pending" && !receipt.event_id)
    )
      return { state: "pending" };
    postingUrl = receipt.postingUrl;
  }
  const outcome = await current(message, sender, postingUrl);
  if (!outcome) return { state: "ineligible" };
  const latest = await current(message, sender, postingUrl);
  if (
    !latest ||
    latest.application !== outcome.application ||
    latest.status.id !== outcome.status.id ||
    latest.status.phase !== outcome.status.phase ||
    latest.status.jobUrl !== outcome.status.jobUrl ||
    latest.status.documentUrl !== outcome.status.documentUrl
  )
    return { state: "ineligible" };
  const tab = await chrome.tabs.get(id);
  JobsPrivateSession.assertCurrent(epoch);
  if (tab.url !== message.url || tab.pendingUrl) return { state: "ineligible" };
  await chrome.tabs.remove(id);
  return { state: "closed" };
}

export function initializeAutoCloseBackground() {
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== "jobs:auto-close") return;
    void (async () => {
      try {
        reply({ data: await handleAutoClose(message, sender) });
      } catch {
        reply({ error: "页面已保留，未自动关闭" });
      }
    })();
    return true;
  });
}
