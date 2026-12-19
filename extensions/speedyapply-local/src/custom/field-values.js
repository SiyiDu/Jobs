import { selectableOption } from "./option-catalog.js";
import { text, adjacentCaption, controlSelector } from "./field-context.js";
import { calendarDate } from "./calendar-date.js";
import { fileField } from "./file-field.js";
import { emailVerificationSelector } from "./email-verification.js";

// A select's "nothing chosen" entry that uses a sentinel value instead of an
// empty one (JazzHR "No answer" = 0, "-- Select --" = -1). Only the first
// option, only prompt wording: a real answer is never mistaken for it.
const placeholderWords =
  /^[-—–\s]*(?:no answer|none selected|not selected|select(?: one| an option)?|please (?:select|choose)(?: one| an option)?|choose(?: one| an option)?|make a selection)[\s.…]*[-—–\s]*$/i;
function placeholderOption(option) {
  return (
    option?.index === 0 &&
    ["0", "-1", "-999"].includes(option.value) &&
    placeholderWords.test(text(option.textContent || option.label))
  );
}
function dateValue(parts) {
  const values = parts.map((part) => text(part.value));
  if (values.every((value) => !value)) return "";
  const [month, day, year] = values;
  return (
    calendarDate(`${month}/${day}/${year}`)?.iso ||
    values.map((value) => value || "__").join("/")
  );
}

function controlKind(node, details, facts, parts, choice) {
  if (details?.type) return details.type;
  if (parts) return "date";
  if (choice?.multiple) return "select-multiple";
  if (choice?.exclusive) return "radio";
  if (choice?.yesno) return "yesno";
  if (facts?.type) return facts.type;
  if (node.matches("select")) return node.type;
  const role = node.getAttribute("role");
  if (role === "combobox") return "combobox";
  if (role === "radiogroup") return "custom-radio";
  if (role === "checkbox" && !node.matches("input")) return "custom-checkbox";
  return node.type || (node.isContentEditable ? "contenteditable" : "text");
}

// The component (if any) sees the real DOM before native fallbacks. A backing
// select, search input or date segment belongs to its canonical field.
export function readControl(node, owner, ctx, canonical, seen) {
  const { platform, visible } = ctx;
  const details = owner?.api.describe?.(node);
  const facts = details
    ? null
    : owner?.api.facts?.(node, ctx) ||
      platform.fileField?.(node, ctx) ||
      fileField(node, ctx);
  if (details?.disabled)
    for (const member of details.group || [])
      if (!canonical.has(member) || member === node) seen.add(member);
  if (
    seen.has(node) ||
    (!visible(node) && !(details || facts)?.visibleUpload) ||
    node.matches(":disabled") ||
    details?.disabled ||
    (node.readOnly && !details && !facts?.readonly) ||
    node.getAttribute("aria-disabled") === "true"
  )
    return null;
  if (
    node.matches(
      'input[type="hidden"],input[type="password"],input[type="submit"],input[type="button"],input[type="reset"],input[type="image"]',
    ) ||
    details?.group?.some((member) =>
      member.matches?.('input[type="password"]'),
    ) ||
    node.closest(emailVerificationSelector) ||
    platform.skip?.(node, ctx)
  )
    return null;
  const parts = details?.dateParts || platform.dateParts?.(node, ctx) || null;
  // One question formed by several inputs: an exclusive group uses radio
  // semantics, a multiple group checkbox-set semantics.
  const choice = details ? null : platform.choiceGroup?.(node, ctx) || null;
  // A matched container (fieldset, date wrapper, question block) is a
  // field only when something declares what it holds.
  if (!details && !facts && !parts && !choice && !node.matches(controlSelector))
    return null;
  const kind = controlKind(node, details, facts, parts, choice);
  if (
    !details &&
    kind === "custom-radio" &&
    Array.from(node.querySelectorAll('input[type="radio"]')).some(visible)
  )
    // Visible native inputs own the question. Hidden backing inputs
    // leave the visible ARIA group as its scanner/writer surface.
    return null;

  return readValue(node, kind, ctx, {
    owner,
    details,
    facts,
    parts,
    choice,
    canonical,
    seen,
  });
}

// Retain a locked selection for readback without offering disabled alternatives.
const availableChoice = (node) =>
  node.checked ||
  node.getAttribute("aria-checked") === "true" ||
  (!node.matches(":disabled") && node.getAttribute("aria-disabled") !== "true");
