// Pinpoint serves the same posting and application on its tenant hostname or
// on a verified employer career domain. The URL's ats parameter is optional.
export const pinpointBrandedHost = "careers.wolve.com";

export function pinpointHostedDomain(hostname) {
  return /\.pinpointhq\.com$/.test(hostname);
}

export function pinpointPosting(value) {
  if (!URL.canParse(value)) return null;
  const page = new URL(value);
  if (page.protocol !== "https:" || page.username || page.password) return null;
  const path = page.pathname.match(
    /^(\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?postings\/([\w-]+))(\/applications(?:\/(?:new|thanks))?)?\/?$/i,
  );
  if (!path) return null;
  return {
    id: path[2],
    jobUrl: page.origin + path[1],
    applying: !!path[3],
    thanks: /\/thanks$/i.test(path[3] || ""),
    branded: page.hostname === pinpointBrandedHost,
    hosted: pinpointHostedDomain(page.hostname),
  };
}

export function pinpointBrandedJobUrl(value) {
  const posting = pinpointPosting(value);
  return posting?.branded ? posting.jobUrl : "";
}

export function pinpointApplyLink(source, target) {
  const posting = pinpointPosting(source);
  if (!posting || posting.applying || !URL.canParse(target)) return false;
  const link = new URL(target);
  return (
    !link.username &&
    !link.password &&
    link.origin + link.pathname.replace(/\/$/, "") ===
      `${posting.jobUrl}/applications/new`
  );
}

// A Pinpoint fieldset is an entire step. Each local label precedes its
// widget (or its React mount), and the required asterisk is often CSS.
export const pinpointFormSelector =
  'form#application-form fieldset[id^="application-fieldset-"] [id^="Shared::Form::"]';
export function pinpointForm(doc) {
  return doc?.querySelector?.(pinpointFormSelector);
}

export function pinpointLabel(node) {
  for (
    let part = node;
    part && !part.matches("fieldset,form");
    part = part.parentElement
  ) {
    const prev = part.previousElementSibling;
    if (prev?.matches(".external-form__label")) return prev;
    if (
      prev?.matches(".react-select") &&
      part.matches("select.hide-at-sm-block")
    )
      return prev.previousElementSibling?.matches(".external-form__label")
        ? prev.previousElementSibling
        : null;
  }
  return null;
}

export function pinpointQuestion(node) {
  const label = pinpointLabel(node);
  if (!label) return;
  const title =
    label.querySelector(".external-form__label--title") ||
    (node.matches("input[type=file]") ? label.firstElementChild : null) ||
    label;
  const text = title.textContent.replace(/\s+/g, " ").trim();
  const preference = node
    .closest('[id^="Shared::Form::Jobpreferences-"]')
    ?.querySelector("h3");
  if (preference) return preference.textContent.trim() + " — " + text;
  if (node.matches("select.date-select__field"))
    return (
      node.getAttribute("aria-label") ||
      text + " - " + node.options[0].textContent
    );
  return text;
}

export const pinpointCvSelector =
  'input[type="file"][name="application_form[application][cv]"],input[type="file"][id="application_form[application][cv]"]';
export function pinpointAttached(input) {
  const box = input.closest('.file-field,[id^="Shared::Form::Filefield-"]');
  if (
    !box ||
    box.matches('[aria-busy="true"],[aria-invalid="true"]') ||
    box.querySelector('[role="alert"],[aria-busy="true"],progress')
  )
    return false;
  const name = input.files?.[0]?.name;
  return name
    ? box.textContent.includes(name)
    : /\.(?:pdf|docx)\b/i.test(box.textContent);
}

export const pinpointFeatures = {
  // Even a section with just the CV has a section legend, not a file label.
  fileField(node) {
    if (!node.matches(pinpointCvSelector)) return;
    return {
      question: pinpointQuestion(node),
      value: pinpointAttached(node) ? "[attached]" : "",
      readable: true,
      supported: false,
    };
  },
  id: "pinpoint",
  question: pinpointQuestion,
  requiredOnlyAutofill:
    '#application-fieldset-job-preferences,[id^="Shared::Form::Jobpreferences-"]',
  descriptionBox: '[id^="Shared::Form::Questions::"]',
  label(node) {
    if (node.matches('input[type="radio"].checkable-input__input')) {
      const caption = node.parentElement?.querySelector("label");
      return caption?.textContent.trim() || undefined;
    }
  },
  fieldState(node) {
    const label = pinpointLabel(node);
    if (!label) return;
    const required =
      label.matches(".external-form__label--required") ||
      !!label.querySelector(".external-form__label--required") ||
      /\*\s*$/.test(label.textContent) ||
      node.required === true ||
      node.matches('[aria-required="true"]') ||
      !!node.querySelector('[aria-required="true"],[required]');
    // Pinpoint sets the same aria-invalid on every date part when one
    // is missing. Preserve individual constraints and complete-date errors.
    const date = node.closest(".date-select");
    const parts = date?.querySelectorAll("select.date-select__field");
    const sharedDateError =
      parts?.length === 3 &&
      node.matches("select.date-select__field") &&
      node.value &&
      node.getAttribute("aria-describedby") &&
      [...parts].some((part) => !part.value) &&
      [...parts].every(
        (part) =>
          part.getAttribute("aria-invalid") === "true" &&
          part.getAttribute("aria-describedby") ===
            node.getAttribute("aria-describedby"),
      );
    return {
      optionalSupplement: !node.closest(pinpointFeatures.requiredOnlyAutofill),
      required,
      requiredKnown: true,
      ...(sharedDateError && node.validity.valid
        ? { ignoreOwnAriaInvalid: true }
        : {}),
    };
  },
};
