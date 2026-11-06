// Pebble's custom-question heading is outside its unlabeled field wrapper.
// Read that declared structure; never infer a question from its wording.
export function ripplingFieldLabel(node) {
  if (node.ownerDocument.location.hostname !== "ats.rippling.com") return;
  if (node.closest('[data-testid="phone_number-code"]'))
    return "Phone number country code";
  const custom = node.closest('[data-testid^="customQuestions."]');
  const field = custom?.closest('[data-testid="field"]');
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
  const titles = heading.querySelectorAll("p");
  return titles.length === 1
    ? titles[0].textContent.replace(/\s+/g, " ").trim() || undefined
    : undefined;
}
