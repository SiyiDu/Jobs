import { selectableOption } from "./option-catalog.js";
import { controlNote } from "./control-observations.js";
import { activateChoice } from "./choice-activation.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
import { oracleHost } from "./oracle-site.js";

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
  node.focus({
    preventScroll: oracleHost(node.ownerDocument.location?.hostname || ""),
  });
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
  if (
    !node?.isConnected ||
    !node.matches("select:enabled") ||
    node.getAttribute("aria-disabled") === "true" ||
    !Array.isArray(values) ||
    (!node.multiple && values.length !== 1) ||
    new Set(values).size !== values.length
  )
    return null;
  // Repeated equal value/label pairs represent one choice. Select just one
  // live entry per requested value and validate all of them before mutation.
  const options = [...node.options],
    requested = new Set(values),
    chosen = new Map();
  for (const option of options) {
    if (!requested.has(option.value) || !selectableOption(option)) continue;
    const previous = chosen.get(option.value);
    if (!previous) chosen.set(option.value, option);
    else if (previous.label.trim() !== option.label.trim()) return null;
  }
  if (chosen.size !== requested.size) return null;
  for (const option of options)
    option.selected = chosen.get(option.value) === option;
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
export const checkboxChecked = (node) =>
  node.matches("input")
    ? node.checked
    : node.getAttribute("aria-checked") === "true";

export async function writeChecked(
  node,
  value,
  { canProceed = /** @type {() => boolean} */ (() => true) } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (
    !JobsPageActions.live(canProceed) ||
    !node?.isConnected ||
    node.matches(":disabled") ||
    node.getAttribute("aria-disabled") === "true"
  )
    return null;
  const checked = () => checkboxChecked(node);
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
    scope = undefined,
  } = {},
) {
  canProceed = JobsPageActions.guard(canProceed);
  if (
    !JobsPageActions.live(canProceed) ||
    !node?.isConnected ||
    node.matches(":disabled") ||
    node.getAttribute("aria-disabled") === "true"
  )
    return null;
  const accepted = () =>
    JobsPageActions.live(canProceed) &&
    node.isConnected &&
    (attribute ? node.getAttribute(attribute) === "true" : node.checked);
  // Selecting a native radio also unchecks its named peer, even outside
  // the section currently being filled. Do not change that other answer.
  if (
    scope &&
    node.name &&
    node.matches('input[type="radio"]') &&
    !node.checked &&
    [
      ...node.getRootNode().querySelectorAll('input[type="radio"]:checked'),
    ].some(
      (other) =>
        other.name === node.name &&
        other.form === node.form &&
        !scope.contains(other),
    )
  )
    return null;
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
        controlNote(
          "auto_text_commit_fallback",
          node,
          "Native focusout absent after write",
        );
      }
    }
    if (waitForRender || blur) await JobsDOMWait.task(view);
    // CX publishes validation on a later task than the text or phone mask.
    // Let the same row settle before the caller decides to roll back a write.
    if (
      blur &&
      oracleHost(node.ownerDocument.location?.hostname || "") &&
      node.matches(
        "input.input-row__control:not([role=combobox]),textarea.input-row__control,input.phone-row__input",
      )
    ) {
      const row = node.closest(".input-row");
      const pending = () =>
        node.getAttribute("aria-invalid") === "true" ||
        row?.classList.contains("input-row--invalid");
      if (row && pending()) {
        await JobsDOMWait.until(
          () =>
            !JobsPageActions.live(canProceed) ||
            !node.isConnected ||
            !row.contains(node) ||
            !matchesValue(node.value, String(value)) ||
            !pending(),
          { root: row, timeout: 1800, interval: 100 },
        );
      }
    }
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
