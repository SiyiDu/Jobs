import { fieldDescription } from "./field-description.js";
const choiceTypes = Object.freeze([
  "radio",
  "yesno",
  "custom-radio",
  "select-one",
  "select-multiple",
  "combobox",
  "search-choice",
]);
export const isChoiceType = (type) => choiceTypes.includes(type);

// Keep numeric meaning separate from the native input type and its current value.
export function fieldInputType(type = "text", context = {}) {
  if (!["text", "textarea"].includes(type)) return type;
  if (context.options?.length) return type;
  if (context.role === "spinbutton") return "number";
  const pattern = String(context.pattern || "")
    .replace(/\\d|\[0-9\]/g, "D")
    .replace(/\\\.|\[\.\]/g, "P");
  // Recognize a numeric grammar, not arbitrary numeric-looking strings such
  // as postal-code patterns with internal hyphens. Never execute the site's regex.
  const digits = "D(?:[+*]|\\{\\d+(?:,\\d*)?\\})?";
  const decimal = `(?:P${digits}|\\((?:\\?:)?P${digits}\\)\\?)?`;
  const numberPattern = new RegExp(
    `^\\^?(?:-\\?|\\[[+-]{1,2}\\]\\?)?${digits}${decimal}\\$?$`,
  );
  if (numberPattern.test(pattern)) return "number";
  const instructions = [
    context.question,
    context.description,
    context.validation,
  ]
    .filter(Boolean)
    .join("\n")
    .normalize("NFKC")
    .toLowerCase();
  // A requested share differs from a yes/no question quoting a threshold.
  if (
    /^\s*(?:(?:what|which) percent(?:age)?|how (?:much|many) percent)\b/i.test(
      String(context.question || "").normalize("NFKC"),
    ) ||
    /\b(?:input|value|answer) (?:should|must) be numeric\b/.test(instructions)
  )
    return "number";
  const numeric =
    /\b(?:(?:numbers?|digits?|numeric(?:al)?(?: (?:amounts?|answers?|values?))?)[ -]+only|only (?:numbers?|digits?|numeric(?:al)?(?: (?:amounts?|answers?|values?))?)|(?:enter|provide|must be) (?:a |an )?(?:valid )?(?:number|integer|numeric(?:al)? (?:amount|answer|value))|numeric(?:al)? (?:amount|answer|value)|dollar amount|whole number)\b/g;
  for (const match of instructions.matchAll(numeric)) {
    const before = instructions.slice(
      Math.max(0, match.index - 40),
      match.index,
    );
    const after = instructions.slice(match.index + match[0].length);
    if (
      /\b(?:not|no|and|or)\s*$/.test(before) ||
      /\b(?:do not|don't|must not)\s+(?:enter|use|provide)\s*$/.test(before) ||
      /^\s+(?:and|or|of)\b/.test(after)
    )
      continue;
    return "number";
  }
  return type;
}

const observed = new WeakMap();
// A server validation message may be the first declaration of numeric meaning.
// Retain that meaning for this control/question after its error disappears.
function controlInputType(
  node,
  type,
  question,
  description,
  scope,
  platform,
  visible,
) {
  if (!["text", "textarea"].includes(type)) return type;
  const role = node.getAttribute("role") || "";
  const pattern = node.getAttribute("pattern") || "";
  const key = JSON.stringify([type, question, description, role, pattern]);
  if (observed.get(node) === key) return "number";
  const messages = [node.validationMessage || ""];
  const tree = node.getRootNode();
  for (const id of [
    node.getAttribute("aria-errormessage"),
    node.getAttribute("aria-describedby"),
  ]
    .filter(Boolean)
    .join(" ")
    .split(/\s+/)) {
    const error = tree.getElementById?.(id);
    if (error) messages.push(error.textContent || "");
  }
  const controls =
    'input:not([type="hidden"]),textarea,select,[contenteditable],[role="textbox"],[role="combobox"]';
  const errors = ['[role="alert"]', ".error-message", platform.errorSelector]
    .filter(Boolean)
    .join(",");
  for (
    let box = node.parentElement;
    box && scope.contains(box);
    box = box.parentElement
  ) {
    if (
      box.matches('form,[role="form"]') ||
      [...box.querySelectorAll(controls)].some((other) => other !== node)
    )
      break;
    for (const error of box.querySelectorAll(errors)) {
      if (!visible(error)) continue;
      const copy = error.cloneNode(true);
      copy
        .querySelectorAll(controls + ",script,style")
        .forEach((child) => child.remove());
      messages.push(copy.textContent || "");
    }
  }
  const result = fieldInputType(type, {
    question,
    description,
    role,
    pattern,
    validation: messages.join("\n"),
  });
  if (result === "number") observed.set(node, key);
  return result;
}

export function fieldSemantics(
  node,
  type,
  question,
  group,
  scope,
  platform,
  visible,
  rendered,
  sectionLabel,
) {
  const description = fieldDescription(
    node,
    group,
    scope,
    platform,
    visible,
    rendered,
  );
  const section =
    sectionLabel ||
    node
      .closest('section[aria-label],[role="region"][aria-label]')
      ?.getAttribute("aria-label")
      ?.trim() ||
    "";
  if (section)
    description.description =
      `Section: ${section}\n${description.description || ""}`.trim();
  const declaredType = platform.inputType?.(node, question) || type;
  const integer = declaredType === "integer";
  return {
    ...description,
    section,
    ...(integer ? { integer } : {}),
    inputType: controlInputType(
      node,
      integer ? "number" : declaredType,
      question,
      description.description,
      scope,
      platform,
      visible,
    ),
  };
}
