import {
  isPanel,
  panelKey,
  panelStatusLocation,
  readPanelRecord,
  storePanelStatus,
  notifyPanel,
} from "./panel-state.js";
import { readOperator } from "./operator-background.js";
import { readCompletionIssues } from "./completion-issues.js";
import { isWorkdayReceipt } from "./receipt-sites.js";
import { readSubmitAttempt, submissionJobForPage } from "./tab-submissions.js";
import {
  autoCloseReason,
  readSections,
  receiptSettled,
  statusText,
} from "./status-catalog.js";
import { validEmailVerificationCode } from "./email-verification.js";
import { withAvailabilityReceipt } from "./panel-availability.js";
import { validAvailabilityPosting } from "./availability-context.js";
import {
  readBrowserErrorObservation,
  readPanelPageObservation,
} from "./panel-page-observation.js";

void chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});
// Chrome can deliver completion while the preceding loading clear is still
// awaiting storage. Keep that clear ahead of the new document's publication.
const tabUpdates = new Map();
async function clear(tabId, kinds = ["review", "status"]) {
  await chrome.storage.session.remove(
    kinds.map((kind) => panelKey(tabId, kind)),
  );
  await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  await notifyPanel(tabId);
}
async function refreshStatus(tabId, previous) {
  const message = { type: "jobs:status-refresh" };
  try {
    const result = await chrome.tabs.sendMessage(
      tabId,
      message,
      previous?.documentId
        ? { documentId: previous.documentId }
        : { frameId: 0 },
    );
    if (result?.ok || !previous?.documentId) return;
  } catch {}
  // A full navigation can remove the previous status owner's document. The
  // new top document may already be ready to report its own status.
  if (previous?.documentId)
    await chrome.tabs
      .sendMessage(tabId, message, { frameId: 0 })
      .catch(() => {});
}
// Chrome also reports a tab as loading while a subframe loads; the top
// document and its review survive. The page publishes an unchanged card only
// once, so ask the review's own document to publish it again. A new document
// has no such review, and the page refuses once its URL has changed.
const clearedReviews = new Map();
async function refreshReview(tabId) {
  const route = clearedReviews.get(tabId);
  clearedReviews.delete(tabId);
  if (!route) return;
  await chrome.tabs
    .sendMessage(
      tabId,
      { type: "jobs:review-republish", id: route.id },
      { documentId: route.documentId },
    )
    .catch(() => {});
}
chrome.tabs.onRemoved.addListener((tabId) => {
  clearedReviews.delete(tabId);
  void clear(tabId, ["review", "status", "mailResend", "deferred"]);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  // A same-document URL change (an SPA step) keeps the document's status; its
  // page re-announces it for the new URL. Readers ignore a status whose URL
  // differs from the tab, and a new document always starts empty.
  if (!change.url && !["loading", "complete"].includes(change.status)) return;
  const update = (tabUpdates.get(tabId) || Promise.resolve())
    .then(async () => {
      const previous = await readPanelRecord(tabId, "status");
      if (change.status === "loading") {
        const review = await readPanelRecord(tabId, "review");
        await clear(tabId);
        if (review) clearedReviews.set(tabId, review);
      } else if (change.url) await clear(tabId, ["review"]);
      if (change.url || change.status === "complete") {
        // Ask the surviving document to publish after the clear has completed;
        // ordering no longer depends on 250/1500ms page timers.
        await refreshStatus(tabId, previous);
        if (change.status === "complete") await refreshReview(tabId);
      }
    })
    .catch(() => {});
  tabUpdates.set(tabId, update);
  void update.finally(() => {
    if (tabUpdates.get(tabId) === update) tabUpdates.delete(tabId);
  });
});
// Commands the page's own operator (the side panel, or an AI page tool) may
// give: prepare this page's answers, and start, pause or continue applying.
const pageActions = ["draft", "refill", "start", "pause", "resume"];
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === "jobs:panel-open") {
    if (sender.id !== chrome.runtime.id || !sender.tab?.windowId) return;
    // Preserve Chrome's user gesture: do not await anything before open().
    chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(
      () => reply({ ok: true }),
      () => reply({ error: "请点击工具栏 jobs 图标打开侧边栏" }),
    );
    return true;
  }
  if (
    ![
      "jobs:panel-status",
      "jobs:panel-read",
      "jobs:panel-status-action",
      "jobs:page-status-action",
    ].includes(message?.type)
  )
    return;
  const run = async () => {
    if (message.type === "jobs:panel-status") {
      if (
        sender.id !== chrome.runtime.id ||
        !sender.tab?.id ||
        !sender.documentId ||
        typeof message.id !== "string" ||
        typeof message.text !== "string" ||
        message.text.length > 4000
      )
        throw Error("Application document required");
      const tab = await chrome.tabs.get(sender.tab.id);
      if (message.documentUrl) {
        if (sender.frameId === 0 && tab.url !== message.documentUrl)
          throw Error("Application location changed");
        // sender.url remains the document's original URL after pushState.
        // Verify the live location in that exact document, rather than reject
        // every progress report after a same-document application transition.
        if (message.documentUrl !== sender.url) {
          const document = await chrome.tabs.sendMessage(
            tab.id,
            { type: "jobs:document-check" },
            { documentId: sender.documentId },
          );
          if (document?.url !== message.documentUrl)
            throw Error("Application location changed");
        }
      }
      const reportedPhase =
        typeof message.phase === "string" && message.phase.length <= 80
          ? message.phase
          : "";
      const documentUrl = message.documentUrl || sender.url;
      // The first observation stops filling. Publish a terminal phase only
      // when its local write has returned (success or failure).
      const provisional =
        autoCloseReason(reportedPhase) === "submitted" &&
        !receiptSettled(reportedPhase, message.receiptSaved) &&
        message.receiptSettled !== true;
      const phase = provisional
        ? reportedPhase === "previously-confirmed"
          ? "submission-unconfirmed"
          : "receipt-recording"
        : reportedPhase;
      const reason = autoCloseReason(phase, message.availabilityState);
      const text = provisional ? statusText(phase) : message.text;
      const posting = message.availabilityPosting;
      const publication = {
        id: message.id,
        documentId: sender.documentId,
        url: await panelStatusLocation(tab.url),
        documentUrl: await panelStatusLocation(documentUrl),
        text,
        blockers: readCompletionIssues(message.blockers),
        ...(message.sections
          ? { sections: readSections(message.sections) }
          : {}),
        phase,
        ...(["email-verification", "account-verification"].includes(phase) &&
        message.run === "started" &&
        Number.isSafeInteger(message.mailSince)
          ? {
              mailSince: message.mailSince,
              mailResentAt: message.mailResentAt,
              mailStage: message.mailStage,
            }
          : {}),
        ...(phase === "job-unavailable" && sender.frameId === 0
          ? {
              availabilityState: message.availabilityState,
              ...(validAvailabilityPosting(
                documentUrl,
                posting?.postingUrl,
                posting?.code,
              )
                ? {
                    availabilityPosting: {
                      postingUrl: posting.postingUrl,
                      code: posting.code,
                    },
                  }
                : {}),
            }
          : {}),
        ...(phase === "email-verification" &&
        typeof message.verification?.id === "string" &&
        message.verification.id.length <= 64 &&
        Number.isInteger(message.verification.length) &&
        message.verification.length >= 2 &&
        message.verification.length <= 20
          ? {
              verification: {
                id: message.verification.id,
                length: message.verification.length,
                ...(message.verification.numeric === true
                  ? { numeric: true }
                  : {}),
              },
            }
          : {}),
        closeReason:
          reason === "submitted" && message.submissionUrl !== documentUrl
            ? ""
            : reason,
        ...(phase === "confirmed" && typeof message.jobUrl === "string"
          ? { jobUrl: message.jobUrl }
          : {}),
        canFill: message.canFill === true,
        canRetrySignIn: message.canRetrySignIn === true,
        ...(message.run === "started" &&
        Array.isArray(message.signInMethods) &&
        !message.verification
          ? {
              signInMethods: ["email", "google", "apple", "linkedin"].filter(
                (method) => message.signInMethods.includes(method),
              ),
            }
          : {}),
        run: [
          "ready",
          "started",
          "queued",
          "paused",
          "handed-off",
          "finished",
        ].includes(message.run)
          ? message.run
          : "",
        canRestore: message.canRestore === true,
        dismissible: message.dismissible === true,
      };
      const status = await storePanelStatus(sender.tab.id, publication, {
        ...sender,
        tab,
        url: documentUrl,
      });
      // Applications wait in background tabs while the person answers in the
      // console. Memory Saver must not discard (and reload) a live form; a
      // page the site has confirmed may be discarded again.
      const keep = reason !== "submitted";
      if (tab.autoDiscardable !== !keep)
        await chrome.tabs
          .update(sender.tab.id, { autoDiscardable: !keep })
          .catch(() => {});
      // Top-page AI surface observes the same status as the side panel.
      await chrome.tabs
        .sendMessage(
          sender.tab.id,
          {
            type: "jobs:page-status",
            data: {
              id: message.id,
              text,
              canFill: message.canFill === true,
              documentId: sender.documentId,
              close: {
                url: status?.url || tab.url,
                reason: status?.closeReason || "",
                documentId: status?.documentId || sender.documentId,
              },
            },
          },
          { frameId: 0 },
        )
        .catch((error) => {
          if (status?.closeReason === "submitted") throw error;
        });
      return { ok: true };
    }
    const pageAction = message.type === "jobs:page-status-action";
    if (pageAction) {
      if (
        sender.id !== chrome.runtime.id ||
        !sender.tab?.id ||
        sender.frameId !== 0 ||
        !sender.documentId ||
        !["agent", "page-tool"].includes(
          (await readOperator(sender.tab.id)).mode,
        )
      )
        throw Error("AI page operator required");
      message = { ...message, tabId: sender.tab.id };
    }
    if ((!pageAction && !isPanel(sender)) || !Number.isInteger(message.tabId))
      throw Error("Side panel required");
    const tab = await chrome.tabs.get(message.tabId);
    const statusLocation = await panelStatusLocation(tab.url);
    let status = await readPanelRecord(tab.id, "status");
    if (
      message.type === "jobs:panel-status-action" &&
      message.action === "fill-verification"
    ) {
      if (
        sender.tab ||
        !status?.verification ||
        status.url !== statusLocation ||
        status.id !== message.id ||
        status.verification.id !== message.verificationId ||
        !validEmailVerificationCode(
          message.code,
          status.verification.length,
          status.verification.numeric,
        )
      )
        throw Error("请核对当前页面和验证码格式。");
      return chrome.tabs.sendMessage(
        tab.id,
        {
          type: "jobs:status-command",
          id: status.id,
          action: "fill-verification",
          documentUrl:
            status.documentUrl === statusLocation
              ? tab.url
              : status.documentUrl,
          verificationId: status.verification.id,
          code: message.code,
        },
        { documentId: status.documentId },
      );
    }
    const browserError =
      message.type === "jobs:panel-read"
        ? await readBrowserErrorObservation(tab)
        : null;
    if (
      message.type === "jobs:panel-read" &&
      !browserError &&
      tab.status !== "loading" &&
      (!status || status.url !== statusLocation)
    ) {
      await refreshStatus(tab.id, status);
      status = await readPanelRecord(tab.id, "status");
    }
    if (message.type === "jobs:panel-status-action" || pageAction) {
      if (
        !status ||
        status.url !== statusLocation ||
        status.id !== message.id ||
        ![
          ...pageActions,
          ...(sender.tab
            ? []
            : (status.signInMethods || []).map(
                (method) => "sign-in:" + method,
              )),
          "restore",
          "dismiss",
          "locate",
          "retry-sign-in",
        ].includes(message.action) ||
        (message.action === "retry-sign-in" && !status.canRetrySignIn) ||
        (message.action === "locate" &&
          !status.blockers?.some(
            (issue) => issue.fieldId === message.fieldId,
          )) ||
        (pageAction &&
          (!pageActions.includes(message.action) ||
            status.documentId !== message.documentId))
      )
        throw Error("页面已变化，请检查当前岗位。");
      return chrome.tabs.sendMessage(
        tab.id,
        {
          type: "jobs:status-command",
          id: status.id,
          action: message.action,
          ...(message.action === "locate" ? { fieldId: message.fieldId } : {}),
        },
        { documentId: status.documentId },
      );
    }
    const route = browserError ? null : await readPanelRecord(tab.id, "review");
    let review = null;
    if (route?.url === tab.url) {
      try {
        const result = await chrome.tabs.sendMessage(
          tab.id,
          { type: "jobs:review-read", id: route.id },
          { documentId: route.documentId },
        );
        if (result?.data?.id === route.id)
          review = { ...route, data: result.data };
      } catch {}
    }
    const saved = await chrome.storage.session.get([
      "job_" + tab.id,
      "job_company_" + tab.id,
    ]);
    const job = submissionJobForPage(
      saved["job_" + tab.id],
      isWorkdayReceipt(tab.url) ? await readSubmitAttempt(tab.id) : null,
      tab.url,
      saved["job_company_" + tab.id],
    );
    const current =
      !browserError && status?.url === statusLocation ? status : null;
    const observation =
      browserError ||
      (!review &&
      (!current || ["idle", "ready-to-start"].includes(current.phase))
        ? await readPanelPageObservation(tab)
        : null);
    return {
      status: current ? await withAvailabilityReceipt(tab, current) : null,
      observation,
      loading: tab.status === "loading",
      review,
      operator: await readOperator(tab.id),
      job: {
        title: String(job?.title || "").slice(0, 300),
        company: String(job?.company || "").slice(0, 200),
      },
    };
  };
  run().then(reply, (error) =>
    reply({ error: error.message || "无法读取投递状态" }),
  );
  return true;
});
