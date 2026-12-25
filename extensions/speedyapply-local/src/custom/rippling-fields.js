// Pebble's custom-question heading is outside its unlabeled field wrapper.
// Read that declared structure; never infer a question from its wording.
function ripplingQuestionHeading(node) {
  // Radio options have their own captions, linked by aria-labelledby.
  if (node.closest('[role="radio"]')) return;
  const control = node.closest(
    '[data-testid^="customQuestions."],[role="radiogroup"][data-testid="sms_opt_in"]',
  );
  const field = control?.closest('[data-testid="field"]');
  const heading = field?.previousElementSibling;
  if (
    !heading ||
    field.parentElement.querySelectorAll(':scope > [data-testid="field"]')
      .length !== 1 ||
    heading.querySelector(
      'input,select,textarea,[role="combobox"],[role="radio"]',
    )
  )
    return;
  return heading;
}

function ripplingQuestionTitle(node) {
  const heading = ripplingQuestionHeading(node);
  if (heading?.matches("p")) return heading;
  const titles = heading?.querySelectorAll("p:not(.ATS_htmlPreview p)");
  if (titles?.length === 1) return titles[0];
}

export function ripplingFieldLabel(node) {
  if (node.ownerDocument.location.hostname !== "ats.rippling.com") return;
  if (node.closest('[data-testid="phone_number-code"]'))
    return "Phone number country code";
  return (
    ripplingQuestionTitle(node)?.textContent.replace(/\s+/g, " ").trim() ||
    undefined
  );
}

export function ripplingFieldRequired(node) {
  const title = ripplingQuestionTitle(node);
  if (!title) return false;
  const view = title.ownerDocument.defaultView;
  // The required marker is rendered by CSS on an empty child of the title.
  return Array.from(title.children).some(
    (child) =>
      child.matches("div:empty") &&
      view?.getComputedStyle(child, "::after").content === '"*"',
  );
}

export function ripplingRadioDescription(node) {
  if (node.matches('[role="radiogroup"]'))
    return ripplingQuestionHeading(node)?.querySelector(".ATS_htmlPreview");
}
