// Upload buttons name the action (Attach); the single-control group names
// the question and owns its required marker. Never borrow a sibling's label.
export function fileField(node, { labelled, textOnly }) {
  if (!node.matches('input[type="file"]')) return null;
  const group = node.closest('fieldset,[role="group"]');
  if (!group) return null;
  const controls = group.querySelectorAll(
    'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]),textarea,select,[role="combobox"],[contenteditable="true"]',
  );
  if (controls.length !== 1 || controls[0] !== node) return null;
  const title = group.querySelector(":scope > legend");
  const question = labelled(group) || textOnly(title);
  return {
    question,
    value: node.files?.length ? "[attached]" : "",
    supported: false,
    readable: true,
    required:
      group.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
    invalid: group.getAttribute("aria-invalid") === "true",
  };
}
