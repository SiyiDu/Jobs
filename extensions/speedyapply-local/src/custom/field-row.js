import { text } from "./field-context.js";
import { nativeValidationError } from "./completion-issues.js";
import { normalizeOptions } from "./option-catalog.js";
import { calendarDate } from "./calendar-date.js";
import { fieldSemantics } from "./field-input-type.js";
import { letterLabel } from "./application-documents.js";
const freeTextKinds = new Set([
  "text",
  "textarea",
  "contenteditable",
  "email",
  "tel",
  "url",
  "number",
  "search",
]);
const empty = (value) =>
  value === "" || value == null || (Array.isArray(value) && !value.length);
// Some ATSs mark a required question only with a class on its title
// (Ashby `_required_…`), without aria-required on the control itself.
function markedRequired(node, siteTitle, label, caption) {
  const star = /\*\s*$/;
  if (
    star.test(label) ||
    star.test(caption) ||
    star.test(siteTitle?.textContent)
  )
    return true;
  const doc = node.ownerDocument;
  const titles = [
    ...(node.labels || []),
    ...(node.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => doc.getElementById(id)),
    siteTitle,
  ].filter(Boolean);
  return titles.some((title) => {
    const names = String(title.className || "");
    return (
      /(?:^|[\s_-])required(?:[\s_-]|$)/i.test(names) &&
      !/optional|not-required/i.test(names)
    );
  });
}

function fieldRequirement(node, field, label, siteState, ctx) {
  const { platform, labelled } = ctx;
  const { details, facts, kind, group } = field;
  // Ashby marks mandatory questions on their own titles. An unmarked
  // title also settles optionality for widgets without aria-required.
  const siteTitle = platform.requiredTitle?.(node);
  const required =
    siteState?.requiredKnown === true
      ? siteState.required
      : siteState?.required === true ||
        (details?.requiredKnown === true
          ? details.required === true
          : details?.required === true ||
            facts?.required === true ||
            node.getAttribute("aria-required") === "true" ||
            node.closest('[role="radiogroup"][aria-required="true"]') != null ||
            group.some(
              (other) =>
                other.required ||
                other.getAttribute("aria-required") === "true",
            ) ||
            (["file", "text", "textarea"].includes(kind) &&
              /(?:\brequired\b|必填)/i.test(label) &&
              !/(?:not required|非必填)/i.test(label) &&
              (letterLabel(label) || kind === "file")) ||
            markedRequired(node, siteTitle, label, labelled(node)) ||
            !!platform.required?.(node, ctx));
  return { siteTitle, required };
}
function invalidField(node, field, siteState, options) {
  const { details, facts, value, group, parts, choice } = field;
  const conflictingYesNo =
    choice?.singleYesNo &&
    Array.isArray(value) &&
    value.length > 1 &&
    options.length === 2 &&
    options.every((option) => /^(yes|no)$/i.test(option.label));
  return (
    siteState?.invalid === true ||
    (details
      ? details.invalid === true
      : facts?.invalid === true ||
        !!conflictingYesNo ||
        !!(parts && value && !calendarDate(value)) ||
        (siteState?.ignoreOwnAriaInvalid ? node.parentElement : node)?.closest(
          '[aria-invalid="true"]',
        ) != null ||
        group.some(
          (other) =>
            (siteState?.ignoreOwnAriaInvalid !== true &&
              other.getAttribute("aria-invalid") === "true") ||
            nativeValidationError(
              other,
              empty(value) ||
                (choice?.requiredAsGroup &&
                  Array.isArray(value) &&
                  value.length > 0),
            ),
        ))
  );
}
export function fieldRow(node, field, ctx, scope, sectionLabel, identityScope) {
  const { platform, visible, rendered, id } = ctx;
  const {
    details,
    owner,
    facts,
    group,
    kind,
    value,
    completionReadable,
    parts,
  } = field;
  let { label, options, supported } = field;

  const siteState = platform.fieldState?.(node, ctx);
  label ||= siteState?.question || ctx.question(node);
  if (platform.cleanLabel) label = platform.cleanLabel(label);
  const normalizedOptions = normalizeOptions(options);
  options = normalizedOptions.options;
  supported = supported && normalizedOptions.supported;
  // Editable comboboxes can expose typed text through a nested input.
  const readsFreeText =
    freeTextKinds.has(kind) ||
    (kind === "combobox" &&
      group.some((member) =>
        member.matches('input:read-write, textarea:read-write, [contenteditable="true"]'),
      ));
  if (
    readsFreeText &&
    /password|passcode|one.?time|verification code|social security|\bssn\b|credit card/i.test(
      label + " " + node.name + " " + node.autocomplete,
    )
  )
    return null;
  // Writable: the control can be operated (an adapter that knows it by id may write it).
  // Supported: the question is also known, so rules, AI and remote review may answer it.
  const writable = details
    ? (details.writable ?? details.supported) === true
    : supported;
  if (!label) supported = false;

  const { siteTitle, required } = fieldRequirement(
    node,
    field,
    label,
    siteState,
    ctx,
  );
  const invalid = invalidField(node, field, siteState, options);
  // Declared optional blanks are not missing answers: a rule may fill
  // them, but they never trigger supplemental AI.
  const readable = details
    ? completionReadable
    : completionReadable || writable || !!owner;
  const requiredKnown =
    required ||
    typeof siteState?.required === "boolean" ||
    (details
      ? details.requiredKnown === true || !!siteTitle
      : readable ||
        node.matches("input,textarea,select") ||
        node.hasAttribute("aria-required"));
  const skipSupplement =
    (platform.optionalSupplement === false ||
      siteState?.optionalSupplement === false ||
      facts?.optionalSupplement === false) &&
    requiredKnown &&
    !required &&
    !invalid;
  const optionalSurvey = !!platform.optionalSurvey?.(node, ctx);
  // Which education entry a field belongs to is page structure (its
  // section); the rule layer uses it to pick that entry's facts.
  const educationIndex =
    details?.educationIndex ??
    facts?.educationIndex ??
    platform.educationIndex?.(node);
  const description = fieldSemantics(
    node,
    kind,
    label,
    group,
    scope,
    platform,
    visible,
    rendered,
    sectionLabel,
  );
  const descriptor = {
    id: id(node),
    question: label || "Unlabelled control",
    section: description.section,
    type: description.inputType,
    required,
    filled: !empty(value),
    invalid,
    supported,
    completion: "",
    ...(node.dataset?.jobsTopic ? { topicHint: node.dataset.jobsTopic } : {}),
    ...(optionalSurvey ? { optionalSurvey: true } : {}),
    ...(Number.isInteger(educationIndex) ? { educationIndex } : {}),
    requiredKnown,
    component:
      details?.component || (parts ? "segmented-date" : owner?.name || kind),
    ...((details || facts)?.commitState === "unconfirmed"
      ? { commitState: "unconfirmed" }
      : {}),
    capabilities: {
      read: readable,
      write: supported,
      options: !!options || !!owner,
    },
    completionReadable: readable,
    ...(skipSupplement ? { supplement: false } : {}),
    ...(options ? { options } : {}),
  };
  descriptor.completion = completion(descriptor);
  return {
    node,
    group,
    ...description,
    // Repeated entries are separate fields even when one editor closes
    // before the next opens. A replacement inside the same entry follows.
    identityScope: identityScope ? id(identityScope) : "",
    ...(details?.answerContext ? { answerContext: details.answerContext } : {}),
    ...(details?.dependsOn?.length ? { dependsOn: details.dependsOn } : {}),
    ...(parts ? { dateParts: parts } : {}),
    // The scanner already resolved the owner and any readonly display.
    // Readback uses that snapshot even if a popup closed after the scan.
    ...(owner ? { widget: owner.name } : {}),
    raw: value,
    writable,
    public: descriptor,
  };
}
// Reading a committed complex control and knowing how to write it are
// separate capabilities. All navigation checks share this distinction.
export function completion(field) {
  if (field.invalid) return "invalid";
  if (field.commitState === "unconfirmed") return "unconfirmed";
  if (field.required && !field.filled) return "required-empty";
  // Requiredness only matters for blanks. Keep ambiguous display text
  // from unsupported widgets out of the confirmed-answer path.
  if (field.requiredKnown === false && (!field.filled || !field.supported))
    return "unknown-requiredness";
  if (!field.required && !field.filled) return "optional-empty";
  if (field.capabilities?.read === false) return "unreadable";
  if (
    field.completionReadable ||
    field.supported ||
    ["file", "search-choice"].includes(field.type)
  )
    return "filled";
  return "unreadable";
}
export const complete = (field) =>
  ["filled", "optional-empty"].includes(completion(field));
