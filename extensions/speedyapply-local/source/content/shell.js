import { readLocalAccount } from "../../src/custom/account-book.js";
import { watchAccountSuccess } from "../../src/custom/account-success.js";
import { statusMessages } from "./status-messages.js";
import {
  bamboohrCareersList,
  careerPuckPosting,
  careersPath,
  eightfoldPostingHint,
  redirectMissingQuote,
} from "../../src/custom/availability-context.js";
import { puckNavigation } from "../../src/custom/posting-evidence.js";
import {
  avatureMethodChooser,
  avaturePage,
} from "../../src/custom/avature-site.js";
import { JobsSubmissionGuard } from "../../src/custom/submission-guard.js";
import { JobsPlatformConfig } from "../../src/custom/platform-config.js";
import { JobsOperator } from "../../src/custom/operator-state.js";
import { JobsPageSession } from "../../src/custom/control-content.js";
import { revealField } from "../../src/custom/field-location.js";
import {
  readEmailVerification,
  watchEmailVerification,
} from "../../src/custom/email-verification.js";
import { JobsAvailability } from "../../src/custom/job-availability.js";
import { eightfoldVisibleAuth } from "../../src/custom/eightfold-site.js";
import { leverReturn } from "../../src/custom/receipt-decision.js";
import { JobsAppliedStatus } from "../../src/custom/applied-status.js";
import {
  greenhouseHostedReceipt,
  receiptText,
} from "../../src/custom/receipt-evidence.js";
import { isGreenhouseHostedRedirect } from "../../src/custom/greenhouse-hosted-form.js";
import { jobsCaptureMarker } from "./shared/response-capture.js";
import { jobsAdapterRoutes, jobsRunAdapter } from "./routing.js";
import {
  jobsEmptyPosting,
  jobsEntryStage,
} from "./shared/application-steps.js";
import { isSignInPage } from "../../src/custom/sign-in-credit.js";
import { pageProfileReader } from "./shared/profiles.js";
import { jobsJobTitle, jobsReportJobTitle } from "./shared/runtime-messages.js";
import { switchedPosting } from "../../src/custom/application-scope.js";
import { JobsJobMatch } from "../../src/custom/job-match.js";
import {
  ultiproAuthReferrer,
  ultiproHostedOrigin,
} from "../../src/custom/ultipro-account.js";
import {
  isPhase,
  canRecheckSection,
  knownReason,
  statusGroup,
  statusText,
  receiptSettled,
} from "../../src/custom/status-catalog.js";
import {
  detectApplicationReceipt,
  receiptJobUrl,
} from "../../src/custom/application-receipts.js";
import {
  receiptSite,
  isCandidateReceiptPage,
  isWorkdayReceipt,
  leverReceiptJobUrl,
} from "../../src/custom/receipt-sites.js";

const postingHeading =
  '[data-automation-id="jobPostingHeader"],[data-automation-id="jobTitleHeading"],#job-description-mount-point .job-description-title,#job-application-mount-point .ja__title-job-title,h1[data-ui="job-title"]';
const descriptionSelector =
  '[data-automation-id="jobPostingDescription"],.jobs-description,.job-description,.iCIMS_JobContent,[itemprop="description"]';
const metadataSelector = `title,h1,${postingHeading},${descriptionSelector},script[type="application/ld+json"]`;
let savedDetails = "",
  previousDetails,
  metadataSync = Promise.resolve();

