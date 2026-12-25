import { initializeAutoClose } from "./auto-close.js";
import {
  initializeReceiptMonitor,
  JobsAppliedStatus,
} from "./receipt-monitor.js";
import { isWorkdayReceipt } from "./receipt-sites.js";
import {
  isPhase,
  receiptSettled,
  statusGroup,
  statusText,
} from "./status-catalog.js";
import { sendPageStatus } from "./panel-publication.js";

// A result page has no form session. It still owns a document, a status and
// the same close handshake as a form. Keep the last publication for refreshes
// when Chrome clears tab progress during navigation or a worker restart.
export function startReceiptPage(startForms) {
  const id = crypto.randomUUID();
  const url = location.href;
  let last,
    timer,
    left = false;
  let transport = Promise.resolve();
  const publish = () => {
    const message = last;
    if (left || !message || location.href !== url) return transport;
    transport = transport
      .catch(() => {})
      .then(async () => {
        if (left || last !== message || location.href !== url) return;
        await sendPageStatus(message, () => !left && last === message);
      });
    return transport;
  };
  function present(phase, { receiptSaved = false, jobUrl = undefined } = {}) {
    if (left || location.href !== url || (last?.receiptSaved && !receiptSaved))
      return;
    clearTimeout(timer);
    last = {
      type: "jobs:panel-status",
      id,
      documentUrl: url,
      text: statusText(phase) || phase,
      phase: isPhase(phase) ? phase : "message",
      ...(statusGroup(phase) === "submitted"
        ? {
            submissionUrl: url,
            receiptSaved,
            receiptSettled: receiptSettled(phase, receiptSaved),
            jobUrl,
          }
        : {}),
    };
    return publish();
  }
  initializeAutoClose();
  // A user can leave a receipt without replacing the document. Hand the
  // next route back to the normal page lifecycle, retaining one observer.
  function leave() {
    if (left || location.href === url) return;
    left = true;
    clearTimeout(timer);
    chrome.runtime.onMessage.removeListener(listener);
    window.removeEventListener("popstate", leave);
    window.navigation?.removeEventListener("navigatesuccess", leave);
    return startForms();
  }
  function refresh() {
    if (location.href !== url) return leave();
    JobsAppliedStatus?.refresh();
    return publish();
  }
  function listener(message, sender, reply) {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (location.href !== url) return leave();
    if (message.type === "jobs:document-check") {
      reply({ active: false, url });
    } else if (message.type === "jobs:status-refresh") {
      refresh().then(() => reply({ ok: true }));
      return true;
    }
  }
  window.addEventListener("popstate", leave);
  window.navigation?.addEventListener("navigatesuccess", leave);
  chrome.runtime.onMessage.addListener(listener);
  initializeReceiptMonitor();
  JobsAppliedStatus.attach(present);
  globalThis.__jobsReconnectPage = refresh;
  if (!isWorkdayReceipt(url)) return;
  // Preserve the original submission deadline while waiting for a late dialog.
  void chrome.runtime
    .sendMessage({ type: "jobs:application-status", url })
    .then(({ data }) => {
      if (location.href !== url || last || !data?.applied) return;
      if (data.confirmed) return present("confirmed", { receiptSaved: true });
      const remaining = data.attemptedAt + 30000 - Date.now();
      if (!(remaining > 0)) return present("submission-unconfirmed");
      void present("submitting");
      timer = setTimeout(() => present("submission-unconfirmed"), remaining);
    })
    .catch(() => {});
}
