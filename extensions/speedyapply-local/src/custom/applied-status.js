import { DECISION_WINDOW_MS, receiptNotice } from "./receipt-decision.js";
import { stableStringify } from "./stable-value.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPageSession } from "./control-content.js";
import {
  detectApplicationReceipt,
  priorApplicationJobUrl,
} from "./application-receipts.js";
import {
  ashbySubmissionReceipt,
  detectReceiptEvidence,
  greenhouseHostedReceipt,
  icimsReceiptFrame,
  oracleProfileReceipt,
  workdayReceipt,
  workdayCandidateHome,
} from "./receipt-evidence.js";
import {
  isOracleProfileReceipt,
  isWorkdayReceipt,
  publicSuccessRoute,
  receiptRequiresAttempt,
  workdayCompletionPath,
} from "./receipt-sites.js";
import { observeReceiptAttempts } from "./receipt-observation.js";

export let JobsAppliedStatus;
export function detectAppliedStatus(doc = document) {
  if (!doc?.location) return null;
  // Routes without a complete posting URL use the matching submit attempt.
  if (receiptRequiresAttempt(doc.location.href)) return null;
  const receipt = detectApplicationReceipt(doc);
  if (receipt) return receipt;
  const accepted = ashbySubmissionReceipt(doc);
  if (accepted) {
    const { node, ...receipt } = accepted;
    return { ...receipt, previouslyApplied: false };
  }
  if (!priorApplicationJobUrl(doc.location.href)) return null;
  const found = JobsPlatformConfig.appliedStatus(doc);
  return found
    ? { url: doc.location.href, quote: found.quote, previouslyApplied: true }
    : null;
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
    return oracleProfileReceipt(doc, jobUrl, attemptedAt);
  if (receiptRequiresAttempt(doc.location.href)) {
    const receipt = detectApplicationReceipt(doc) || detectReceiptEvidence(doc);
    if (receipt) return { url: receipt.url, quote: receipt.quote };
  }
  const found = JobsPlatformConfig.submittedNotice(doc);
  return found
    ? { url: doc.location.href, quote: found.quote }
    : greenhouseHostedReceipt(doc) || workdayReceipt(doc, jobUrl, attemptedAt);
}

function detectWorkdayCompletion() {
  return workdayCompletionPath.test(location.pathname) &&
    isWorkdayReceipt(location.href)
    ? { url: location.href, quote: "", workdayCompletion: true }
    : null;
}

