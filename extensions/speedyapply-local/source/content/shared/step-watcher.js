import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { switchedPosting } from "../../../src/custom/application-scope.js";
import { jobsReportJobTitle } from "./runtime-messages.js";
import {
  jobsFindAllXPath,
  jobsFormNavigation,
  jobsWaitForMarker,
} from "./dom-controls.js";
import { jobsMountManualAnswerControls } from "./answer-ui.js";

const pageUrl = () => location.href;

// Register site waits against the posting that opened the adapter. A later
// step of that posting can have a new URL. Its own read is pinned below.
export function bindApplication(
  options,
  pageKey = pageUrl,
  bindOnForm = false,
) {
  let opened = bindOnForm ? undefined : pageKey();
  return (root, start, settings = {}) => {
    const page = pageKey();
    opened ??= page;
    if (opened !== page && !JobsJobMatch.same(opened, page)) return;
    return runForm(options, root, start, { ...settings, pageKey });
  };
}

// Bind before the first Profile read. Another posting may reuse both the
// form and Profile while a request, dialog or editor is pending.
export async function runForm(
  { ctx, getProfile, setMessage },
  root,
  start,
  {
    live = /** @type {() => boolean} */ (() => true),
    pageKey = pageUrl,
    settle = false,
  } = {},
) {
  const posting = pageKey();
  // Leaving A for B and returning to A must not revive A's pending read.
  let moved = false;
  const relocated = () => {
    moved ||= posting !== pageKey();
  };
  const current = () =>
    !moved &&
    !ctx?.isInvalid &&
    !ctx?.signal?.aborted &&
    posting === pageKey() &&
    (!root || root.isConnected) &&
    live();
  window.addEventListener("jobs:locationchange", relocated);
  try {
    if (!current()) return;
    if (settle) {
      await JobsFormPipeline.settled(root, { canProceed: current });
      if (!current()) return;
    }
    const profile = await getProfile(current);
    if (!current()) return;
    // A wizard can provide a more specific root once it is ready.
    const advance = async ({
      root: form = root,
      manualControls,
      fill,
      ...navigation
    }) => {
      if (!current()) return false;
      if (manualControls?.length)
        await jobsMountManualAnswerControls(ctx, manualControls);
      if (!current() || (form && !form.isConnected)) return false;
      return JobsAutomatic.advance({
        ...navigation,
        root: form,
        profile,
        setMessage,
        canProceed: current,
        fill:
          fill && ((proceed, capture) => fill(profile, proceed, form, capture)),
      });
    };
    return await start({ profile, current, advance });
  } catch (error) {
    if (current()) {
      JobsDiagnostics?.note("auto_blocked", root, "form_start");
      reportFailure(setMessage, error);
    }
  } finally {
    window.removeEventListener("jobs:locationchange", relocated);
  }
}

// Register every wait against the opening, not the URL seen when it resolves.
// Strings wait for a DOM marker. A callback checks a step already observed
// by the site (e.g. a wizard changing the active heading in place).
/**
 * @typedef {{ expected?: "next"|"submit"|null, review?: boolean, manualControls?: string[][],
 *   read?: () => {jobTitle:string}, closest?: string, match?: (node:Element) => boolean,
 *   findRoot?: () => Element }} StepOptions
 * @param {StepOptions} [defaults]
 */
export function formSteps(platform, options, defaults = {}) {
  const opened = location.href;
  const { ctx, setMessage, autofillSettings } = options;
  const active = () =>
    !ctx?.isInvalid &&
    !ctx?.signal?.aborted &&
    !switchedPosting(opened, location.href);
  return async function step(selector, fill, settings = {}) {
    const {
      expected,
      review,
      manualControls,
      read,
      closest,
      match,
      findRoot = pageFacts.root,
    } = { ...defaults, ...settings };
    try {
      if (!active()) return;
      const find =
        typeof selector === "function"
          ? selector
          : match
            ? () => jobsFindAllXPath(selector).find(match)
            : () => JobsFormPipeline.locate(selector, document);
      const marker =
        typeof selector === "function" ? find() : await jobsWaitForMarker(find);
      if (!marker || !active() || find() !== marker) return;
      const form = closest ? () => marker.closest(closest) || marker : findRoot;
      const root = form();
      if (read) void jobsReportJobTitle(read().jobTitle);
      return await runForm(options, root, async ({ current, advance }) => {
        // A legitimate upload can replace the marker after preparation.
        const sameStep = () => current() && find() === marker;
        if (!sameStep()) return;
        await JobsFormPipeline.settled(root || document.body, {
          canProceed: sameStep,
        });
        const live = form();
        if (!sameStep() || (root && root !== live)) return;
        const navigation =
          expected === null
            ? { action: "fill", stopBefore: undefined }
            : jobsFormNavigation(platform, live, autofillSettings, expected);
        return advance({
          root: live,
          review: !!review && navigation.stopBefore === "submit",
          ...navigation,
          manualControls,
          fill,
        });
      });
    } catch (error) {
      if (active()) reportFailure(setMessage, error);
    }
  };
}

// A step is a live form instance, not a selector that resolves once. Back/Next
// can mount another instance of the same form without reloading the document.
export function jobsWatchSteps(
  platform,
  run,
  context,
  onError,
  {
    findRoot = () => JobsPlatformConfig.root(document, platform),
    onAbsent = undefined,
  } = {},
) {
  let root = null,
    revision = 0,
    stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    revision++;
    observer.disconnect();
    if (root) JobsAutomatic.release(root);
    window.removeEventListener("pagehide", stop);
  };
  const inspect = () => {
    if (stopped || context?.isInvalid) return;
    const next = JobsPlatformConfig.confirmation(document, platform)
      ? null
      : findRoot();
    if (next === root) return;
    // A new form can also be the site's response to a completed click.
    // Never start a second submit run from that redraw.
    if (root && JobsAutomatic.state?.(root)?.navigation === "submit") {
      stop();
      return;
    }
    if (root) JobsAutomatic.release(root);
    root = next;
    const ownRevision = ++revision;
    if (!next) {
      onAbsent?.();
      return;
    }
    const current = () =>
      !stopped &&
      !context?.isInvalid &&
      revision === ownRevision &&
      next.isConnected;
    void Promise.resolve()
      .then(() => current() && run(next, current))
      .catch((error) => {
        if (current()) onError(error);
      });
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "class", "style"],
  });
  context?.onInvalidated?.(stop);
  window.addEventListener("pagehide", stop, { once: true });
  inspect();
  return stop;
}
