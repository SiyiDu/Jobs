import { eightfoldPostingHint } from "../../src/custom/availability-context.js";
import { avatureMethodChooser } from "../../src/custom/avature-site.js";
import { JobsSubmissionGuard } from "../../src/custom/submission-guard.js";
import { JobsPlatformConfig } from "../../src/custom/platform-config.js";
import { JobsOperator } from "../../src/custom/operator-state.js";
import { JobsPageSession } from "../../src/custom/control-content.js";
import { JobsControlFields } from "../../src/custom/control-fields.js";
import {
  fillEmailVerification,
  readEmailVerification,
  watchEmailVerification,
} from "../../src/custom/email-verification.js";
import { JobsReviewPresenter } from "../../src/custom/review-presenter.js";
import { JobsAvailability } from "../../src/custom/job-availability.js";
import { JobsAppliedStatus } from "../../src/custom/applied-status.js";
import { greenhouseHostedReceipt } from "../../src/custom/receipt-evidence.js";
import { jobsAdapterRoutes, jobsRunAdapter } from "./routing.js";
import { jobsEntryStage } from "./shared/application-steps.js";
import { isSignInPage } from "../../src/custom/sign-in-credit.js";
import { jobsGetProfile } from "./shared/profiles.js";
import {
  jobsJobTitle,
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "./shared/runtime-messages.js";
import { JobsJobMatch } from "../../src/custom/job-match.js";
import {
  ultiproAuthReferrer,
  ultiproHostedOrigin,
} from "../../src/custom/ultipro-account.js";
import {
  isPhase,
  knownReason,
  statusGroup,
  statusText,
} from "../../src/custom/status-catalog.js";
import {
  detectApplicationReceipt,
  receiptJobUrl,
} from "../../src/custom/application-receipts.js";
import {
  receiptSite,
  isCandidateReceiptPage,
  leverReceiptJobUrl,
} from "../../src/custom/receipt-sites.js";

const postingHeading =
  '[data-automation-id="jobPostingHeader"],[data-automation-id="jobTitleHeading"]';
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
  const context = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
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
  };
  window.addEventListener("pagehide", () => controller.abort("pagehide"), {
    once: true,
  });
  return context;
}
export function statusPresenter(context, { canFill = true } = {}) {
  const id = crypto.randomUUID();
  let available,
    active = true,
    terminal = "",
    receiptJob = undefined,
    submissionUrl = "",
    savedSubmissionUrl = "",
    historicalConfirmed = false,
    outcomeUrl = location.href,
    last = null,
    run = "",
    onRun = null,
    onSignInRetry = null,
    ownCredentials = false,
    writingVerification = false,
    transport = Promise.resolve();
  let submissionWait;
  const stopSubmissionWait = () => {
    if (!submissionWait) return;
    window.clearTimeout(submissionWait.timer);
    submissionWait = undefined;
  };
  const watchSubmissionWait = (phase) => {
    const url = location.href;
    if (phase === "submitting" && submissionWait?.url === url) return;
    stopSubmissionWait();
    if (phase === "submitting")
      submissionWait = {
        url,
        timer: window.setTimeout(() => {
          submissionWait = undefined;
          if (active && location.href === url)
            void present("submission-unconfirmed");
        }, submissionConfirmationWaitMs),
      };
  };
  const verification = () =>
    available || statusGroup(terminal) === "submitted"
      ? null
      : readEmailVerification(document);
  const accountOnly = () =>
    avatureMethodChooser(document) ||
    [
      "choose-sign-in",
      "choose-google",
      "choose-linkedin",
      "account-verification",
      "sign-in-denied",
    ].includes(current);
  const perform = async (action) => {
    if (
      !active ||
      !canFill ||
      !!available ||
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
    !available &&
    !terminal &&
    !historicalConfirmed &&
    !accountOnly() &&
    run === "started";
  const canRetrySignIn = () =>
    !available &&
    run === "started" &&
    ownCredentials &&
    current === "own-credentials" &&
    isSignInPage();
  const publish = (text, extra = {}) => {
    last = { text, extra };
    const challenge = verification();
    if (challenge) {
      text = challenge.length
        ? statusText("email-verification")
        : "在网页填邮箱验证码";
      extra = {
        ...extra,
        phase: "email-verification",
        canFill: false,
        ...(challenge.length
          ? {
              verification: {
                id: challenge.id,
                length: challenge.length,
                ...(challenge.numeric ? { numeric: true } : {}),
              },
            }
          : {}),
      };
    }
    const documentUrl = location.href;
    JobsReviewPresenter?.status?.(
      {
        id,
        text,
        canFill: fillable(),
        run,
        ...extra,
      },
      perform,
    );
    transport = transport
      .catch(() => {})
      .then(async () => {
        if (!active) return;
        const message = {
          type: "jobs:panel-status",
          id,
          text,
          documentUrl,
          canFill: fillable(),
          canRetrySignIn: canRetrySignIn(),
          run,
          ...extra,
        };
        // Retry only the status delivery, never a submission or receipt write.
        const reply = await chrome.runtime
          .sendMessage(message)
          .catch(() => null);
        if (
          (!reply || reply.error) &&
          extra.receiptSaved === true &&
          active &&
          last?.extra === extra &&
          location.href === documentUrl
        )
          await chrome.runtime.sendMessage(message);
      })
      .catch(() => {});
    return transport;
  };
  const listener = (message, sender, reply) => {
    if (
      message?.type === "jobs:status-refresh" &&
      active &&
      sender.id === chrome.runtime.id &&
      !sender.tab
    ) {
      Promise.resolve(relocated()).then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message?.type !== "jobs:status-command") return;
    if (
      !active ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      message.id !== id
    ) {
      reply({ error: "岗位提示已过期" });
      return;
    }
    if (["draft", "refill"].includes(message.action)) {
      perform(message.action).then(reply, (error) =>
        reply({ error: error.message }),
      );
      return true;
    }
    if (["start", "pause", "resume"].includes(message.action)) {
      if (!onRun || available) {
        reply({ error: "当前操作不可用" });
        return;
      }
      onRun(message.action).then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message.action === "retry-sign-in") {
      if (!canRetrySignIn() || !onSignInRetry) {
        reply({ error: "当前页面不能重新尝试登录" });
        return;
      }
      onSignInRetry().then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message.action === "locate") {
      reply(
        JobsPageSession?.locate(message.fieldId) || {
          error: "当前没有可定位的表单。",
        },
      );
      return;
    }
    if (message.action === "fill-verification") {
      if (writingVerification || !JobsControlFields?.writeText) {
        reply({ error: "当前无法填写验证码，请在网页操作。" });
        return;
      }
      writingVerification = true;
      fillEmailVerification(
        document,
        message.verificationId,
        message.code,
        JobsControlFields.writeText,
        () =>
          active && location.href === message.documentUrl && !!verification(),
      ).then(
        (result) => {
          writingVerification = false;
          reply(result);
        },
        () => {
          writingVerification = false;
          reply({ error: "网页未保留完整验证码，请在网页检查。" });
        },
      );
      return true;
    }
    if (!available) {
      reply({ error: "当前操作不可用" });
      return;
    }
    if (message.action === "dismiss") {
      available.onDismiss();
      available = null;
      present("idle");
      reply({ ok: true });
    } else reply({ error: "当前操作不可用" });
  };
  chrome.runtime.onMessage.addListener(listener);
  // The worker drops a tab's status when its URL changes, including SPA steps
  // such as Workday's move to Candidate Home after Submit. Re-announce it.
  const relocated = () => {
    if (active && available) void JobsAvailability?.refresh?.();
    if (active && last)
      return present(
        last.extra.phase === "message" ? current : last.extra.phase || current,
        { reannounce: true },
      );
  };
  window.addEventListener("jobs:locationchange", relocated);
  const memoryChanged = async (changes, area) => {
    if (
      !active ||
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
      if (active && current === phase)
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
    active = false;
    stopSubmissionWait();
    chrome.runtime.onMessage.removeListener(listener);
    window.removeEventListener("jobs:locationchange", relocated);
    chrome.storage?.onChanged?.removeListener(memoryChanged);
  });
  let current = "";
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
      jobUrl = undefined,
      reportedUrl = location.href,
      receiptSaved = value === "previously-confirmed",
      reason = undefined,
      detail = undefined,
    } = {},
  ) => {
    if (reason !== undefined || detail !== undefined)
      causes.set(value, {
        reason: reason || "",
        detail: String(detail || "").slice(0, 120),
      });
    else if (statusGroup(value) === "working") causes.clear();
    if (available && available.url !== location.href) {
      available = null;
      current = "";
      if (reannounce) value = "preparing";
    }
    if (available) {
      stopSubmissionWait();
      current = "job-unavailable";
      return publish(available.message, {
        phase: current,
        canFill: false,
        canRetrySignIn: false,
        run: "",
        canRestore: false,
        dismissible: true,
        availabilityState: available.state,
        availabilityPosting: available.postingUrl
          ? { postingUrl: available.postingUrl, code: available.code }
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
      savedSubmissionUrl = "";
      historicalConfirmed = false;
      outcomeUrl = location.href;
      if (reannounce) value = "preparing";
    }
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
    // The first site observation stops filling before the outbox write.
    // Reannouncing it (including a failed write) cannot authorize closing.
    if (!reannounce && statusGroup(value) === "submitted") {
      submissionUrl = reportedUrl;
      if (receiptSaved) savedSubmissionUrl = reportedUrl;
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
    current = value || "";
    watchSubmissionWait(current);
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
    const blockers = [
      "ai-review",
      "human-verification",
      "review-unconfirmed",
      "complete-required",
      "form-error",
      "application-dialog",
      "complete-manually",
      "unsupported-fields",
      "plugin-error",
      "site-error",
      "submission-error",
    ].includes(value)
      ? JobsPageSession?.blockers?.() || []
      : [];
    const cause = causes.get(value);
    // A count of the listed questions, unless the reporter named another
    // cause (the AI service did not answer).
    const unwritten =
      value === "review-unconfirmed" || cause?.reason === "review_incomplete";
    let text = !known
      ? value || statusText("idle")
      : blockers.length && unwritten
        ? `有 ${blockers.length} 题没写进网页，手动填`
        : blockers.length &&
            value === "complete-required" &&
            !knownReason(value, cause?.reason)
          ? `还有 ${blockers.length} 题要你补`
          : statusText(
              ["applied-sync-failed", "receipt-unsaved"].includes(deliveryPhase)
                ? deliveryPhase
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
      phase: known ? value : value ? "message" : "idle",
      blockers,
      ...(statusGroup(value) === "submitted"
        ? {
            submissionUrl:
              value === "confirmed"
                ? (JobsPageSession?.savedReceiptUrl?.(receiptJob) ??
                  submissionUrl)
                : submissionUrl,
            receiptSaved:
              !!submissionUrl && submissionUrl === savedSubmissionUrl,
          }
        : {}),
      ...(value === "confirmed" && receiptJob ? { jobUrl: receiptJob } : {}),
      ...(["human-verification", "human-verification-submit"].includes(value)
        ? { canFill: false }
        : {}),
    });
  };
  present.phase = () => current;
  // ready: recognized and waiting for 开始; started; paused: waiting for 继续.
  present.run = (state, handler) => {
    run = state;
    onRun = handler;
  };
  present.signInRetry = (handler) => {
    onSignInRetry = handler;
  };
  present.availability = (data) => {
    if (data.url && data.url !== location.href) return;
    JobsSubmissionGuard?.stopUnavailable?.();
    available = { ...data, url: data.url || location.href };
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
    if (context.isInvalid || ultiproHostedOrigin(location.href)) return;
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
async function applicationState(config, entering) {
  const message = { type: "jobs:application-run" };
  const read = await send({ ...message, action: "read", form: !entering });
  if (read?.state) return read;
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
  // A receipt-capable URL can also be the posting itself. Observe both
  // outcomes there without starting a filling session or loading a Profile.
  const candidateReceipt = isCandidateReceiptPage(location.href);
  // Some sites reuse an active entry or form URL for their inline receipt.
  // On those routes the receipt needs visible evidence before it owns startup.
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
    (!route &&
      !linkedIn &&
      (receiptSite(location.href) || greenhouseHostedReceipt(document)))
  ) {
    const present = statusPresenter(context, { canFill: false });
    JobsAppliedStatus?.attach(present);
    if (candidateReceipt) restoreSubmissionStatus(context, present);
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
    // Recognized posting identities can report public metadata before an
    // application adapter exists. Generic URL fallbacks are not posting proof.
    const key = JobsJobMatch.key(location.href);
    if (key && JSON.parse(key)[1] !== "exact") {
      JobsAvailability?.attach(
        statusPresenter(context, { canFill: false }).availability,
      );
      await syncJobDetails(context, true).catch(() => {});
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
    JobsAvailability?.attach(present.availability, () => formRoute(route));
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
    if (!config?.enabled) {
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
    const { state: run, entryAt } = await applicationState(config, entering);
    if (context.isInvalid) return true;
    context.run = run;
    if (context.announcedRun && context.announcedRun !== run) {
      void restart?.();
      return true;
    }
    // Every frame of the tab follows the change (watchPage restarts it):
    // pausing ends this lifecycle with its runs, waits and watchers; starting
    // or continuing begins a new one that reads the page as it now stands. As
    // in any run, only replace bindings overwrite a value.
    present.run(run, async (action) => {
      if (!runActions[action]?.includes(run) || !restart)
        throw Error("当前操作不可用");
      await send({ type: "jobs:application-run", action });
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
        // Releasing the company slot can precede the outbox write. Only
        // restoreSubmissionStatus or the receipt observer can attest to it.
        { receiptSaved: false },
      );
      return true;
    }
    const localAccount = config.accountSettings?.canReadLocal
      ? /** @type {{autofillAccount?:{accountPassword?:string,accountVersion?:number}}} */ (
          await chrome.storage.local.get("autofillAccount")
        ).autofillAccount
      : undefined;
    const options = {
      ctx: context,
      setMessage: present,
      autofillSettings: config.autofillSettings,
      accountSettings: {
        ...config.accountSettings,
        // Never relay the password through a runtime message. The worker
        // authorizes this origin; the page reads the existing local setting.
        accountPassword: localAccount?.accountPassword || "",
        accountVersion: localAccount?.accountVersion || 0,
      },
      getProfile: jobsGetProfile,
      jobsRecovery: recovery,
      entering,
      entryStage,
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
    if (recovery) context.abort("recovery unavailable");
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
            isCandidateReceiptPage(statusUrl)
              ? "confirmed"
              : "previously-confirmed",
            { receiptSaved: true },
          );
        else if (["", "preparing", "idle"].includes(present.phase()))
          present("submission-unconfirmed");
      }
    })
    .catch(() => {});
}
// This observer exists only in known ATS pages or explicitly registered job
// domains. It watches late framework mounts and native SPA navigation.
export function watchPage() {
  let context = lifecycle();
  let started = false,
    starting = false,
    url = location.href,
    waitingForRetry = false,
    automaticRetries = 0,
    retryTimer,
    recovery = globalThis.__jobsRecoveryStart === true;
  const launch = async () => {
    const attempt = context;
    starting = true;
    try {
      const result = await startPage(attempt, recovery, restart);
      // An earlier attempt can finish after a pause/restart replaced it.
      if (context !== attempt || attempt.isInvalid) return;
      started = result === true;
      waitingForRetry = result === null;
      if (waitingForRetry && automaticRetries++ === 0) {
        // One backoff for a transient startup read, then only recovery activity.
        // DOM mutations (including the error UI) cannot create a retry loop.
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          void inspect(true);
        }, 1000);
      }
    } finally {
      if (context === attempt) {
        starting = false;
        if (started) void syncJobDetails(context).catch(() => {});
      }
    }
  };
  const inspect = async (allowRetry = false) => {
    if (context.isInvalid) return;
    if (location.href !== url) {
      url = location.href;
      allowRetry = true;
      const event = new Event("jobs:locationchange");
      Object.assign(event, { newUrl: new URL(url) });
      window.dispatchEvent(event);
    }
    if (started) {
      void syncJobDetails(context).catch(() => {});
      return;
    }
    if (starting || (waitingForRetry && !allowRetry)) return;
    if (waitingForRetry) {
      // Dispose the failed attempt's status listeners and observers first.
      context.abort("startup retry");
      context = lifecycle();
      waitingForRetry = false;
      attach();
    }
    return launch();
  };
  // An entry can navigate again before its startup finishes. Each launch
  // owns its context; an already-valid context suppresses duplicate reconnects.
  const reconnect = (recover = true) => {
    if (!context.isInvalid) return Promise.resolve();
    context = lifecycle();
    started = false;
    starting = false;
    waitingForRetry = false;
    automaticRetries = 0;
    recovery = recover;
    attach();
    return launch();
  };
  // A start, pause or continue replaces the page's lifecycle in place.
  const restart = () => {
    context.abort("application-run");
    return reconnect(false);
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
      () => reply({ ok: !context.isInvalid }),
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
      !started ||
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
    if (window.navigation)
      context.addEventListener(window.navigation, "navigatesuccess", resume);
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
  let recorded = false;
  const selector = '[role="alert"],h2,h3';
  const observer = new MutationObserver(async (records) => {
    if (recorded) return;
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
          node.textContent.trim(),
        ),
    );
    if (!proof) return;
    const id =
      location.pathname.match(/\/jobs\/view\/(\d+)/)?.[1] ||
      new URL(location.href).searchParams.get("currentJobId");
    if (!id) return;
    recorded = true;
    observer.disconnect();
    await jobsSaveApplicationRecord({
      jobTitle: extractJob().title,
      jobLink: "https://www.linkedin.com/jobs/view/" + id + "/",
      jobsSyncProof: "ats_confirmation",
    });
  });
  observer.observe(document.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  context.onInvalidated(() => observer.disconnect());
}
