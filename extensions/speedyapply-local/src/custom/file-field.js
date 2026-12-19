import { originalUpload, transcriptLabel } from "./application-documents.js";
// Upload buttons name the action (Attach); the single-control group names
// the question and owns its required marker. Never borrow a sibling's label.
export function fileField(
  node,
  { labelled, textOnly, visible, question: caption },
) {
  if (!node.matches('input[type="file"]')) return null;
  const group = node.closest(
    'fieldset,[role="group"],.ashby-application-form-field-entry',
  );
  // Custom upload buttons often hide their actual file input. The label or
  // single-file group must still be visible in the active application step.
  if (!group) {
    const question = labelled(node);
    if (
      !question ||
      (originalUpload(node, question) && !transcriptLabel(question))
    )
      return null;
    return {
      question,
      visibleUpload: Array.from(node.labels || []).some(visible),
      value: node.files?.length ? "[attached]" : "",
      readable: true,
      supported: false,
    };
  }
  const controls = group.querySelectorAll(
    'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]),textarea,select,[role="combobox"],[contenteditable="true"]',
  );
  if (controls.length !== 1 || controls[0] !== node) return null;
  const title = group.querySelector(":scope > legend");
  const question =
    labelled(group) ||
    textOnly(title) ||
    textOnly(
      group.querySelector(":scope > .ashby-application-form-question-title"),
    ) ||
    caption(node);
  const documentUpload =
    !!question &&
    (!originalUpload(node, question) || transcriptLabel(question));
  if (group.matches(".ashby-application-form-field-entry") && !documentUpload)
    return null;
  const attached =
    documentUpload &&
    Array.from(
      group.querySelectorAll(".file-upload__filename,[data-filename]"),
    ).some(visible);
  return {
    question,
    visibleUpload:
      documentUpload && visible(group) && visible(node.parentElement),
    value: attached || node.files?.length ? "[attached]" : "",
    supported: false,
    readable: true,
    required:
      group.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
    invalid: group.getAttribute("aria-invalid") === "true",
  };
}
