import { stableStringify } from "./stable-value.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPageSession } from "./control-content.js";
import { JobsAutomatic } from "./automatic-fill.js";
import { detectApplicationReceipt } from "./application-receipts.js";
import {
  detectDuplicateApplication,
  detectReceiptEvidence,
  greenhouseHostedReceipt,
  icimsReceiptFrame,
  oracleReceivedRow,
  workdayReceipt,
} from "./receipt-evidence.js";
import {
  isOracleProfileReceipt,
  receiptJobUrl,
  receiptRequiresAttempt,
} from "./receipt-sites.js";
import { observeReceiptAttempts } from "./receipt-observation.js";

export var JobsAppliedStatus;
export function detectAppliedStatus(doc = document) {
  if (!doc?.location) return null;
  // Routes without a complete posting URL use the matching submit attempt.
  if (receiptRequiresAttempt(doc.location.href)) return null;
  const receipt = detectApplicationReceipt(doc);
  if (receipt) return receipt;
  const key = JobsJobMatch.key(doc.location.href);
  if (!key || JSON.parse(key)[1] !== "workday") return null;
  const found = JobsPlatformConfig.appliedStatus(doc, "workday");
  return found ? { url: doc.location.href, quote: found.quote } : null;
}

// A platform's post-submit receipt (Workday: "Application Submitted"). The
// page may no longer name its posting, so the worker attributes it.
export function detectSubmittedNotice(
  doc = document,
  jobUrl = "",
  attemptedAt = undefined,
) {
  if (!doc?.location) return null;
  if (isOracleProfileReceipt(doc.location.href))
    return oracleReceivedRow(doc, jobUrl, attemptedAt);
  if (receiptRequiresAttempt(doc.location.href)) {
    const receipt = detectApplicationReceipt(doc) || detectReceiptEvidence(doc);
    if (receipt) return { url: receipt.url, quote: receipt.quote };
  }
  const found = JobsPlatformConfig.submittedNotice(doc);
  return found
    ? { url: doc.location.href, quote: found.quote }
    : greenhouseHostedReceipt(doc) || workdayReceipt(doc, jobUrl, attemptedAt);
}

