// Static instructions belong to the question, never to the whole page or to
// another field's answer. Keep this read-only context identical in both passes.
export const FIELD_DESCRIPTION_LIMIT = 20000;
// Some forms temporarily replace instructions with a bare progress message.
// Retain the instructions only for controls that actually saw this same node.
const sharedInstructionsByControl = new WeakMap();
const visibleHelpByPicker = new WeakMap();
const progressOnly =
  /^(?:loading(?: complete)?|saving|saved|[0-9]+\s*(?:of|\/)\s*[0-9]+\s+(?:complete|completed))[.!…]*$/i;

function sharedInstruction(control, source, text) {
  let previous = sharedInstructionsByControl.get(control);
  if (progressOnly.test(text)) return previous?.get(source) || "";
  if (!previous)
    sharedInstructionsByControl.set(control, (previous = new WeakMap()));
  previous.set(source, text);
  return text;
}

export function fieldDescription(
  node,
  group,
  scope,
  platform,
  visible,
  rendered,
) {
  const boxes = [
    "fieldset",
    '[role="group"]',
    '[role="radiogroup"]',
    platform.descriptionBox,
    platform.questionBox,
  ]
    .filter(Boolean)
    .join(",");
  const controls =
    'input:not([type="hidden"]),textarea,select,[contenteditable],' +
    '[role="textbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="listbox"]';
  const omitted = [
    "input,textarea,select,[contenteditable],script,style,template," +
      'button,[role="button"],[role="option"],[role="textbox"],[role="combobox"],[role="listbox"],' +
      '[role="alert"],[data-jobs-diagnostics],[data-jobs-review]',
    platform.errorSelector,
  ]
    .filter(Boolean)
    .join(",");
  const members = [node, ...(group || [])];
  const picker = members.find((member) =>
    member.matches('[role="combobox"],[aria-haspopup="listbox"]'),
  );
  let seenHelp = picker && visibleHelpByPicker.get(picker);
  if (picker && !seenHelp)
    visibleHelpByPicker.set(picker, (seenHelp = new WeakSet()));
  const open =
    picker &&
    (picker.getAttribute("aria-expanded") === "true" ||
      members.some(
        (member) => member.matches('[role="listbox"]') && visible(member),
      ));
  const errors = new Set(
    members.flatMap((member) =>
      (member.getAttribute("aria-errormessage") || "")
        .split(/\s+/)
        .map((id) => member.getRootNode().getElementById?.(id))
        .filter(Boolean),
    ),
  );
  const owns = (element) =>
    members.some((member) => member === element || member.contains(element));
  const parts = [];
  const references = new Set();
  function read(element, explicit = false) {
    if (
      !element ||
      errors.has(element) ||
      element.matches(omitted) ||
      ([...element.classList].some((name) => name.endsWith("__placeholder")) &&
        members.some((member) => member.getAttribute("role") === "combobox")) ||
      (!explicit &&
        !visible(element) &&
        !(open && seenHelp.has(element) && rendered(element)))
    )
      return "";
    // Open listboxes can aria-hide surrounding instructions that remain on screen.
    // Read their current text only from elements previously visible to this picker.
    if (!explicit) seenHelp?.add(element);
    return [...element.childNodes]
      .map((child) => {
        if (child.nodeType === 3) return child.textContent;
        if (child.nodeType !== 1) return "";
        if (!explicit && child.matches("label,legend")) return "";
        return read(child, explicit);
      })
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  function describedBy(element) {
    const tree = element.getRootNode();
    for (const id of (element.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter(Boolean)) {
      const target = tree.getElementById?.(id);
      if (target && !references.has(target)) {
        references.add(target);
        parts.push(read(target, true));
      }
    }
    parts.push(element.getAttribute("aria-description") || "");
  }
  members.forEach(describedBy);
  let owner = null;
  for (
    let box = node.closest(boxes);
    box && scope.contains(box);
    box = box.parentElement?.closest(boxes)
  ) {
    if (
      box.matches('form,[role="form"]') ||
      [...box.querySelectorAll(controls)].some((control) => !owns(control))
    )
      break;
    owner = box;
    describedBy(box);
  }
  if (owner) parts.push(read(owner));
  const related = platform.relatedDescription?.(node);
  const relatedText = related && scope.contains(related) ? read(related) : "";
  if (relatedText) parts.push(relatedText);
  // Introductory prose at a semantic section/form boundary qualifies all of
  // its fields. Stop at the first control: later help belongs to its question.
  const shared = [];
  for (
    let parent = node.parentElement;
    parent && scope.contains(parent);
    parent = parent.parentElement
  ) {
    if (!parent.matches('form,fieldset,section,[role="form"],[role="group"]'))
      continue;
    for (const child of parent.children) {
      if (
        child.matches(controls) ||
        child.contains(node) ||
        child.querySelector(controls)
      )
        break;
      if (
        child.matches('p,[role="note"]') &&
        !child.closest('[aria-live],[role="status"]')
      ) {
        // Explicit help belongs to its declared control, wherever it is rendered.
        if (
          child.id &&
          [...scope.querySelectorAll("[aria-describedby]")].some((el) =>
            (el.getAttribute("aria-describedby") || "")
              .split(/\s+/)
              .includes(child.id),
          )
        )
          continue;
        shared.push(sharedInstruction(node, child, read(child)));
      }
    }
  }
  // A referenced help node may also be inside the owning fieldset.
  const description = joinDescriptions(parts);
  const sharedDescription = joinDescriptions(shared);
  if (
    joinDescriptions([description, sharedDescription]).length >
    FIELD_DESCRIPTION_LIMIT
  )
    return {
      description: "",
      sharedDescription: "",
      descriptionIncomplete: true,
    };
  return {
    description,
    sharedDescription,
    // Only show a linked prompt, not the entire fieldset or section context.
    ...(platform.showRelatedDescription && relatedText
      ? { reviewDescription: relatedText }
      : {}),
  };
}

function joinDescriptions(parts) {
  const unique = [...new Set(parts.filter(Boolean))];
  return unique
    .filter(
      (part) => !unique.some((other) => other !== part && other.includes(part)),
    )
    .join("\n");
}

// Shared instructions qualify an answer; only directly owned help describes
// the widget itself (numeric semantics, accessible text, and captured fixtures).
export function answerDescription(row) {
  return joinDescriptions([
    row.description,
    row.integer ? "This input accepts a whole number only." : "",
    row.sharedDescription,
  ]);
}

export function answerContextForRow(row) {
  const raw = answerDescription(row);
  const withType =
    row.public.type === "url"
      ? [raw, "This input accepts one absolute URL as its entire value."]
          .filter(Boolean)
          .join("\n")
      : raw;
  const description =
    withType.length <= FIELD_DESCRIPTION_LIMIT ? withType : raw;
  return {
    ...(description ? { description } : {}),
    ...(row.public.section ? { section: row.public.section } : {}),
  };
}

// Both an outstanding automatic answer and a restored explanation depend on these.
export function requirementParts(row) {
  return [
    row.public.section || "",
    answerDescription(row),
    !!row.descriptionIncomplete,
  ];
}
