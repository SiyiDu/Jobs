// Tesla labels the phone input, but its prefix button has no label or
// required marker of its own. Keep the number out of the button's value.
export function teslaPrefixPhone(node) {
  if (
    !node.matches('.tds-form-input-leading button[aria-haspopup="listbox"]') ||
    !/(^|\.)tesla\.com$/i.test(node.ownerDocument.location.hostname)
  )
    return null;
  return (
    node
      .closest(".tds-form-input")
      ?.querySelector("input[name='personal.phone']") ?? null
  );
}