export function initializeAppliedStatus() {
  if (JobsAppliedStatus || window !== window.top) return;
  observeReceiptAttempts();
  const icims = /\.icims\.(?:com|eu)$/.test(location.hostname);
  let show,
    message,
    messageUrl,
    messageJobUrl,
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
  let receiptSaved = false;
  function present(value, saved = false, jobUrl = undefined) {
    receiptSaved = saved;
    message = value;
    messageUrl = location.href;
    messageJobUrl = jobUrl;
    show?.(value, { receiptSaved, jobUrl });
  }
  let workdayRun,
    checkedLanding = "",
    checkedCompletion = "",
    followedLanding = "";
  let observedUrl = location.href,
    previousUrl = "";
  async function checkWorkdayLanding() {
    const url = location.href;
    const run = workdayRun;
    if (
      !run ||
      run.aborted ||
      checkedLanding === url ||
      followedLanding === url
    )
      return;
    const button = workdayCandidateHome(document);
    if (!button) return;
    checkedLanding = url;
    try {
      // A site root has no job key. Only this tab's recent same-site
      // submission can authorize following its Candidate Home button.
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:application-status",
        url,
      });
      const prior = reply?.data;
      if (
        stopped ||
        run.aborted ||
        location.href !== url ||
        !prior?.applied ||
        prior.confirmed ||
        followedLanding === url ||
        detectSubmittedNotice() ||
        workdayCandidateHome(document) !== button
      )
        return;
      followedLanding = url;
      show?.(prior.attemptedAt ? "submitting" : "submission-unconfirmed", {
        attemptedAt: prior.attemptedAt,
      });
      button.click();
    } catch {
      checkedLanding = "";
    }
  }
  async function scanNotice() {
    if (stopped || noticePending) return;
    const found = detectSubmittedNotice() || detectWorkdayCompletion();
    const identity = found ? stableStringify(found) : "";
    if (!found) return checkWorkdayLanding();
    if (notice === identity) return;
    const completion = "workdayCompletion" in found;
    if (completion) {
      if (checkedCompletion === found.url) return;
      checkedCompletion = found.url;
    }
    noticePending = true;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:submitted-notice-observed",
        ...found,
      });
      const data = reply?.data;
      if (reply?.error || !data?.ok) throw Error("not_acknowledged");
      // Dashboards may show older, unrelated applications with this status.
      const toast = "oracleToast" in found;
      if (
        ("candidateRow" in found ||
          toast ||
          completion ||
          publicSuccessRoute(found.url)) &&
        data.state === "unattributed"
      )
        return;
      // The worker has already rechecked the live toast before writing. It may
      // disappear during persistence without leaving this profile document.
      if (
        stopped ||
        (toast || completion
          ? location.href !== found.url
          : stableStringify(detectSubmittedNotice()) !== identity)
      )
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
        JobsPageSession?.confirmed("confirmed", data.jobUrl)?.();
        present("confirmed", true, data.jobUrl);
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
  let attemptKey,
    attempt,
    decisionTimer,
    deciding = false;
  const checked = new Set();
  function candidateNotice() {
    if (
      stopped ||
      receiptSaved ||
      publicSuccessRoute(location.href) ||
      detectAppliedStatus() ||
      detectSubmittedNotice() ||
      detectWorkdayCompletion()
    )
      return "";
    return receiptNotice(document);
  }
  async function considerDecision() {
    decisionTimer = undefined;
    if (
      !attempt ||
      deciding ||
      stopped ||
      Date.now() - attempt.at > DECISION_WINDOW_MS
    )
      return;
    const url = location.href,
      quote = candidateNotice();
    const identity = JSON.stringify([attempt.id, url, quote]);
    if (!quote || checked.has(identity) || checked.size >= 3) return;
    checked.add(identity);
    deciding = true;
    try {
      const { data } = await chrome.runtime.sendMessage({
        type: "jobs:submitted-notice-observed",
        decision: true,
        attemptId: attempt.id,
        url,
        quote,
      });
      if (
        data?.jobUrl &&
        url === location.href &&
        candidateNotice() === quote
      ) {
        JobsPageSession?.confirmed("confirmed", data.jobUrl)?.();
        present("confirmed", true, data.jobUrl);
      }
    } catch {
      // Keep the submission guard pending if the worker goes away.
    } finally {
      deciding = false;
      scheduleDecision();
    }
  }
  function scheduleDecision() {
    if (
      attempt &&
      !deciding &&
      !decisionTimer &&
      !stopped &&
      !receiptSaved &&
      Date.now() - attempt.at <= DECISION_WINDOW_MS
    )
      decisionTimer = setTimeout(considerDecision, 850);
  }
  async function armDecision() {
    if (
      isWorkdayReceipt(location.href) ||
      isOracleProfileReceipt(location.href) ||
      receiptSaved
    )
      return;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:receipt-window",
      });
      if (reply?.data?.attempt?.id && reply.data.attempt.id !== attempt?.id)
        checked.clear();
      attemptKey = reply?.data?.key;
      attempt = reply?.data?.attempt;
      scheduleDecision();
    } catch {
      /* no connected worker */
    }
  }
  async function scan() {
    scheduleDecision();
    void scanNotice();
    if (stopped) return;
    const found = detectAppliedStatus();
    if (!found) return;
    const explicitReceipt =
      !("previouslyApplied" in found && found.previouslyApplied);
    const identity = stableStringify(found);
    if (seen !== identity) {
      seen = identity;
      JobsDiagnostics?.note("already_applied_observed", null, found.quote);
      const phase = explicitReceipt ? "confirmed" : "already-applied";
      JobsPageSession?.confirmed(phase);
      present(phase);
    }
    if (completed === identity) return;
    if (pending) {
      retryPending ||= identity !== lastRequest;
      return;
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
        present(
          explicitReceipt
            ? "confirmed"
            : data.state === "confirmed"
              ? "applied-synced"
              : "applied-recorded",
          data.state === "pending" || data.state === "confirmed",
        );
        JobsDiagnostics?.note("already_applied_recorded", null, data.state);
        if (data.state === "confirmed" || data.durable) completed = identity;
      }
    } catch {
      if (stopped || stableStringify(detectAppliedStatus()) !== identity)
        return;
      present(explicitReceipt ? "receipt-unsaved" : "applied-sync-failed");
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
    if (observedUrl !== location.href) {
      previousUrl = observedUrl;
      observedUrl = location.href;
      notice = "";
      checkedCompletion = "";
    }
    if (force) {
      checkedLanding = "";
      checkedCompletion = "";
    }
    if (icims) syncReceiptFrame();
    if (scheduled) return;
    // Attempt persistence can finish while an unattributed reply is in flight.
    // Remember that wakeup instead of waiting for another page/focus event.
    if (
      noticePending &&
      (force ||
        isOracleProfileReceipt(location.href) ||
        isWorkdayReceipt(location.href))
    )
      noticeRetryPending = true;
    if (pending && force) retryPending = true;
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
    followWorkday(signal) {
      workdayRun = signal;
      schedule(true);
    },
    attach(presenter) {
      show = presenter;
      if (message && messageUrl === location.href)
        show(message, { receiptSaved, jobUrl: messageJobUrl });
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
  const visibilityChanged = () => {
    if (document.visibilityState === "visible") retry();
  };
  document.addEventListener("visibilitychange", visibilityChanged);
  // A receipt can become visible through CSS without another DOM mutation.
  const rendered = (event) => {
    if (
      !(event.target instanceof Element) ||
      event.target.closest("[data-jobs-ui],[data-jobs-owner]") ||
      (event.type === "transitionend" &&
        !["opacity", "visibility", "display", "content-visibility"].includes(
          event.propertyName,
        ))
    )
      return;
    schedule();
  };
  for (const event of ["animationend", "transitionend"])
    document.addEventListener(event, rendered, true);
  const changed = (changes, area) => {
    if (
      area === "local" &&
      (attemptKey
        ? changes[attemptKey]
        : Object.keys(changes).some((key) => key.startsWith("jobsTabSubmit:")))
    )
      void armDecision();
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
    if (request.decision) {
      reply({
        url: location.href,
        quote: candidateNotice(),
        referrerOrigin: document.referrer
          ? new URL(document.referrer).origin
          : "",
        navigationType: /** @type {PerformanceNavigationTiming|undefined} */ (
          performance.getEntriesByType?.("navigation")?.[0]
        )?.type,
      });
      return;
    }
    const completion = request.workdayCompletion && detectWorkdayCompletion();
    reply(
      request.type === "jobs:applied-status-check"
        ? detectAppliedStatus()
        : request.workdayCompletion
          ? completion && {
              ...completion,
              previousUrl,
              referrer: document.referrer,
              navigationType:
                /** @type {PerformanceNavigationTiming|undefined} */ (
                  performance.getEntriesByType?.("navigation")?.[0]
                )?.type,
            }
          : detectSubmittedNotice(
              document,
              request.jobUrl,
              request.attemptedAt,
            ),
    );
  });
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    stopped = true;
    if (decisionTimer) clearTimeout(decisionTimer);
    observer.disconnect();
    frameObserver.disconnect();
    document.removeEventListener("load", frameLoaded, true);
    document.removeEventListener("visibilitychange", visibilityChanged);
    for (const event of ["animationend", "transitionend"])
      document.removeEventListener(event, rendered, true);
    chrome.storage.onChanged.removeListener(changed);
    for (const event of ["focus", "online", "pageshow", "jobs:locationchange"])
      window.removeEventListener(event, retry);
  });
  void scan();
  void armDecision();
}
