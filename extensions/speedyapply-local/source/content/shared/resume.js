import { controlVisibility } from "../../../src/custom/control-visibility.js";
import {
  confirmResume,
  hasDifferentResume,
  resumeReview,
  resumeFailed,
} from "../../../src/custom/upload-completion.js";
import { jobsUploadResume } from "./dom-controls.js";

// Sites own their receipt. Upload only to the picker that was inspected,
// and recheck the user's selection even if it changes while saving.
/** @param {{root?:Document|Element,pending?:boolean,timeout?:number,capture?:(upload:()=>any)=>any}} [options] */
export function attachResume(resume, input, inspect, canProceed, options = {}) {
  const { capture = (upload) => upload(), ...wait } = options;
  const read = () => {
    const receipt = inspect();
    if (receipt?.hold) return receipt;
    return resume?.fileName && hasDifferentResume(input, resume.fileName)
      ? resumeReview
      : receipt;
  };
  return confirmResume(input, read, canProceed, {
    ...wait,
    start: resume?.resumeBase64
      ? () => capture(() => jobsUploadResume(resume, () => input))
      : undefined,
  });
}

// Keep user-selected files. A different filename is a reason to review the
// application, never permission to overwrite the attachment.
/** @param {(visible: (node: Element) => boolean) => string | null} [readAttachment] */
export async function jobsEnsureResume(
  resume,
  input,
  canProceed,
  readAttachment,
) {
  if (!input || !resume?.resumeBase64) return;
  const name = resume.fileName;
  const scope = input.closest("form") || input.ownerDocument;
  const { visible } = controlVisibility(input.ownerDocument);
  // Remember the boundaries of the resume picker, including when the site
  // replaces it with the saved file. Never use a neighboring letter's name.
  const containers = [];
  for (let part = input.parentElement; part; part = part.parentElement) {
    if (part.querySelectorAll('input[type="file"]').length > 1) break;
    containers.push(part);
    if (part === scope || part.matches('[role="region"],fieldset')) break;
  }
  const area = () => containers.findLast((part) => part.isConnected);
  const busy = () =>
    [
      ...(area()?.querySelectorAll(
        "progress,[role=progressbar],[aria-busy=true]",
      ) || []),
    ].some(visible);
  const receipt = () => {
    const owner = area();
    if (
      !owner ||
      owner.querySelectorAll('input[type="file"]').length > 1 ||
      busy()
    )
      return null;
    if (readAttachment) return readAttachment(visible);
    const saved = [
      ...owner.querySelectorAll("button,a,span,li,div,p,[data-filename]"),
    ].find(
      (item) =>
        (item.getAttribute("data-filename") === name ||
          [...item.childNodes].some(
            (child) =>
              child.nodeType === 3 && child.textContent.trim() === name,
          )) &&
        visible(item),
    );
    return saved ? name : null;
  };
  const inspect = () => {
    if (
      [
        ...scope.querySelectorAll(
          "input[type=file][data-ui=resume][aria-invalid=true],.attachment-upload-button--waiting input[aria-invalid=true]",
        ),
      ].some(visible)
    )
      return resumeFailed;
    const current = receipt();
    return current && current !== name ? resumeReview : current;
  };
  const result = await attachResume(resume, input, inspect, canProceed, {
    root: scope,
    pending: busy(),
    timeout: 15000,
  });
  if (result) return { ...result, manualReview: true };
}