// Forms can reuse a name on another step. Restrict both the scanner and
// semantic label matching to the same group, tree, form and run scope.
export function nativeChoices(node, scope) {
  if (!node.matches('input[type="radio"],input[type="checkbox"]')) return [];
  const boundary = node.closest('fieldset,[role="radiogroup"],[role="group"]');
  const container =
    !node.name || node.type === "checkbox"
      ? boundary || (node.name ? scope : node.parentElement)
      : scope;
  if (!container) return [];
  return Array.from(
    container.querySelectorAll('input[type="radio"],input[type="checkbox"]'),
  ).filter(
    (other) =>
      other.type === node.type &&
      other.name === node.name &&
      other.form === node.form &&
      scope.contains(other),
  );
}
function radioField(node, choice, ctx) {
  const { root, platform, visible, id, labelled, question, titleSelector } =
    ctx;
  let group =
    choice?.group ||
    (node.name ? nativeChoices(node, root()).filter(visible) : []);
  if (!group.length) group = [node];
  const options = group.filter(availableChoice).map((other) => ({
    value: id(other),
    label: (labelled(other) || adjacentCaption(other)).slice(0, 500),
  }));
  const checked = group.find((other) => other.checked);
  const value = checked ? id(checked) : "";
  let label = choice?.question || question(node, true);
  if (platform.radioQuestion) label = platform.radioQuestion(node, label, ctx);
  // Native radio sets often use a div title instead of a legend.
  if (!label || label === labelled(node)) {
    const common =
      node.closest('fieldset,[role="radiogroup"]') ||
      node.parentElement?.parentElement;
    label = text(common?.querySelector(titleSelector)?.textContent || label);
  }
  const supported =
    options.length > 0 &&
    options.every((option) => option.label) &&
    new Set(options.map((option) => option.value)).size === options.length;
  return { group, options, value, label, supported };
}

function checkboxField(node, kind, ctx) {
  const { platform, labelled, titleSelector } = ctx;
  const value = (
    kind === "checkbox"
      ? node.checked
      : node.getAttribute("aria-checked") === "true"
  )
    ? true
    : "";
  const parent = node.closest(
    ["fieldset", '[role="group"]', platform.questionBox]
      .filter(Boolean)
      .join(","),
  );
  const heading = text(
    parent?.querySelector(titleSelector)?.textContent ||
      (parent && labelled(parent)),
  );
  const option = labelled(node) || text(node.textContent);
  // Each checkbox remains one boolean answer; never flatten a set into
  // an ambiguous string or reuse an option label under another question.
  let label =
    heading && option && heading !== option
      ? heading + " — " + option
      : heading || option;
  return { value, label };
}

function selectField(node, platform) {
  const unansweredOption = (option) =>
    platform.placeholder?.(option) || placeholderOption(option);
  // Some selects use a nonempty value for their unanswered placeholder.
  // Share the same interpretation with supplementation, review and readiness.
  const options = Array.from(node.options)
    .filter((option) => selectableOption(option) && !unansweredOption(option))
    .map((option) => ({
      value: option.value,
      label: text(option.label),
    }));
  const selected = Array.from(node.selectedOptions).filter(
    (option) => !unansweredOption(option),
  );
  const value = node.multiple
    ? selected.map((option) => option.value).filter(Boolean)
    : (selected[0]?.value ?? "");
  return { options, value };
}

