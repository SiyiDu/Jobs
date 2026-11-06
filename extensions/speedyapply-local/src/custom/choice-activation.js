import { JobsPageActions } from "./page-actions.js";

// An ARIA option can wrap the native input that actually receives activation.
// Clicking the wrapper does not activate a descendant label or radio input.
export function activateChoice(node) {
  const inputs = node.matches('[role="radio"]')
    ? [...node.querySelectorAll('input[type="radio"]')]
    : [];
  const input = inputs.length === 1 ? inputs[0] : null;
  if (
    input?.matches(":disabled") ||
    input?.getAttribute("aria-disabled") === "true"
  )
    return false;
  const target = input
    ? [...input.labels].find((label) => node.contains(label)) || input
    : node;
  return JobsPageActions.click(target);
}
