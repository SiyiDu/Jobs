import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsFormNavigation } from "./dom-controls.js";
import { jobsMountManualAnswerControls } from "./answer-ui.js";

const pageUrl = () => location.href;

// Register site waits against the posting that opened the adapter. A later
// step of that posting can have a new URL. Its own read is pinned below.
export function bindApplication(options, pageKey = pageUrl) {
  const opened = pageKey();
  return (root, start, settings = {}) => {
    const page = pageKey();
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

// A marker identifies the step through preparation. It can disappear during
// a legitimate upload, so the form owns the rest of the run.
export async function runFormStep(
  platform,
  options,
  fill,
  {
    expected = undefined,
    review = false,
    findRoot = pageFacts.root,
    visible = /** @type {() => unknown} */ (() => true),
  } = {},
) {
  let marker, root;
  try {
    marker = visible();
    if (!marker) return;
    root = findRoot();
  } catch (error) {
    if (!options.ctx?.isInvalid) reportFailure(options.setMessage, error);
    return;
  }
  return runForm(options, root, async ({ current, advance }) => {
    const sameStep = () => current() && visible() === marker;
    if (!sameStep()) return;
    await JobsFormPipeline.settled(root || document.body, {
      canProceed: sameStep,
    });
    const form = findRoot();
    if (!sameStep() || (root && root !== form)) return;
    const navigation =
      expected === null
        ? { action: "fill", stopBefore: undefined }
        : jobsFormNavigation(
            platform,
            form,
            options.autofillSettings,
            expected,
          );
    return advance({
      root: form,
      review: review && navigation.stopBefore === "submit",
      ...navigation,
      fill,
    });
  });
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
