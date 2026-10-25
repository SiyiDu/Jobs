import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";

// A step is a live form instance, not a selector that resolves once. Back/Next
// can mount another instance of the same form without reloading the document.
export function jobsWatchSteps(platform, run, context, onError) {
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
      : JobsPlatformConfig.root(document, platform);
    if (next === root) return;
    if (root) JobsAutomatic.release(root);
    root = next;
    const ownRevision = ++revision;
    if (!next) return;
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