let initialized = false;
export function initializeAppliedStatus() {
  if (initialized || window !== window.top) return;
  initialized = true;
  observeReceiptAttempts();
  const icims = /\.icims\.(?:com|eu)$/.test(location.hostname);
  let show,
    message,
    messageUrl,
    pending = false,
    scheduled = false,
    stopped = false,
    retryPending = false;
  let seen = "",
    completed = "",
    lastRequest = "",
    notice = "",
    noticePending = false,
    noticeRetryPending = false;
  let receiptFrame;
  function present(value) {
    message = value;
    messageUrl = location.href;
    show?.(value);
  }
  async function scanNotice() {
    if (stopped || noticePending) return;
    const found = detectSubmittedNotice();
    const identity = found ? stableStringify(found) : "";
    if (!found || notice === identity) return;
    noticePending = true;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:submitted-notice-observed",
        ...found,
      });
      const data = reply?.data;
      if (reply?.error || !data?.ok) throw Error("not_acknowledged");
      // Dashboards may show older, unrelated applications with this status.
      if ("candidateRow" in found && data.state === "unattributed") return;
      if (stopped || stableStringify(detectSubmittedNotice()) !== identity)
        return;
      // A fast SPA receipt can precede the asynchronous attempt persistence.
      // Only an attributed receipt is final; focus/storage changes retry others.
      if (data.state !== "unattributed") notice = identity;
      JobsDiagnostics?.note("submitted_notice_observed", null, data.state);
      if (data.state === "unattributed")
        present(
          "网站显示已提交；本标签页没有可对应的提交记录，请在投递管理核对",
        );
      else {
        JobsPageSession?.confirmed();
        present("confirmed");
      }
    } catch {
      // Retried on the next page change, focus or reconnect.
    } finally {
      noticePending = false;
      if (noticeRetryPending) {
        noticeRetryPending = false;
        schedule(true);
      }
    }
  }
  async function scan() {
    void scanNotice();
    if (stopped || pending) return;
    const duplicate = detectDuplicateApplication(document);
    if (duplicate) {
      // This posting rejected a duplicate. Its earlier application may be
      // tracked under a different posting URL.
      if (message !== "already-applied" || messageUrl !== location.href) {
        JobsDiagnostics?.note(
          "already_applied_observed",
          null,
          duplicate.quote,
        );
        JobsAutomatic?.cancel?.(JobsPageSession?.root());
        JobsPageSession?.confirmed("already-applied");
        present("already-applied");
      }
      return;
    }
    const found = detectAppliedStatus();
    if (!found) return;
    const explicitReceipt =
      found.icimsConfirmation !== false && !!receiptJobUrl(found.url);
    const identity = stableStringify(found);
    if (completed === identity) return;
    if (seen !== identity) {
      seen = identity;
      JobsDiagnostics?.note("already_applied_observed", null, found.quote);
      JobsAutomatic?.cancel?.(JobsPageSession?.root());
    }
    pending = true;
    lastRequest = identity;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:applied-status-observed",
        ...found,
      });
      if (stopped || stableStringify(detectAppliedStatus()) !== identity)
        return;
      const data = reply?.data;
      if (reply?.error || !data?.ok) throw Error("not_acknowledged");
      if (data.state === "disabled") {
        present("applied-record-closed");
        completed = identity;
      } else if (data.state === "unmatched") {
        present("applied-unmatched");
      } else {
        JobsPageSession?.confirmed();
        present(
          explicitReceipt
            ? "confirmed"
            : data.state === "confirmed"
              ? "applied-synced"
              : "applied-recorded",
        );
        JobsDiagnostics?.note("already_applied_recorded", null, data.state);
        if (data.state === "confirmed") completed = identity;
      }
    } catch {
      if (stopped || stableStringify(detectAppliedStatus()) !== identity)
        return;
      present(
        found.icimsConfirmation === true
          ? "receipt-unsaved"
          : "applied-sync-failed",
      );
      JobsDiagnostics?.note(
        "already_applied_sync_failed",
        null,
        "not_acknowledged",
      );
    } finally {
      pending = false;
      if (retryPending) {
        retryPending = false;
        schedule(true);
      }
    }
  }
  function schedule(force = false) {
    if (stopped) return;
    if (icims) syncReceiptFrame();
    if (scheduled) return;
    // Attempt persistence can finish while an unattributed reply is in flight.
    // Remember that wakeup instead of waiting for another page/focus event.
    if (noticePending && force) noticeRetryPending = true;
    if (pending) {
      if (force) retryPending = true;
      return;
    }
    if (
      !force &&
      lastRequest &&
      stableStringify(detectAppliedStatus()) === lastRequest &&
      !detectSubmittedNotice()
    )
      return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void scan();
    });
  }
  JobsAppliedStatus = {
    attach(presenter) {
      show = presenter;
      if (message && messageUrl === location.href) show(message);
    },
  };
  const observer = new MutationObserver((records) => {
    if (
      records.every((record) => {
        const node = /** @type {Element} */ (
          record.target.nodeType === 1
            ? record.target
            : record.target.parentElement
        );
        return node?.closest?.("[data-jobs-ui],[data-jobs-owner]");
      })
    )
      return;
    schedule();
  });
  const receiptChanges = {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "hidden",
      "aria-hidden",
      "style",
      "class",
      "data-automation-id",
    ],
  };
  const frameObserver = new MutationObserver(() => schedule());
  function syncReceiptFrame() {
    const current = icimsReceiptFrame(document);
    if (current === receiptFrame) return;
    frameObserver.disconnect();
    receiptFrame = current;
    if (current) frameObserver.observe(current.documentElement, receiptChanges);
  }
  const frameLoaded = (event) => {
    if (
      event.target instanceof HTMLIFrameElement &&
      event.target.id === "icims_content_iframe"
    )
      schedule(true);
  };
  observer.observe(document.documentElement, receiptChanges);
  if (icims) {
    document.addEventListener("load", frameLoaded, true);
    syncReceiptFrame();
  }
  const retry = () => schedule(true);
  for (const event of ["focus", "online", "pageshow", "jobs:locationchange"])
    window.addEventListener(event, retry);
  const changed = (changes, area) => {
    if (
      (area === "local" && changes.jobsSyncV1) ||
      (["local", "session"].includes(area) &&
        Object.keys(changes).some((key) => key.startsWith("jobsTabSubmit:")))
    )
      retry();
  };
  chrome.storage.onChanged.addListener(changed);
  chrome.runtime.onMessage.addListener((request, sender, reply) => {
    if (
      !["jobs:applied-status-check", "jobs:submitted-notice-check"].includes(
        request?.type,
      ) ||
      sender.id !== chrome.runtime.id ||
      sender.tab
    )
      return;
    reply(
      request.type === "jobs:applied-status-check"
        ? detectAppliedStatus()
        : detectSubmittedNotice(document, request.jobUrl, request.attemptedAt),
    );
  });
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    stopped = true;
    observer.disconnect();
    frameObserver.disconnect();
    document.removeEventListener("load", frameLoaded, true);
    chrome.storage.onChanged.removeListener(changed);
    for (const event of ["focus", "online", "pageshow", "jobs:locationchange"])
      window.removeEventListener(event, retry);
  });
  void scan();
}
