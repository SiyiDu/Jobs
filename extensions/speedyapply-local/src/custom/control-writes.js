import { JobsDiagnostics } from "./diagnostics.js";
import { activateChoice } from "./choice-activation.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";

// All text entrances commit through the same native setter and focus cycle.
// Allow the framework's input handler to render before blur validates it.
export function writeValue(
  node,
  value,
  { change = true, keyboard = false, click = false, onWritten = () => {} } = {},
) {
  if (!JobsPageActions.allowed()) return null;
  if (!node?.isConnected || node.disabled || node.readOnly || value == null)
    return null;
  const view = node.ownerDocument.defaultView;
  const prototype =
    node.tagName === "TEXTAREA"
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) return null;
  if (click) JobsPageActions.click(node);
  node.focus();
  const keys = () => {
    if (keyboard)
      for (const type of ["keydown", "keypress", "keyup"])
        JobsPageActions.dispatch(
          node,
          new view.KeyboardEvent(type, {
            bubbles: true,
            cancelable: false,
          }),
        );
  };
  keys();
  if (node.value === String(value)) node.value = "";
  setter.call(node, String(value));
  onWritten();
  keys();
  JobsPageActions.dispatch(
    node,
    new view.InputEvent("input", {
      bubbles: true,
      composed: true,
      cancelable: true,
      inputType: "insertText",
      data: String(value),
    }),
  );
  if (change)
    JobsPageActions.dispatch(node, new view.Event("change", { bubbles: true }));
  return node;
}
export function writeSelect(node, values, { input = true } = {}) {
  if (!JobsPageActions.allowed()) return null;
  if (!node?.isConnected || node.disabled || !node.matches("select"))
    return null;
  if (
    !Array.isArray(values) ||
    values.some(
      (value) =>
        ![...node.options].some(
          (option) => !option.disabled && option.value === value,
        ),
    )
  )
    return null;
  for (const option of node.options)
    option.selected = values.includes(option.value);
  const view = node.ownerDocument.defaultView;
  if (input)
    JobsPageActions.dispatch(node, new view.Event("input", { bubbles: true }));
  JobsPageActions.dispatch(node, new view.Event("change", { bubbles: true }));
  const actual = [...node.selectedOptions].map((option) => option.value);
  return actual.length === values.length &&
    actual.every((value) => values.includes(value))
    ? node
    : null;
}
export async function writeChecked(
  node,
  value,
  { canProceed = /** @type {() => boolean} */ (() => true) } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (
    !JobsPageActions.live(canProceed) ||
    !node?.isConnected ||
    node.disabled ||
    node.getAttribute("aria-disabled") === "true"
  )
    return null;
  const checked = () =>
    node.matches("input")
      ? node.checked
      : node.getAttribute("aria-checked") === "true";
  if (checked() !== value) JobsPageActions.click(node);
  const accepted = () =>
    JobsPageActions.live(canProceed) && node.isConnected && checked() === value;
  return accepted() ||
    (await JobsDOMWait.until(accepted, {
      root: node.ownerDocument,
      timeout: 1200,
    }))
    ? node
    : null;
}
export async function writeChoice(
  node,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    attribute = null,
  } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (
    !JobsPageActions.live(canProceed) ||
    !node?.isConnected ||
    node.disabled ||
    node.getAttribute("aria-disabled") === "true"
  )
    return null;
  const accepted = () =>
    JobsPageActions.live(canProceed) &&
    node.isConnected &&
    (attribute ? node.getAttribute(attribute) === "true" : node.checked);
  if (!accepted() && !activateChoice(node)) return null;
  return accepted() ||
    (await JobsDOMWait.until(accepted, {
      root: node.ownerDocument,
      timeout: 1200,
    }))
    ? node
    : null;
}
export async function writeText(
  node,
  value,
  {
    blur = true,
    canProceed = /** @type {() => boolean} */ (() => true),
    change = true,
    keyboard = false,
    click = false,
    onWritten = /** @type {(node:Element)=>void} */ (() => {}),
    waitForRender = true,
    matchesValue = (actual, expected) => actual === expected,
    beforeBlur = null,
  } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (
    !node?.isConnected ||
    node.disabled ||
    node.readOnly ||
    value == null ||
    !JobsPageActions.live(canProceed)
  )
    return null;
  const view = node.ownerDocument.defaultView;
  // Focus can be unavailable or redirected by a closing popup. Workday's
  // textarea saves only on React onBlur (native focusout), not input/change.
  // Observe only events after the final value was written; an earlier blur
  // could only have committed the old value.
  let exited = false;
  const onExit = () => {
    exited = true;
  };
  node.addEventListener("focusout", onExit);
  try {
    if (
      !writeValue(node, value, {
        change,
        keyboard,
        click,
        onWritten: () => {
          onWritten(node);
          exited = false;
        },
      })
    )
      return null;
    // Input-only widgets observe their own response/commit below. A timer
    // here adds a background-throttled task without confirming any state.
    if (waitForRender || blur || beforeBlur) await JobsDOMWait.task(view);
    else await Promise.resolve();
    if (!node.isConnected || !JobsPageActions.live(canProceed)) return null;
    if (beforeBlur && !(await beforeBlur())) return null;
    if (blur) {
      if (node.ownerDocument.activeElement === node) node.blur();
      if (!exited && node.isConnected && JobsPageActions.live(canProceed)) {
        const relatedTarget = node.ownerDocument.activeElement;
        JobsPageActions.dispatch(
          node,
          new view.FocusEvent("blur", { composed: true, relatedTarget }),
        );
        JobsPageActions.dispatch(
          node,
          new view.FocusEvent("focusout", {
            bubbles: true,
            composed: true,
            relatedTarget,
          }),
        );
        JobsDiagnostics?.note(
          "auto_text_commit_fallback",
          node,
          "Native focusout absent after write",
        );
      }
    }
    if (waitForRender || blur) await JobsDOMWait.task(view);
    if (
      !node.isConnected ||
      !JobsPageActions.live(canProceed) ||
      !matchesValue(node.value, String(value))
    )
      return null;
    return node;
  } finally {
    node.removeEventListener("focusout", onExit);
  }
}
