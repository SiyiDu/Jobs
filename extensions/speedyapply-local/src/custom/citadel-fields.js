import { text } from "./field-context.js";
import { visibleInTree } from "./control-visibility.js";
import { selectableOption } from "./option-catalog.js";
import { writeSelect } from "./control-writes.js";
import { waitWhileCurrent } from "./dom-wait.js";
import { JobsPageActions } from "./page-actions.js";
import { citadelPosting } from "./citadel-site.js";

const form = "form[data-job-application-form]";
const field = "[data-form-field]";
const title = ":scope > label[data-form-field-label]";
const checkGroup = `${field} > [role="group"][aria-label]`;
const checkbox = "button[data-form-field-checkbox][role=checkbox]";
const heading = (node) => {
  const owner = node.closest('[role="group"],[role="radiogroup"]') || node;
  return owner.closest(field)?.querySelector(title);
};

export const citadelFieldFeatures = {
  questionBox: field,
  questionTitle: "label[data-form-field-label]",
  requiredTitle: heading,
  radioQuestion: (node, label, ctx) => ctx.textOnly(heading(node)) || label,
  fieldState(node) {
    const label = heading(node);
    return label ? { required: /\*\s*$/.test(label.textContent) } : undefined;
  },
  cleanLabel: (label) => label.replace(/\s*\*\s*$/, ""),
  optionalSupplement: false,
  selectors: checkGroup,
  choiceGroup(node, ctx) {
    if (!node.matches(checkGroup)) return null;
    const group = [...node.querySelectorAll(checkbox)];
    return group.length > 1
      ? {
          multiple: true,
          requiredAsGroup: true,
          group,
          question: ctx.labelled(node),
        }
      : null;
  },
};

// Radix renders a native select for browser autofill. A value is committed
// only once the visible trigger reflects the corresponding selected option.
function backing(node) {
  const select = node.nextElementSibling;
  return node.matches('button[role="combobox"][data-dropdown-trigger]') &&
    node.parentElement?.matches("[data-dropdown-mode-wrapper]") &&
    node.closest(form) &&
    citadelPosting.test(node.ownerDocument.URL) &&
    select?.matches('select[aria-hidden="true"][tabindex="-1"]:not([multiple])')
    ? /** @type {HTMLSelectElement} */ (select)
    : null;
}

const caption = (node) =>
  text(node.querySelector("[data-dropdown-value]")?.textContent);
const options = (select) =>
  [...select.options].filter(
    (option) => option.value && selectableOption(option),
  );
function value(node, select = backing(node)) {
  const label = text(select?.selectedOptions[0]?.label);
  return select?.value && label === caption(node) ? label : "";
}
function describe(node) {
  const select = backing(node);
  if (!select) return null;
  const question = text(heading(node)?.textContent);
  const current = value(node, select);
  return {
    type: "combobox",
    question,
    group: [node, select],
    options: options(select).map((option) => ({
      label: text(option.label),
      value: option.value,
    })),
    value: current,
    commitState: select.value && !current ? "unconfirmed" : undefined,
    readable: true,
    supported: !!question,
    disabled: select.disabled,
  };
}
async function chooseFrom(
  node,
  choose,
  { canProceed = () => true, replace = false } = {},
) {
  const select = backing(node);
  const current = () =>
    JobsPageActions.live(canProceed) &&
    visibleInTree(node) &&
    !node.disabled &&
    backing(node) === select;
  if (!select || !current() || (!replace && select.value)) return null;
  const choices = options(select);
  const picked = choose(choices.map((option) => text(option.label)));
  const matches = choices.filter((option) => text(option.label) === picked);
  if (matches.length !== 1 || !current()) return null;
  const target = matches[0];
  if (!writeSelect(select, [target.value], { input: false })) return null;
  return (await waitWhileCurrent(
    node.ownerDocument,
    () => select.value === target.value && value(node, select) === picked,
    current,
    1500,
  ))
    ? node
    : null;
}

export const JobsCitadelDropdown = Object.freeze({
  isControl: (node) => !!backing(node),
  describe,
  value,
  chooseFrom,
});
