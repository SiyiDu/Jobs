// Employers can render the Greenhouse form in their own document.
const nativeForm =
  'form.job_application_form[action="/bin/greenhouse/submitForm"]';
const typeaheadForm =
  'form.gh-apply-form:has(input#gh-first_name[name="first_name"]):has(input[name="email"]):has(button[type="submit"])';
export const greenhouseHostedRoot = `${nativeForm},${typeaheadForm}`;
export const greenhouseHostedSubmit = [
  `${nativeForm} .submit_button_container button[type="submit"]`,
  `${typeaheadForm} button[type="submit"]`,
].join(",");

// A posting hint lets the worker look in the top document. The form's
// structure, rather than this query parameter, grants the Greenhouse route.
export function greenhouseCareerPostingHint(url) {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  const ids = page.searchParams.getAll("gh_jid");
  return (
    page.protocol === "https:" &&
    !page.username &&
    !page.password &&
    !/(^|\.)greenhouse\.io$/.test(page.hostname) &&
    ids.length === 1 &&
    /^\d+$/.test(ids[0])
  );
}

export const greenhouseResumeInput = 'input[type="file"][name="resume"]';
export function greenhousePastedResume(form) {
  if (!form?.matches(typeaheadForm)) return false;
  const pasted = /** @type {HTMLTextAreaElement | null} */ (
    form.querySelector('textarea[name="resume_text"]')
  );
  return !!pasted?.value.trim();
}

const groupSelector = ".multivalueselect";
function heading(node) {
  if (node.matches(groupSelector)) {
    const previous = node.previousElementSibling;
    return previous?.matches("label.job_application_form_label")
      ? previous
      : null;
  }
  return node
    .closest(".job_application_form_question")
    ?.querySelector(":scope > label.job_application_form_label");
}
export const greenhouseHostedFeatures = {
  questionBox: ".job_application_form_question",
  questionTitle: "label.job_application_form_label",
  descriptionBox: ".job_application_form_question",
  placeholder: (option) => option.value === "",
  discover(scope) {
    return [...scope.querySelectorAll(groupSelector)];
  },
  choiceGroup(node) {
    if (
      node.matches(groupSelector) &&
      node.querySelector('input[type="checkbox"]')
    )
      return { multiple: true, requiredAsGroup: true };
    return null;
  },
  label(node, ctx) {
    // Repeated option captions also repeat HTML ids across survey questions.
    // The label in this option's wrapper belongs to this checkbox only.
    if (node.matches('input[type="checkbox"]')) {
      const label = node
        .closest(".job_application__field-wrapper")
        ?.querySelector("label");
      if (label) return ctx.textOnly(label);
    }
    const label = heading(node);
    if (label) return ctx.textOnly(label);
  },
  question(node, grouped, ctx) {
    const label = heading(node);
    if (label) return ctx.textOnly(label);
  },
  required(node) {
    return node.classList.contains("mandatory");
  },
  educationIndex(node) {
    const row = node.closest(".education-row");
    if (row?.closest(typeaheadForm))
      return [
        ...row.parentElement.querySelectorAll(":scope > .education-row"),
      ].indexOf(row);
  },
  skip(node) {
    return (
      node.matches('textarea[name="resume_text"]') &&
      !!node.closest(typeaheadForm)?.querySelector(greenhouseResumeInput)
    );
  },
  fieldState(node) {
    const form = node.closest("form");
    if (node.matches(greenhouseResumeInput) && greenhousePastedResume(form))
      return { requiredKnown: true, required: false };
    if (
      !node.matches('input.typeahead-input[role="combobox"]') ||
      !form?.matches(typeaheadForm)
    )
      return;
    const input = /** @type {HTMLInputElement} */ (node);
    const label = Array.from(input.labels || []).find(
      (entry) => entry.classList.contains("labell") && form.contains(entry),
    );
    // This form marks mandatory dropdowns in their own labels. Declaring the
    // label's state lets the shared reader also honor native and ARIA requiredness.
    if (label) return { required: !!label.querySelector(".required") };
  },
};
