import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsFormNavigation } from "./dom-controls.js";

// Wizard adapters supply their step and selector. A late Profile response
// must not start the old step on a different form.
export async function runFormStep(
  platform,
  { getProfile, setMessage, autofillSettings, ctx },
  fill,
  {
    expected = undefined,
    review = false,
    findRoot = pageFacts.root,
    visible = /** @type {() => unknown} */ (() => true),
  } = {},
) {
  const url = location.href;
  const current = () => !ctx?.isInvalid && url === location.href;
  try {
    const marker = visible();
    if (!current() || !marker) return;
    const root = findRoot();
    const sameStep = () =>
      current() && visible() === marker && (!root || root.isConnected);
    const profile = await getProfile();
    if (!sameStep()) return;
    await JobsFormPipeline.settled(root || document.body, {
      canProceed: sameStep,
    });
    const form = findRoot();
    if (!sameStep() || (root && root !== form)) return;
    // A picker can disappear during upload. The runner now owns the form.
    const navigation =
      expected === null
        ? { action: "fill", stopBefore: undefined }
        : jobsFormNavigation(platform, form, autofillSettings, expected);
    return await JobsAutomatic.advance({
      root: form,
      profile,
      setMessage,
      review: review && navigation.stopBefore === "submit",
      canProceed: current,
      ...navigation,
      fill: fill && ((go) => fill(profile, go)),
    });
  } catch (error) {
    if (current()) reportFailure(setMessage, error);
  }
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