function readValue(
  node,
  kind,
  ctx,
  { owner, details, facts, parts, choice, canonical, seen },
) {
  const { platform, visible, id, labelled, question } = ctx;
  let group = [node],
    options,
    value = /** @type {string | boolean | string[]} */ (""),
    supported = true,
    completionReadable = false,
    label;
  if (details) {
    group = [
      ...new Set([
        node,
        ...(details.group || []).filter(
          (member) => !canonical.has(member) || member === node,
        ),
      ]),
    ];
    value = details.value;
    label = details.question;
    supported = details.supported === true;
    completionReadable = details.readable === true;
    options = details.options;
  } else if (parts) {
    group = parts;
    value = dateValue(parts);
    label = question(node, true);
    supported = parts.every(
      (part) =>
        visible(part) &&
        !part.disabled &&
        !part.readOnly &&
        part.getAttribute("aria-disabled") !== "true",
    );
  } else if (choice?.multiple) {
    // The fieldset is the question; unchecked options are not unanswered questions.
    group = Array.from(node.querySelectorAll('input[type="checkbox"]')).filter(
      visible,
    );
    options = group
      .filter(availableChoice)
      .map((other) => ({ value: id(other), label: labelled(other) }));
    value = group.filter((other) => other.checked).map(id);
    label = choice.question || question(node, true);
    supported = options.length > 0 && options.every((option) => option.label);
  } else if (facts) {
    // A component that reads the committed value while the scanner keeps
    // the common label, required and validation interpretation.
    value = facts.value ?? "";
    supported = facts.supported === true;
    completionReadable = facts.readable === true;
    options = facts.options;
    if (facts.question) label = facts.question;
    if (facts.multiple) kind = "select-multiple";
  } else if (kind === "radio") {
    ({ group, options, value, label, supported } = radioField(
      node,
      choice,
      ctx,
    ));
  } else if (kind === "yesno") {
    group = Array.from(node.querySelectorAll("button[data-option]"));
    options = group.map((button) => ({
      value: button.dataset.option,
      label: text(button.textContent),
    }));
    value =
      group.find((button) => button.getAttribute("aria-pressed") === "true")
        ?.dataset.option ?? "";
    label = question(node, true);
    supported = options.length === 2;
  } else if (kind === "select-one" || kind === "select-multiple") {
    ({ options, value } = selectField(node, platform));
  } else if (kind === "checkbox" || kind === "custom-checkbox") {
    ({ value, label } = checkboxField(node, kind, ctx));
  } else if (kind === "file") {
    value = node.files?.length ? "[attached]" : "";
    supported = false;
    completionReadable = true;
  } else if (kind === "combobox") {
    value =
      node.getAttribute("aria-expanded") === "true" ? "" : node.value || "";
    supported = !!owner;
    // A visible control backed by a hidden native select reads the
    // committed selection, not its search input.
    const backed = platform.combobox?.(node, ctx);
    if (backed) {
      value = backed.value;
      backed.seen.forEach((item) => seen.add(item));
    }
  } else if (kind === "custom-radio") {
    group = Array.from(node.querySelectorAll('[role="radio"]')).filter(visible);
    options = group.filter(availableChoice).map((other) => ({
      value: id(other),
      label: labelled(other) || text(other.textContent),
    }));
    value = group.find(
      (other) => other.getAttribute("aria-checked") === "true",
    );
    value = value ? id(value) : "";
    label = question(node, true);
    supported = options.length > 0 && options.every((option) => option.label);
  } else if (node.getAttribute("contenteditable") === "true") {
    supported = false;
    value = text(node.textContent);
  } else {
    value = node.value ?? "";
    supported =
      node.matches("textarea,input") &&
      [
        "text",
        "textarea",
        "email",
        "tel",
        "url",
        "number",
        "date",
        "month",
        "search",
      ].includes(kind);
  }
  for (const member of group) seen.add(member);
  return {
    details,
    facts,
    parts,
    choice,
    owner,
    group,
    options,
    value,
    supported,
    completionReadable,
    label,
    kind,
  };
}

// Return only committed, readable answers. This also drives conditional questions.
export function fieldResponse(row) {
  const { node, raw, public: field } = row;
  if (
    !node.isConnected ||
    node.disabled ||
    (node.readOnly && !row.widget) ||
    field.invalid ||
    (field.conditional && field.conditional.active !== true) ||
    field.commitState === "unconfirmed" ||
    field.capabilities?.read === false ||
    !field.question ||
    field.question === "Unlabelled control"
  )
    return null;
  let answer;
  if (["radio", "yesno", "custom-radio", "select-one"].includes(field.type))
    answer = field.options?.find((option) => option.value === raw)?.label;
  else if (field.type === "select-multiple")
    answer =
      row.widget && Array.isArray(raw)
        ? raw.join("; ")
        : field.options
            ?.filter((option) => raw.includes(option.value))
            .map((option) => option.label)
            .join("; ");
  else if (["checkbox", "custom-checkbox"].includes(field.type)) {
    if (node.indeterminate || node.getAttribute("aria-checked") === "mixed")
      return null;
    answer = raw === true ? "Yes" : "No";
  } else if (field.type === "search-choice") answer = raw.join("; ");
  else if (field.type === "combobox") {
    if (node.getAttribute("aria-expanded") === "true") return null;
    answer = raw;
  } else if (
    !["file", "select-multiple", "contenteditable"].includes(field.type)
  )
    answer = raw;
  if (
    typeof answer !== "string" ||
    !answer.trim() ||
    (field.type === "select-one" && !raw)
  )
    return null;
  return { question: field.question, response: answer.trim() };
}
