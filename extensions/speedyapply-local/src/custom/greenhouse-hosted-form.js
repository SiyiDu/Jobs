// Greenhouse API forms rendered by an employer's CMS use native controls,
// with labels and survey groups outside the standard job-board markup.
export const greenhouseHostedRoot =
  'form.job_application_form[action="/bin/greenhouse/submitForm"]';
export const greenhouseHostedSubmit =
  greenhouseHostedRoot + ' .submit_button_container button[type="submit"]';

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
};
