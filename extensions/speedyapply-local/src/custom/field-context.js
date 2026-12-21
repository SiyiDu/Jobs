import { controlVisibility } from "./control-visibility.js";

export const text = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

export const normalizedText = (value) =>
  text(value).normalize("NFKC").toLowerCase();

// A field keeps its identity across the adapter, answer resolver and
// diagnostics readers, even when those readers scan different form scopes.
const documentIdentities = new WeakMap();
// What the common scanner reads by itself. Anything else a platform or
// component must declare (a question group, date wrapper or custom widget).
export const controlSelector =
  'input,textarea,select,button[aria-haspopup="listbox"],[role="combobox"],[role="radiogroup"],[role="checkbox"],[contenteditable="true"]';
// A choice input's caption when its own label is missing: the text right
// after it (Phenom: <input value="code-2"><span>No, I do not have a disability</span>).
export const adjacentCaption = (input) =>
  input.nextElementSibling?.matches("span")
    ? text(input.nextElementSibling.textContent)
    : "";
export const caption = (input) =>
  text(
    input.labels?.[0]?.textContent ||
      (input.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .map((id) => input.ownerDocument.getElementById(id)?.textContent || "")
        .join(" ")
        .trim() ||
      input.getAttribute("aria-label") ||
      input.closest("label")?.textContent ||
      "",
  ) || adjacentCaption(input);

export function createFieldContext(doc, root, platform, response) {
  const boxSelector = ["fieldset", '[role="radiogroup"]', platform.questionBox]
    .filter(Boolean)
    .join(",");
  const titleSelector = ["legend", platform.questionTitle]
    .filter(Boolean)
    .join(",");
  if (!documentIdentities.has(doc))
    documentIdentities.set(doc, { ids: new WeakMap(), counter: 0 });
  const identity = documentIdentities.get(doc);
  const id = (node) => {
    if (!identity.ids.has(node))
      identity.ids.set(node, "field-" + ++identity.counter);
    return identity.ids.get(node);
  };
  const { visible, rendered } = controlVisibility(doc);
  function textOnly(node) {
    if (!node) return "";
    const copy = node.cloneNode(true);
    copy
      .querySelectorAll?.(
        'input,textarea,select,[contenteditable]:not([contenteditable="false" i]),script,style',
      )
      .forEach((child) => child.remove());
    return text(copy.textContent);
  }
  const linkedText = (node) =>
    text(
      (node.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .filter(Boolean)
        .map((i) => textOnly(doc.getElementById(i)))
        .join(" "),
    );
  const ctx = {
    doc,
    platform,
    id,
    boxSelector,
    titleSelector,
    rendered,
    root,
    text,
    textOnly,
    visible,
    linkedText,
    labelled,
    question,
    response,
  };
  function labelled(node) {
    const own = platform.label?.(node, ctx);
    if (own !== undefined) return own;
    return (
      linkedText(node) ||
      text(
        node.getAttribute("aria-label") ||
          Array.from(node.labels || [])
            .map(textOnly)
            .join(" "),
      )
    );
  }
  // A radio group can be wrapped separately from its visible prompt.
  // Only read the paired title within that field, never a neighboring input.
  function adjacentRadioTitle(box) {
    if (!box?.matches('[role="radiogroup"]')) return "";
    const scope = root();
    let branch = box;
    while (
      branch !== scope &&
      branch.matches(":only-child") &&
      branch.parentElement?.matches("div")
    )
      branch = branch.parentElement;
    const title = branch.previousElementSibling;
    if (
      branch === scope ||
      !branch.parentElement?.matches("div") ||
      branch.parentElement.childElementCount !== 2 ||
      !title?.matches("div,span,p,label:not([for]),h1,h2,h3,h4,h5,h6") ||
      !visible(title)
    )
      return "";
    const controls =
      controlSelector +
      ',button,a[href],label[for],[role="alert"],[role="status"]';
    return title.matches(controls) || title.querySelector(controls)
      ? ""
      : textOnly(title);
  }
  function question(node, grouped = false) {
    const own = platform.question?.(node, grouped, ctx);
    if (own !== undefined) return own;
    // Gusto labels the answer wrapper. Nested labels name individual options.
    if (
      node.id?.startsWith("job_applicant_custom_form_") &&
      (node.type === "radio" || (node.type === "text" && !node.placeholder))
    ) {
      const wrapper = node.closest("#job-applicant-form label + div");
      const prompt = text(wrapper?.previousElementSibling?.textContent);
      if (prompt) return prompt.slice(0, 700);
    }
    const box = node.closest(boxSelector);
    const title = box?.querySelector(titleSelector);
    const immediate = platform.questionTitle
      ? node.parentElement?.querySelector(":scope > " + platform.questionTitle)
      : null;
    return text(
      (grouped &&
        (title?.textContent ||
          (box && labelled(box)) ||
          adjacentRadioTitle(box))) ||
        labelled(node) ||
        immediate?.textContent ||
        title?.textContent ||
        platform.fallbackLabel?.(node) ||
        node.getAttribute("placeholder"),
    ).slice(0, 700);
  }

  return ctx;
}
