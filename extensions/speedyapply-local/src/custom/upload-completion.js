import { controlVisibility } from "./control-visibility.js";
import { JobsDOMWait } from "./dom-wait.js";
import { JobsPageActions } from "./page-actions.js";

export const resumePending = Object.freeze({
  hold: "resume_upload_unconfirmed",
  waitForAttachment: true,
});
export const resumeReview = Object.freeze({
  hold: "Review the resume attachment",
  manualReview: true,
});
export const resumeFailed = Object.freeze({
  hold: "Attachment upload failed",
  waitForAttachment: true,
});
export function hasDifferentResume(input, name) {
  return (
    input?.files?.length > 0 &&
    (input.files.length !== 1 || input.files[0].name !== name)
  );
}

// inspect returns a site receipt, a hold, or a falsy value while waiting.
// The picker can disappear during saving. Only the original page may finish.
export async function confirmResume(
  input,
  inspect,
  canProceed,
  {
    start = undefined,
    pending = false,
    working = undefined,
    timeout = 30000,
    root = /** @type {Document|Element} */ (document),
  } = {},
) {
  const doc = /** @type {Document} */ (root.ownerDocument || root);
  const url = doc.location.href;
  const live = () =>
    root.isConnected &&
    doc.location.href === url &&
    JobsPageActions.live(canProceed);
  const read = () => (live() ? inspect() : resumePending);
  const initial = read();
  if (initial) return initial.hold ? initial : null;
  if (start && !pending && !input?.files?.length) {
    if (!input?.isConnected) return resumePending;
    const result = await start();
    if (result?.hold) return result;
  }
  let outcome;
  do {
    outcome = await JobsDOMWait.until(read, { root, timeout, interval: 250 });
    // Only an explicitly active parser may outlive a check. Never re-upload.
  } while (!outcome && live() && working?.());
  if (!outcome || outcome.hold) return outcome || resumePending;
  // A selection, page or receipt can change between resolution and resuming.
  const latest = read() || resumePending;
  return latest.hold ? latest : null;
}

// Lever can leave a green mark from a previous upload. A new selection
// needs a new acknowledgement, even when the old mark is still visible.
export async function leverUpload(
  node,
  run,
  { file, canProceed = () => true, timeout = 30000 },
) {
  const root = node.closest("form") || node.ownerDocument;
  const { visible } = controlVisibility(node.ownerDocument);
  const shown = (selector) =>
    [...root.querySelectorAll(selector)].some(visible);
  const working = () => shown(".resume-upload-working");
  const failure = () => shown(".resume-upload-failure,.resume-upload-oversize");
  const pending = working();
  let priorFailure = failure();
  let fresh = pending || (!!file && node.files?.[0] === file);
  const inspect = () => {
    if (
      node.files?.length &&
      (node.files.length !== 1 || node.files[0] !== file)
    )
      return resumeReview;
    const busy = working(),
      failed = failure();
    if (failed && (!busy || !priorFailure)) return resumeFailed;
    if (!failed) priorFailure = false;
    if (busy || !shown(".resume-upload-success")) {
      fresh = true;
      return false;
    }
    return fresh;
  };
  return (
    (await confirmResume(node, inspect, canProceed, {
      root,
      timeout,
      pending,
      working,
      start: run,
    })) || node
  );
}
