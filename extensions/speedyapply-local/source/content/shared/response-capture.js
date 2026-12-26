import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { navigationEnabled } from "../../../src/custom/platform-navigation.js";
import {
  receiptJobUrl,
  receiptSite,
} from "../../../src/custom/receipt-sites.js";
import { jobsPageSignal, jobsWaitForConfirmation } from "./dom-controls.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "./runtime-messages.js";

// Only this layer chooses the proof. The session reports whether the worker
// persisted the receipt while the document and posting were still current.
async function saveReceipt(application) {
  try {
    const reply = await jobsSaveApplicationRecord({
      ...application,
      jobsSyncProof: "ats_confirmation",
    });
    return reply?.data?.receiptSaved === true;
  } catch {
    return false;
  }
}

// A remounted form or two layouts can observe the same receipt. Claim the
// marker before yielding. A failed write leaves it eligible for a later retry.
const observedMarkers = new WeakMap();
export async function jobsCaptureMarker(marker, application) {
  if (!marker?.isConnected || !application) return false;
  const url = location.href;
  if (observedMarkers.get(marker) === url) return false;
  observedMarkers.set(marker, url);
  const saved = await saveReceipt(application);
  if (!saved && observedMarkers.get(marker) === url)
    observedMarkers.delete(marker);
  return saved;
}

// A title is useful even with history disabled. A dynamic reader runs
// only on the actual receipt (the final title may not exist before then).
export function jobsWatchConfirmation(platform, read, record = true) {
  const signal = jobsPageSignal();
  if (signal?.aborted) return false;
  if (typeof read !== "function" && read?.jobTitle)
    void jobsReportJobTitle(read.jobTitle);
  if (!record) return false;
  const current = () => JobsPlatformConfig.confirmation(document, platform);
  const capture = (marker) => {
    if (signal?.aborted || !marker || current() !== marker) return;
    // A form can navigate to a dedicated receipt without unloading. Its
    // document observer owns attribution, even if the old form watch fires.
    if (
      window === window.top &&
      (receiptJobUrl(location.href) || receiptSite(location.href))
    )
      return;
    void jobsCaptureMarker(marker, typeof read === "function" ? read() : read);
  };
  const marker = current();
  if (marker) capture(marker);
  else void jobsWaitForConfirmation(platform).then(capture);
  return !!marker;
}

// Repeated route events share the write. Focus and reconnect can retry an
// actual receipt, never turn a fresh visit into a submit attempt.
export function jobsWatchReceiptRoute(
  context,
  read,
  { requireAttempt = false, setMessage = undefined } = {},
) {
  const initial = location.href;
  let pending, savedFor, observedUrl;
  const inspect = () => {
    if (context.isInvalid || observedUrl !== location.href) return;
    if (pending) return pending;
    const url = location.href;
    const application = read(new URL(url));
    if (!application?.jobLink || savedFor === application.jobLink) return;
    const { jobLink } = application;
    const current = () => !context.isInvalid && location.href === url;
    pending = (async () => {
      if (requireAttempt) {
        // A guessable confirmation URL must match this posting and a prior
        // application. The lookup must not apply to a replacement document.
        if (!JobsJobMatch.same(initial, jobLink)) return;
        const prior = await chrome.runtime.sendMessage({
          type: "jobs:application-status",
          url: jobLink,
        });
        if (prior?.error) throw Error(prior.error);
        if (!current() || !prior?.data?.applied) return;
        if (prior.data.confirmed) {
          savedFor = jobLink;
          setMessage("confirmed", { jobUrl: jobLink, receiptSaved: true });
          return;
        }
      }
      if (await saveReceipt(application)) savedFor = jobLink;
    })()
      .catch(() => {
        // A failed prerequisite lookup has not established a receipt yet.
        if (current()) setMessage?.("submission-unconfirmed");
      })
      .finally(() => {
        pending = undefined;
        if (observedUrl !== url) void inspect();
      });
    return pending;
  };
  const changed = () => {
    observedUrl = location.href;
    return inspect();
  };
  context.addEventListener(window, "jobs:locationchange", changed);
  for (const event of ["online", "focus"])
    context.addEventListener(window, event, inspect);
  if (requireAttempt) return changed();
}

// Delegate clicks so that a footer remount keeps its attempt observer.
// Static metadata belongs only to the location that registered it.
const delegated = new Set();
const staticAttempts = new Map();
export function jobsTrackSubmitAttempt(
  selector,
  options,
  signal = jobsPageSignal(),
) {
  if (signal?.aborted) return;
  const dynamic = typeof options === "function";
  if (!dynamic) {
    if (JobsJobMatch?.same(options.jobLink, location.href))
      void jobsReportJobTitle(options.jobTitle);
    if (options.record === false) return;
  }
  const page = location.href;
  if (!dynamic) {
    const previous = staticAttempts.get(selector);
    if (previous?.page === page && !previous.controller.signal.aborted) return;
    previous?.controller.abort();
    const controller = new AbortController();
    staticAttempts.set(selector, { page, controller });
    signal?.addEventListener("abort", () => controller.abort(), { once: true });
    signal = controller.signal;
  } else {
    if (delegated.has(selector)) return;
    delegated.add(selector);
    signal?.addEventListener("abort", () => delegated.delete(selector), {
      once: true,
    });
  }
  let recording = false;
  document.addEventListener(
    "click",
    (event) => {
      if (!dynamic && location.href !== page) return;
      const button = event
        .composedPath()
        .find((node) => node instanceof Element && node.matches(selector));
      if (!button || recording || !navigationEnabled(button)) return;
      const application = dynamic ? options(button) : options;
      if (!application) return;
      const {
        jobTitle,
        jobLink,
        companyLink,
        companyName = "",
        onRecorded,
      } = application;
      recording = true;
      void jobsSaveApplicationRecord({
        jobTitle,
        jobLink,
        companyLink,
        companyName,
        jobsSyncProof: "submit_attempt",
      }).then(
        () => {
          // A wizard can return to review after validation or move to another job.
          if (dynamic) recording = false;
          if (!signal?.aborted && location.href === page) onRecorded?.();
        },
        (error) => {
          recording = false;
          JobsDiagnostics?.note(
            "application_record_failed",
            button,
            String(error?.message || error),
          );
        },
      );
    },
    { capture: true, signal },
  );
}