// An uncertain read is still diagnostic evidence, not a required answer.
// Declared optional controls only hold navigation for actual validation.
export const blocksCompletion = (field) =>
  !complete(field) &&
  (field.invalid || field.required || field.requiredKnown === false);
export const needsAnswer = (field) =>
  (field.required === true || field.optionalSurvey === true) &&
  !field.filled &&
  !field.dependencyBlocked &&
  field.commitState !== "unconfirmed" &&
  field.supported &&
  field.supplement !== false;
// Apply form-wide errors and dependency state after all canonical rows exist.
export function annotateCompletion(rows, ctx, titles) {
  const { platform } = ctx;
  const title = (value) =>
    text(value)
      .replace(/\s*\*\s*$/, "")
      .toLowerCase();
  for (const target of titles) {
    const matches = rows.filter(
      (row) => title(row.public.question) === title(target),
    );
    if (matches.length === 1) {
      matches[0].public.invalid = true;
      matches[0].public.completion = completion(matches[0].public);
    }
  }
  for (const row of rows)
    if (row.dependsOn) {
      const parents = row.dependsOn.map((node) =>
        rows.find((candidate) => candidate.node === node),
      );
      row.public.dependsOn = parents
        .filter(Boolean)
        .map((parent) => parent.public.id);
      row.public.dependencyBlocked = parents.some(
        (parent) =>
          !parent || !parent.public.filled || !complete(parent.public),
      );
    }
  platform.conditions?.(rows, ctx);
  return rows;
}