// After a submission the page's outcome stays visible. An adapter closing its
// status surface (null) or a later idle report must not read as "not started".
const submissionConfirmationWaitMs = 30_000;
const terminalPhases = new Set([
  "submitting",
  "submission-unconfirmed",
  "confirmed",
  "already-applied",
]);
export function lifecycle() {
  const controller = new AbortController();
  const opened = location.href;
  let checked = opened,
    moved = false;
  const context = {
    signal: controller.signal,
    get isInvalid() {
      // A site can replace its form synchronously before the observer runs.
      if (controller.signal.aborted || moved) return true;
      if (checked !== location.href) {
        checked = location.href;
        moved = switchedPosting(opened, checked);
      }
      return moved;
    },
    abort: (reason) => controller.abort(reason),
    addEventListener: (target, type, callback, options = {}) =>
      target.addEventListener(type, callback, {
        ...options,
        signal: controller.signal,
      }),
    onInvalidated: (callback) =>
      controller.signal.addEventListener("abort", callback, { once: true }),
    /** @type {string|undefined} the application's run state at its gate */
    run: undefined,
    announcedRun: undefined,
    retryProfile: undefined,
  };
  window.addEventListener("pagehide", () => controller.abort("pagehide"), {
    once: true,
    signal: controller.signal,
  });
  return context;
}
export function statusPresenter(context, { canFill = true } = {}) {
  const id = crypto.randomUUID();
  const panel = {
    signal: context.signal,
    available: undefined,
    active: true,
    last: null,
    run: "",
    onRun: null,
    onSignInRetry: null,
    signInChoice: null,
    writingVerification: false,
    transport: Promise.resolve(),
  };
  let ownCredentials = false,
    terminal = "",
    receiptJob = undefined,
    submissionUrl = "",
    delivery,
    historicalConfirmed = false,
    outcomeUrl = location.href;
  let submissionWait;
  const workday = /[.]myworkday(?:jobs|site)[.]com$/.test(location.hostname);
  const stopSubmissionWait = () => {
    if (!submissionWait) return;
    window.clearTimeout(submissionWait.timer);
    submissionWait = undefined;
  };
  const watchSubmissionWait = (phase, remaining) => {
    const url = location.href;
    if (phase === "submitting" && submissionWait?.url === url) return;
    stopSubmissionWait();
    if (phase === "submitting")
      submissionWait = {
        url,
        timer: window.setTimeout(() => {
          submissionWait = undefined;
          if (panel.active && location.href === url)
            void present("submission-unconfirmed");
        }, remaining),
      };
  };
  const verification = () =>
    panel.available ||
    (workday && isWorkdayReceipt(location.href)) ||
    statusGroup(terminal) === "submitted"
      ? null
      : readEmailVerification(document);
  const accountOnly = () =>
    (workday && isWorkdayReceipt(location.href)) ||
    avatureMethodChooser(document) ||
    eightfoldVisibleAuth(document) ||
    [
      "choose-sign-in",
      "choose-apple",
      "choose-google",
      "choose-linkedin",
      "account-verification",
      "sign-in-denied",
    ].includes(current);
  const perform = async (action) => {
    if (
      !panel.active ||
      !canFill ||
      !!panel.available ||
      verification() ||
      accountOnly() ||
      !["draft", "refill"].includes(action)
    )
      throw Error("当前操作不可用");
    return JobsPageSession[action]();
  };
  // Only a started application has a filling session to prepare answers in.
  const fillable = () =>
    canFill &&
    !!JobsPageSession &&
    !panel.available &&
    !terminal &&
    !historicalConfirmed &&
    !accountOnly() &&
    panel.run === "started";
  const canRetrySignIn = () =>
    !panel.available &&
    panel.run === "started" &&
    ownCredentials &&
    current === "own-credentials" &&
    isSignInPage();
  const { publish, listener, dispose } = statusMessages(panel, {
    id,
    verification,
    fillable,
    perform,
    canRetrySignIn,
    relocated: () => relocated(),
    present: (phase) => present(phase),
  });
  chrome.runtime.onMessage.addListener(listener);
  // The worker drops a tab's status when its URL changes, including SPA steps
  // such as Workday's move to Candidate Home after Submit. Re-announce it.
  const relocated = () => {
    if (panel.active && isWorkdayReceipt(location.href))
      restoreSubmissionStatus(context, present);
    if (panel.active && panel.available) void JobsAvailability?.refresh?.();
    if (panel.active && panel.last)
      return present(
        panel.last.extra.phase === "message"
          ? current
          : panel.last.extra.phase || current,
        { reannounce: true },
      );
  };
  window.addEventListener("jobs:locationchange", relocated);
  const memoryChanged = async (changes, area) => {
    if (
      !panel.active ||
      area !== "local" ||
      !isSignInPage() ||
      !Object.keys(changes).some(
        (key) =>
          key.startsWith("jobsSignInMemory:") || key === "autofillAccount",
      )
    )
      return;
    const phase = current;
    if (
      ![
        "own-credentials",
        "sign-in-yours",
        "ready-account",
        "ready-sign-in",
      ].includes(phase)
    )
      return;
    try {
      const memory = await send({
        type: "jobs:sign-in-memory",
        action: "read",
        documentUrl: location.href,
      });
      if (panel.active && current === phase)
        present(
          memory.ownCredentials
            ? "own-credentials"
            : phase === "own-credentials"
              ? "sign-in-yours"
              : phase,
          {
            reannounce: true,
            ownCredentials: memory.ownCredentials === true,
          },
        );
    } catch {}
  };
  chrome.storage?.onChanged?.addListener(memoryChanged);
  context.onInvalidated(() => {
    panel.active = false;
    dispose();
    stopSubmissionWait();
    chrome.runtime.onMessage.removeListener(listener);
    window.removeEventListener("jobs:locationchange", relocated);
    chrome.storage?.onChanged?.removeListener(memoryChanged);
  });
  let current = "";
  let revealFrame;
  // Why a reported phase stopped: a code from the status catalog's list for
  // that phase, or the reporter's own sentence. The last cause given for a
  // phase stands, also when that phase is announced again without one, until
  // the plugin starts working again.
  const causes = new Map();
  const present = (
    value,
    {
      reannounce = false,
      ownCredentials: own = undefined,
      signInChoice = undefined,
      jobUrl = undefined,
      reportedUrl = location.href,
      attemptedAt = undefined,
      receiptSaved = value === "previously-confirmed",
      reason = undefined,
      detail = undefined,
      sections = undefined,
    } = {},
  ) => {
    if (reason !== undefined || detail !== undefined)
      causes.set(value, {
        reason: reason || "",
        detail: String(detail || "").slice(0, 120),
      });
    else if (!reannounce && statusGroup(value) === "working") causes.clear();
    if (panel.available && panel.available.url !== location.href) {
      panel.available = null;
      current = "";
      if (reannounce) value = "preparing";
    }
    if (panel.available) {
      stopSubmissionWait();
      current = "job-unavailable";
      return publish(panel.available.message, {
        phase: current,
        canFill: false,
        canRetrySignIn: false,
        run: "",
        canRestore: false,
        dismissible: true,
        availabilityState: panel.available.state,
        availabilityPosting: panel.available.postingUrl
          ? {
              postingUrl: panel.available.postingUrl,
              code: panel.available.code,
            }
          : undefined,
      });
    }
    if (!reannounce || own !== undefined) ownCredentials = own === true;
    const identity = JobsJobMatch?.key(location.href);
    if (
      identity &&
      JSON.parse(identity)[1] !== "exact" &&
      !JobsJobMatch.same(outcomeUrl, location.href)
    ) {
      terminal = "";
      receiptJob = undefined;
      submissionUrl = "";
      delivery = undefined;
      historicalConfirmed = false;
      outcomeUrl = location.href;
      if (reannounce) value = "preparing";
    }
    // A Workday redirect keeps the original submission deadline.
    const remaining =
      attemptedAt == null
        ? submissionConfirmationWaitMs
        : attemptedAt + submissionConfirmationWaitMs - Date.now();
    if (value === "submitting" && remaining <= 0)
      value = "submission-unconfirmed";
    const deliveryPhase = value;
    if (value === "receipt-unsaved") value = "confirmed";
    else if (
      [
        "applied-sync-failed",
        "applied-synced",
        "applied-recorded",
        "applied-unmatched",
        "applied-record-closed",
      ].includes(value)
    )
      value = "already-applied";
    // Stop filling on observation, then let the local write finish before
    // closing. Its outcome describes sync, not the site's submission.
    if (!reannounce && statusGroup(value) === "submitted") {
      submissionUrl = reportedUrl;
      if (
        receiptSettled(deliveryPhase, receiptSaved) &&
        (delivery?.url !== reportedUrl || !delivery.saved)
      )
        delivery = {
          url: reportedUrl,
          phase: deliveryPhase,
          saved: receiptSaved,
        };
    }
    // A saved receipt belongs to the posting's history, not this document's
    // current form. Keep its notice without replacing live progress/errors.
    if (value === "previously-confirmed") {
      historicalConfirmed = true;
      value = current;
    }
    // An attempt is not a receipt. Actual activity or validation on a returned
    // form replaces its pending display; the durable duplicate guard stays put.
    if (
      ["submitting", "submission-unconfirmed"].includes(terminal) &&
      value &&
      !["idle", "preparing", "submitting"].includes(value)
    )
      terminal = "";
    if (
      terminalPhases.has(value) &&
      (!terminal || terminal === "submitting" || value === "confirmed")
    ) {
      terminal = value;
      if (value === "confirmed" && jobUrl) receiptJob = jobUrl;
    }
    if (terminal) value = terminal;
    const loginEnded = current === "signing-in" && value === "idle";
    const entering = current !== value;
    if (entering || !reannounce) panel.signInChoice = signInChoice;
    current = value || "";
    if (loginEnded && isWorkdayReceipt(location.href))
      restoreSubmissionStatus(context, present);
    watchSubmissionWait(current, remaining);
    const historyOnly =
      historicalConfirmed &&
      [
        "",
        "idle",
        "preparing",
        "ready-to-start",
        "page-complete",
        "autofill-complete",
        "ready-submit",
        "ready-next",
      ].includes(current);
    if (historyOnly) value = "previously-confirmed";
    const known = isPhase(value);
    const listsFields = [
      "ai-review",
      "human-verification",
      "review-unconfirmed",
      "complete-required",
      "registration-incomplete",
      "review-registration-terms",
      "form-error",
      "application-dialog",
      "complete-manually",
      "unsupported-fields",
      "plugin-error",
      "site-error",
      "submission-error",
    ].includes(value);
    const blockers = listsFields ? JobsPageSession?.blockers?.() || [] : [];
    if (entering) {
      if (revealFrame != null) window.cancelAnimationFrame(revealFrame);
      // A background tab may not paint until it is selected. Resolve the
      // live control then, and never repeat on a panel refresh or keystroke.
      if (
        blockers.length ||
        [
          "ai-review",
          "human-verification",
          "human-verification-submit",
          "email-verification",
        ].includes(value)
      ) {
        const url = location.href;
        revealFrame = window.requestAnimationFrame?.(() => {
          revealFrame = undefined;
          if (!panel.active || current !== value || location.href !== url)
            return;
          revealField(
            value === "email-verification"
              ? { node: verification()?.group }
              : JobsPageSession?.attentionTarget?.(value),
          );
        });
      }
    }
    const cause = causes.get(value);
    // A count of the listed questions, unless the reporter named another
    // cause (the AI service did not answer).
    const unwritten =
      value === "review-unconfirmed" || cause?.reason === "review_incomplete";
    const result =
      submissionUrl && submissionUrl === delivery?.url ? delivery : undefined;
    let text = !known
      ? value || statusText("idle")
      : blockers.length && unwritten
        ? `有 ${blockers.length} 题没写进网页，手动填`
        : blockers.length &&
            value === "complete-required" &&
            !knownReason(value, cause?.reason)
          ? `还有 ${blockers.length} 题要你补`
          : statusText(
              statusGroup(value) === "submitted" &&
                ["applied-sync-failed", "receipt-unsaved"].includes(
                  result?.phase,
                )
                ? result.phase
                : value,
              cause?.reason,
              cause?.detail,
            );
    if (
      historicalConfirmed &&
      !historyOnly &&
      !["confirmed", "already-applied"].includes(value)
    )
      text = `之前已投递成功；当前页面：${text}`;
    return publish(text, {
      // The phase key lets every surface group pages; text stays display-only.
      ...(panel.signInChoice
        ? { signInMethods: panel.signInChoice.methods }
        : {}),
      phase: known ? value : value ? "message" : "idle",
      sections:
        sections || (reannounce ? panel.last?.extra.sections : undefined),
      blockers,
      ...(statusGroup(value) === "submitted"
        ? {
            submissionUrl:
              value === "confirmed"
                ? (JobsPageSession?.savedReceiptUrl?.(receiptJob) ??
                  submissionUrl)
                : submissionUrl,
            receiptSaved: result?.saved === true,
            receiptSettled: !!result,
          }
        : {}),
      ...(value === "confirmed" && receiptJob ? { jobUrl: receiptJob } : {}),
      ...(["human-verification", "human-verification-submit"].includes(value)
        ? { canFill: false }
        : {}),
    });
  };
  present.phase = () => current;
  present.canRecheck = () =>
    fillable() &&
    !verification() &&
    canRecheckSection(current, panel.last?.extra.sections);
  // ready: recognized and waiting for 开始; started; paused: waiting for 继续.
  present.run = (state, handler) => {
    panel.run = state;
    panel.onRun = handler;
  };
  present.signInRetry = (handler) => {
    panel.onSignInRetry = handler;
  };
  present.mailOpened = (handler) => {
    panel.onMailOpened = handler;
  };
  present.availability = (data) => {
    if (data.url && data.url !== location.href) return;
    JobsSubmissionGuard?.stopUnavailable?.();
    panel.available = { ...data, url: data.url || location.href };
    return present("job-unavailable");
  };
  context.onInvalidated(watchEmailVerification(document, relocated));
  return present;
}
export function extractJob(doc = document) {
  let json;
  for (const script of doc.querySelectorAll(
    'script[type="application/ld+json"]',
  ))
    try {
      const data = JSON.parse(script.textContent);
      const rows = Array.isArray(data) ? data : data["@graph"] || [data];
      json = rows.find((row) => row["@type"] === "JobPosting");
      if (json) break;
    } catch {}
  const source =
    json?.description ||
    doc.querySelector(descriptionSelector)?.innerHTML ||
    "";
  // Parse description text without attaching content to the active document.
  const detached = doc.createElement("template");
  detached.innerHTML = source;
  const description = detached.content.textContent.replace(/\s+/g, " ").trim();
  // JSON-LD strings are often HTML-escaped by the page ("Data &amp; AI").
  // A textarea parse decodes character references without creating markup.
  const text = (value) => {
    if (typeof value !== "string") return value;
    const field = doc.createElement("textarea");
    field.innerHTML = value;
    return field.value;
  };
  // Like the original posting reader, a generic heading needs posting content.
  // Login, registration and question headings alone are not job metadata.
  const observedTitle =
    [
      text(json?.title),
      doc.querySelector(postingHeading)?.textContent,
      description ? doc.querySelector("h1")?.textContent : "",
    ]
      .map(jobsJobTitle)
      .find(Boolean) || "";
  // schema.org names the employer; display only.
  const company = text(json?.hiringOrganization?.name);
  return {
    title: observedTitle,
    observedTitle,
    company: typeof company === "string" ? company.trim().slice(0, 200) : "",
    identityUrl: typeof json?.url === "string" ? json.url : "",
    description: description.slice(0, 18000),
    appUrl: location.href,
  };
}
// Keep the existing local context and title-reporting paths fed by the same
// observation. Only a server acknowledgement deduplicates a title report.
async function syncJobDetails(context, requireHeading = false) {
  const task = metadataSync.then(async () => {
    if (
      context.isInvalid ||
      ultiproHostedOrigin(location.href) ||
      leverReturn(location.href)
    )
      return;
    const details = extractJob();
    if (requireHeading && !details.observedTitle) return;
    if (
      previousDetails &&
      !JobsJobMatch.same(previousDetails.appUrl, details.appUrl) &&
      previousDetails.appUrl !== details.appUrl &&
      previousDetails.title === details.title &&
      !JobsJobMatch.same(details.identityUrl, details.appUrl)
    )
      return;
    // SPA URLs can change before their old posting DOM has been replaced.
    previousDetails = details;
    const signature = JSON.stringify(details);
    if (signature !== savedDetails) {
      await send({ type: "storeJobDetails", ...details });
      if (context.isInvalid || details.appUrl !== location.href) return;
      savedDetails = signature;
    }
    if (!context.isInvalid && details.appUrl === location.href)
      void jobsReportJobTitle(details.observedTitle, details.appUrl);
  });
  metadataSync = task.catch(() => {});
  return task;
}
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (result?.error) throw Error(result.error);
  return result?.data ?? result;
}
// The first page can be a posting, account step or form. Only the launch
// source and auto-start setting decide whether a new application starts.
async function applicationState(config, entering, context) {
  const message = { type: "jobs:application-run", documentUrl: location.href };
  const read = await send({
    ...message,
    action: "read",
    form: !entering,
    entryOrigin:
      document.referrer && URL.canParse(document.referrer)
        ? new URL(document.referrer).origin
        : "",
  });
  if (!read) throw Error("申请队列暂时不可用");
  if (context.isInvalid || read.state) return read;
  if (!read?.fromJobs || config?.autofillSettings?.autoStart === false)
    return { state: "ready" };
  const started = await send({ ...message, action: "start" });
  if (!started?.state) throw Error("申请队列暂时不可用");
  return started;
}
const runActions = {
  start: ["ready"],
  resume: ["paused"],
  pause: ["started", "queued"],
};
export async function startPage(
  existingContext,
  recovery = false,
  restart = undefined,
) {
  // Embedded sharing and other declared auxiliary documents are not an
  // application surface, even when their URL carries the posting identity.
  if (jobsAdapterRoutes.some((row) => row.auxiliary?.test(location.href)))
    return true;
  const formRoute = (row) =>
    !!(
      row?.pattern?.test(location.href) ||
      (row?.selector && document.querySelector(row.selector))
    );
  // A posting whose Apply leads to the form is the application's entry step.
  const route = jobsAdapterRoutes.find(formRoute);
  const entryStage = jobsEntryStage(route?.entry);
  const entering = !!entryStage;
  const linkedIn =
    /(^|\.)linkedin\.com$/.test(location.hostname) &&
    location.pathname.startsWith("/jobs/");
  const context = existingContext || lifecycle();
  if (bamboohrCareersList(location)) {
    const url = location.href;
    const navigation = /** @type {PerformanceNavigationTiming | undefined} */ (
      performance.getEntriesByType("navigation")[0]
    );
    if (
      window === window.top &&
      navigation?.redirectCount > 0 &&
      navigation.responseStatus === 200
    ) {
      const result = await send({ type: "jobs:bamboohr-list-redirect" }).catch(
        () => null,
      );
      if (result?.postingUrl && !context.isInvalid && location.href === url)
        void JobsAvailability?.observeRedirect(
          statusPresenter(context, { canFill: false }).availability,
          {
            url,
            postingUrl: result.postingUrl,
            code: "redirect_job_missing",
            quote: redirectMissingQuote,
          },
        );
    }
    return true;
  }
  // A receipt-capable URL can also be the posting itself. Observe both
  // outcomes there without starting a filling session or loading a Profile.
  const candidateReceipt = isCandidateReceiptPage(location.href);
  const hostedRedirect = isGreenhouseHostedRedirect(location.href);
  // Some sites reuse an active entry or form URL for their inline receipt.
  // On those routes the receipt needs visible evidence before it owns startup.
  // Avature mounts the wizard after the URL. Leave the existing watcher
  // active until the page shows either the form or a real confirmation.
  if (
    !route &&
    ["jobapplication", "application", "register"].includes(
      avaturePage(location.href)?.step,
    ) &&
    !detectApplicationReceipt(document)
  )
    return false;
  const structuredForm =
    route?.selector && JobsPlatformConfig.root(document, route.id);
  const receiptOnly =
    leverReceiptJobUrl(location.href, "already-received") ||
    (receiptJobUrl(location.href) &&
      !structuredForm &&
      (!route?.inlineReceipt || detectApplicationReceipt(document)));
  if (
    receiptOnly ||
    candidateReceipt ||
    hostedRedirect ||
    (!route &&
      !linkedIn &&
      (receiptSite(location.href) || greenhouseHostedReceipt(document)))
  ) {
    const present = statusPresenter(context, { canFill: false });
    JobsAppliedStatus?.attach(present);
    if (candidateReceipt || hostedRedirect)
      restoreSubmissionStatus(context, present);
    else if (receiptSite(location.href))
      JobsAvailability?.attach(present.availability);
    return true;
  }
  if (!route && eightfoldPostingHint.test(location.href)) {
    // Closed branded postings have an action banner instead of Apply.
    // Keep watching for a late form without starting a fill from the banner.
    JobsAvailability?.attach(
      statusPresenter(context, { canFill: false }).availability,
      () =>
        eightfoldPostingHint.test(location.href) &&
        !!document.querySelector('[role="alert"][class*="actionInfoBar-"]'),
    );
    return false;
  }
  if (!route && !linkedIn) {
    if (leverReturn(location.href)) {
      JobsAppliedStatus?.attach(statusPresenter(context, { canFill: false }));
      // This page has no posting of its own. Keep the original tab metadata.
      return true;
    }
    // The redirect lands on a listing with no posting key or form adapter.
    const navigation = puckNavigation(document);
    if (navigation && careerPuckPosting(new URL(location.href), navigation)) {
      JobsAvailability?.attach(
        statusPresenter(context, { canFill: false }).availability,
      );
      return true;
    }
    // Recognized posting identities can report public metadata before an
    // application adapter exists. Generic URL fallbacks are not posting proof.
    const key = JobsJobMatch.key(location.href);
    if (key && JSON.parse(key)[1] !== "exact") {
      JobsAvailability?.attach(
        statusPresenter(context, { canFill: false }).availability,
      );
      await syncJobDetails(context, true).catch(() => {});
    } else if (
      key &&
      location.protocol === "https:" &&
      careersPath(location.pathname)
    ) {
      const url = location.href;
      JobsAvailability?.watchEntry?.(
        () =>
          !context.isInvalid &&
          location.href === url &&
          !jobsAdapterRoutes.some(formRoute),
        () => statusPresenter(context, { canFill: false }).availability,
      );
    }
    // Keep watching for a late adapter marker; metadata does not start a form.
    return false;
  }
  const hosted = ultiproHostedOrigin(location.href);
  const present = statusPresenter(context, {
    canFill: !hosted && formRoute(route) && !entering,
  });
  if (route?.entry && restart) {
    const changed = () => {
      if (!context.isInvalid && jobsEntryStage(route.entry) !== entryStage)
        void restart();
    };
    const observer = new MutationObserver(changed);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden"],
    });
    context.addEventListener(window, "jobs:locationchange", changed);
    context.onInvalidated(() => observer.disconnect());
  }
  if (!hosted) {
    JobsAvailability?.attach(
      present.availability,
      () => formRoute(route),
      () => formRoute(route) && jobsEmptyPosting(route.entry),
    );
    JobsAppliedStatus?.attach(present);
  }
  JobsPageSession?.attachStatus?.(present);
  let adapterStarted = false;
  try {
    // A title lookup must not hold up account entry or autofill if the server
    // is slow. It has its own acknowledgement and can retry on page activity.
    if (!hosted) void syncJobDetails(context).catch(() => {});
    // Settings and the Profile can take seconds; say so instead of leaving
    // the side panel with "no progress" until the first fill status.
    void present("preparing");
    // A slow status lookup must not delay sign-in or local filling. When it
    // finds a confirmed receipt, the worker ends the application and this
    // document restarts at the run gate; the submission path still checks too.
    if (!hosted) restoreSubmissionStatus(context, present);
    const config = await send({
      type: "getAutofillConfig",
      ...(hosted
        ? { hostedReferrer: await ultiproAuthReferrer(document.referrer) }
        : {}),
    });
    if (context.isInvalid) return true;
    // A receipt has no form to recover. Its read-only observer must also run
    // after extension reload, independently of whether autofill is enabled.
    if (route?.receipt?.(location.href)) {
      await route.observeReceipt(
        context,
        present,
        config?.autofillSettings?.saveApplications,
      );
      return true;
    }
    if (!config) throw Error("暂时读不到插件设置");
    if (!config.enabled) {
      void present("autofill-off");
      return true;
    }
    if (hosted && (!config.hostedContinuation || !config.hasProfile)) {
      void present("sign-in-yours");
      return true;
    }
    if (!route) {
      installLinkedInTracking(context);
      void present("idle");
      return true;
    }
    const entryUrl = location.href;
    const {
      state: run,
      entryAt,
      doverCompany,
    } = await applicationState(config, entering, context);
    if (context.isInvalid) return true;
    context.run = run;
    if (context.announcedRun && context.announcedRun !== run) {
      void restart?.();
      return true;
    }
    // Every frame of the tab follows the change (watchPage restarts it):
    // pausing ends this lifecycle with its runs, waits and watchers; starting
    // or continuing begins a new one that reads the page as it now stands.
    present.run(run, async (action) => {
      // A held section never paused the application queue. Re-read this
      // document with the existing recovery rules, without another start.
      if (
        action === "resume" &&
        run === "started" &&
        restart &&
        present.canRecheck()
      )
        return restart(true);
      if (!runActions[action]?.includes(run) || !restart)
        throw Error("当前操作不可用");
      if (!context.isInvalid)
        await send({
          type: "jobs:application-run",
          action,
          documentUrl: location.href,
        });
    });
    present.signInRetry(async () => {
      const result = await send({
        type: "jobs:sign-in-memory",
        action: "reset",
        actorEpoch: JobsOperator.read().epoch,
        at: performance.timeOrigin + performance.now(),
        documentUrl: location.href,
      });
      if (!result.ok) throw Error("登录记录已变化，请查看当前状态");
      if (!context.isInvalid) await restart?.();
    });
    if (run !== "started") {
      void present(
        {
          paused: "paused",
          queued: "company-queued",
          "handed-off": "application-handoff",
          finished: "previously-confirmed",
        }[run] || "ready-to-start",
        // A finished run alone does not establish persistence. Only the
        // status lookup or this document's observer can attest to it.
        { receiptSaved: false },
      );
      return true;
    }
    if (route.id === "workday" && config.autofillSettings?.autoClickNextPage)
      JobsAppliedStatus?.followWorkday?.(context.signal);
    const localAccount = config.accountSettings?.canReadLocal
      ? await readLocalAccount(
          chrome.storage.local,
          config.accountSettings.siteKey,
        )
      : undefined;
    if (context.isInvalid) return true;
    if (config.accountSettings?.watchLogin) watchAccountSuccess(context.signal);
    const options = {
      ctx: context,
      setMessage: present,
      onMailOpened: present.mailOpened,
      autofillSettings: config.autofillSettings,
      accountSettings: {
        ...config.accountSettings,
        // Never relay the password through a runtime message. The worker
        // authorizes this origin; the page reads the existing local setting.
        accountPassword: localAccount?.accountPassword || "",
        accountVersion: localAccount?.accountVersion || 0,
      },
      getProfile: pageProfileReader(context, present),
      jobsRecovery: recovery,
      entering,
      entryStage,
      doverCompany,
      formPage: formRoute(route) && !entering,
      ...(entryAt ? { entryAt, entryUrl } : {}),
      restart,
    };
    // Once entered, the adapter may have written or navigated before throwing.
    // Only failures before this boundary may retry startup automatically.
    adapterStarted = true;
    await jobsRunAdapter(route, options);
    // An adapter waiting for its form reports nothing; leave "preparing".
    if (present.phase() === "preparing") void present("idle");
  } catch (error) {
    if (context.isInvalid) return true;
    await present(error.message);
    if (!adapterStarted) return null;
    // Keep the explicit pause/start controls alive. Replaying a partially
    // executed adapter on the next worker wakeup could submit twice.
    return "blocked";
  }
  return true;
}
function restoreSubmissionStatus(context, present) {
  const statusUrl = location.href;
  void send({ type: "jobs:application-status", url: statusUrl })
    .then((prior) => {
      if (!context.isInvalid && statusUrl === location.href && prior?.applied) {
        if (prior.confirmed)
          present(
            isCandidateReceiptPage(statusUrl) ||
              isGreenhouseHostedRedirect(statusUrl)
              ? "confirmed"
              : "previously-confirmed",
            { receiptSaved: true },
          );
        else if (
          ["", "preparing", "idle", "awaiting-transition"].includes(
            present.phase(),
          )
        )
          present(prior.attemptedAt ? "submitting" : "submission-unconfirmed", {
            attemptedAt: prior.attemptedAt,
          });
      }
    })
    .catch(() => {});
}
// This observer exists only in known ATS pages or explicitly registered job
// domains. It watches late framework mounts and native SPA navigation.
export function watchPage() {
  let context = lifecycle();
  let state = "watching",
    url = location.href,
    automaticRetries = 0,
    retryTimer,
    recovery = globalThis.__jobsRecoveryStart === true;
  const launch = async () => {
    const attempt = context;
    state = "starting";
    try {
      const result = await startPage(attempt, recovery, restart);
      // An earlier attempt can finish after a pause/restart replaced it.
      if (context !== attempt || attempt.isInvalid) return;
      state =
        result === true
          ? "ready"
          : result === null
            ? "waiting"
            : result || "watching";
      if (state === "waiting" && automaticRetries++ === 0) {
        // One backoff for a transient startup read, then only recovery activity.
        // DOM mutations (including the error UI) cannot create a retry loop.
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          void inspect(true);
        }, 1000);
      }
    } finally {
      if (context === attempt && !attempt.isInvalid) {
        if (state === "starting") state = "blocked";
        if (state === "ready") void syncJobDetails(context).catch(() => {});
      }
    }
  };
  const inspect = async (allowRetry = false) => {
    if (context.signal.aborted) return;
    if (location.href !== url || context.isInvalid) {
      // Stop A's waiting callbacks before dispatching B's location event.
      // The replacement page must read its own application state.
      const switched = context.isInvalid;
      if (switched) context.abort("posting changed");
      url = location.href;
      allowRetry = true;
      const event = new Event("jobs:locationchange");
      Object.assign(event, { newUrl: new URL(url) });
      window.dispatchEvent(event);
      if (switched) return reconnect(false);
    }
    if (allowRetry) context.retryProfile?.();
    if (state === "ready") {
      void syncJobDetails(context).catch(() => {});
      return;
    }
    if (state === "starting" || state === "blocked") return;
    if (state === "waiting") {
      if (!allowRetry) return;
      // Dispose the failed attempt's status listeners and observers first.
      context.abort("startup retry");
      context = lifecycle();
      attach();
    }
    return launch();
  };
  // A live hook may still be waiting for its first successful settings read.
  const reconnect = async (recover = true) => {
    if (context.isInvalid) {
      context.abort("application-run");
      context = lifecycle();
      url = location.href;
      automaticRetries = 0;
      recovery = recover;
      attach();
      await launch();
    } else if (state === "waiting") {
      await inspect(true);
    } else context.retryProfile?.();
    return state;
  };
  // A start, pause or continue replaces the page's lifecycle in place.
  const restart = (recheck = false) => {
    const resume =
      recheck || context.run === "paused" || context.run === "handed-off";
    context.abort("application-run");
    return reconnect(resume);
  };
  // The tab's application started, paused or continued, here or in another
  // of its frames: a frame that reached the run gate restarts to follow it.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (
      message?.type === "jobs:application-run-changed" &&
      sender.id === chrome.runtime.id &&
      !sender.tab
    ) {
      context.announcedRun = message.state;
      if (context.run !== undefined && message.state !== context.run)
        void restart();
    }
  });
  globalThis.__jobsReconnectPage = reconnect;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.type !== "jobs:page-reconnect" ||
      sender.id !== chrome.runtime.id ||
      sender.tab
    )
      return;
    reconnect().then(
      (state) => reply({ ok: state === "ready", state }),
      (error) => reply({ error: error.message }),
    );
    return true;
  });
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void inspect();
    });
  };
  const observer = new MutationObserver((records) => {
    if (
      state === "watching" ||
      location.href !== url ||
      records.some((record) => {
        const node =
          record.target.nodeType === 1
            ? /** @type {Element} */ (record.target)
            : record.target.parentElement;
        return (
          node?.closest(metadataSelector) ||
          [...record.addedNodes].some((added) => {
            if (added.nodeType !== 1) return false;
            const element = /** @type {Element} */ (added);
            return (
              element.matches(metadataSelector) ||
              element.querySelector(metadataSelector)
            );
          })
        );
      })
    )
      schedule();
  });
  function attach() {
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["id", "data-ph-id"],
    });
    const resume = () => void inspect(true);
    context.addEventListener(window, "popstate", resume);
    context.addEventListener(window, "hashchange", resume);
    context.addEventListener(window, "online", resume);
    context.addEventListener(window, "focus", resume);
    if (window.navigation) {
      // Two replaceState calls can leave the original URL before a DOM
      // observer or navigatesuccess gets to see the intervening posting.
      context.addEventListener(window.navigation, "currententrychange", () => {
        if (location.href !== url) void inspect();
      });
      context.addEventListener(window.navigation, "navigatesuccess", resume);
    }
    context.onInvalidated(() => {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      observer.disconnect();
      savedDetails = "";
    });
  }
  attach();
  void inspect();
  return context;
}
function installLinkedInTracking(context) {
  if (!/(^|\.)linkedin\.com$/.test(location.hostname)) return;
  const selector = '[role="alert"],h2,h3';
  const observer = new MutationObserver(async (records) => {
    // Inspect changed confirmation nodes only. LinkedIn changes unrelated feed
    // content frequently; those changes must not rescan every heading/alert.
    const candidates = new Set();
    for (const record of records) {
      const target =
        record.target.nodeType === Node.ELEMENT_NODE
          ? /** @type {Element} */ (record.target)
          : record.target.parentElement;
      const enclosing = target?.closest(selector);
      if (enclosing) candidates.add(enclosing);
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const element = /** @type {Element} */ (node);
        if (element.matches(selector)) candidates.add(element);
        for (const child of element.querySelectorAll(selector))
          candidates.add(child);
      }
    }
    const proof = [...candidates].find(
      (node) =>
        node.isConnected &&
        /^(?:your application was sent|application submitted)$/i.test(
          receiptText(node),
        ),
    );
    if (!proof) return;
    const id =
      location.pathname.match(/\/jobs\/view\/(\d+)/)?.[1] ||
      new URL(location.href).searchParams.get("currentJobId");
    if (!id) return;
    const saved = await jobsCaptureMarker(proof, {
      jobTitle: extractJob().title,
      jobLink: "https://www.linkedin.com/jobs/view/" + id + "/",
    });
    if (saved) observer.disconnect();
  });
  observer.observe(document.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  context.onInvalidated(() => observer.disconnect());
}
