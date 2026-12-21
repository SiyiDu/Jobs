// Employers can render the Greenhouse form in their own document.
const nativeForm =
  'form.job_application_form[action="/bin/greenhouse/submitForm"]';
const typeaheadForm =
  'form.gh-apply-form:has(input#gh-first_name[name="first_name"]):has(input[name="email"]):has(button[type="submit"])';
// Epic replaces Apply in place. Keep its form out of the URL-independent
// selector used to discover Greenhouse on other employers' sites.
export const greenhouseStandaloneRoot = `${nativeForm},${typeaheadForm}`;
const epicSubmit = '.ue-onclick-wrap > button.primary[type="button"]';
export const greenhouseEpicForm =
  'form:has(.questions input[name="questions.first_name"]):has(input[name="questions.last_name"]):has(input[name="questions.email"]):has(' +
  epicSubmit +
  ")";
export const ixlForm =
  '#job-application-mount-point form.job-application-form:has(input[name="first_name"]):has(input[name="email"]):has(button.jaf__submit[type="submit"])';
export const greenhouseHostedRoot = [
  greenhouseStandaloneRoot,
  greenhouseEpicForm,
  ixlForm,
].join(",");
export const greenhouseHostedSubmit = [
  `${nativeForm} .submit_button_container button[type="submit"]`,
  `${typeaheadForm} button[type="submit"]`,
  `${greenhouseEpicForm} ${epicSubmit}`,
  ixlForm + ' button.jaf__submit[type="submit"]',
].join(",");

// A posting hint lets the worker look in the top document. A branded
// entry or a supported form must still establish the Greenhouse route.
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

export function isGreenhouseHostedRedirect(value) {
  if (!greenhouseCareerPostingHint(value)) return false;
  const { origin, pathname } = new URL(value);
  return (
    /^https:\/\/(?:www\.)?rubrik\.com$/.test(origin) &&
    /^\/company\/careers\/departments\/thank-you\/?$/.test(pathname)
  );
}

export function ixlCareerPage(value, apply = false) {
  if (!greenhouseCareerPostingHint(value)) return false;
  const page = new URL(value);
  return (
    ["https://www.ixl.com", "https://ixl.com"].includes(page.origin) &&
    page.pathname.replace(/\/$/, "") ===
      (apply ? "/company/careers/apply" : "/company/careers")
  );
}

export function ixlApplyLink(source, target) {
  if (!ixlCareerPage(source) || !ixlCareerPage(target, true)) return false;
  const from = new URL(source),
    to = new URL(target);
  return (
    from.origin === to.origin &&
    from.searchParams.get("gh_jid") === to.searchParams.get("gh_jid")
  );
}

// Epic localizes the button label. Its posting path and Greenhouse ID
// identify the job independently of the display language.
export function greenhouseEpicPosting(value) {
  if (!greenhouseCareerPostingHint(value)) return false;
  const url = new URL(value);
  return (
    ["https://www.epicgames.com", "https://epicgames.com"].includes(
      url.origin,
    ) &&
    url.pathname.match(
      /^\/(?:site\/)?(?:[a-z]{2}-[A-Z]{2}\/)?careers\/jobs\/(\d+)\/?$/,
    )?.[1] === url.searchParams.get("gh_jid")
  );
}

export const greenhouseResumeInput =
  'input[type="file"][name="resume"],input[type="file"][name="file.resume"]';
export function greenhousePastedResume(form) {
  if (!form?.matches(typeaheadForm) && !form?.matches(ixlForm)) return false;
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

export const ixlFeatures = {
  discover(scope) {
    return [...scope.querySelectorAll("gmpx-place-picker.lf__place-picker")];
  },
  placeholder: (option) => option.index === 0 && option.value === "--",
  skip: (node) => !!node.closest(".fufg__hidden-input"),
  fileField(node, ctx) {
    if (!node.matches('input.fuf__input[type="file"]')) return;
    const label = node.labels?.[0];
    return {
      visibleUpload: !!label && ctx.visible(label),
      value: node.files?.length ? "[attached]" : "",
      readable: true,
      supported: false,
    };
  },
};

const ixlLocationField = (picker) =>
  picker.parentElement?.querySelector(
    '.location-field input[type="hidden"][name="location"]',
  );
const ixlLocationReads = new WeakMap();
function ixlLocationSnapshot(picker) {
  const field = ixlLocationField(picker),
    form = field?.form;
  const text = picker.shadowRoot
    ?.querySelector("input.pac-target-input")
    ?.value.trim();
  if (
    !text ||
    !picker.shadowRoot?.querySelector("button.search-button:disabled")
  )
    return null;
  const latitude = form?.querySelector(
    'input[type="hidden"][name="latitude"]',
  )?.value;
  const longitude = form?.querySelector(
    'input[type="hidden"][name="longitude"]',
  )?.value;
  return latitude && longitude
    ? { field, text, latitude, longitude, url: picker.ownerDocument.URL }
    : null;
}
function sameIxlLocation(a, b) {
  return (
    !!a &&
    !!b &&
    a.field === b.field &&
    a.text === b.text &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.url === b.url
  );
}
function notifyIxlLocation(picker) {
  picker.dispatchEvent(
    new picker.ownerDocument.defaultView.Event("jobs:control-readback", {
      bubbles: true,
    }),
  );
}
function watchIxlLocation(picker) {
  let state = ixlLocationReads.get(picker);
  if (state) return state;
  state = { editing: false, pending: null, verifiedLocation: null };
  ixlLocationReads.set(picker, state);
  const invalidate = (editing) => {
    const wasConfirmed = !!state.verifiedLocation;
    state.editing = editing;
    state.pending = state.verifiedLocation = null;
    if (wasConfirmed) notifyIxlLocation(picker);
  };
  picker.addEventListener("input", () => invalidate(true), true);
  picker.addEventListener("gmpx-placechange", () => {
    invalidate(false);
    queueMicrotask(() => void refreshIxlLocation(picker));
  });
  queueMicrotask(() => {
    if (!state.pending && !state.verifiedLocation)
      void refreshIxlLocation(picker);
  });
  return state;
}
async function refreshIxlLocation(picker, { canProceed = () => true } = {}) {
  const state = watchIxlLocation(picker),
    snapshot = ixlLocationSnapshot(picker);
  if (!picker.isConnected || !snapshot || state.editing || !canProceed())
    return;
  state.pending = snapshot;
  let confirmed = false;
  try {
    confirmed =
      (await chrome.runtime.sendMessage({ type: "jobs:greenhouse-ixl-location" }))
        ?.locationVerified === true;
  } catch {
    // An unavailable worker gives no evidence that IXL accepted the address.
  }
  if (state.pending !== snapshot) return;
  state.pending = null;
  if (
    !picker.isConnected ||
    !canProceed() ||
    !sameIxlLocation(ixlLocationSnapshot(picker), snapshot)
  )
    return;
  const previous = state.verifiedLocation;
  state.verifiedLocation = confirmed ? snapshot : null;
  if (confirmed ? !sameIxlLocation(previous, snapshot) : !!previous)
    notifyIxlLocation(picker);
}

export const ixlPlacePicker = {
  isControl: (node) =>
    node.localName === "gmpx-place-picker" &&
    node.matches(".lf__place-picker") &&
    ixlCareerPage(node.ownerDocument.URL, true) &&
    !!node.closest(ixlForm),
  describe(node) {
    const input = ixlLocationField(node);
    const { verifiedLocation, editing } = watchIxlLocation(node);
    const snapshot = ixlLocationSnapshot(node);
    return {
      type: "combobox",
      question: input?.labels?.[0]?.textContent.trim() || "Your Location",
      value: editing
        ? ""
        : input?.value.trim() ||
          (sameIxlLocation(snapshot, verifiedLocation)
            ? verifiedLocation.text
            : ""),
      required: input?.getAttribute("aria-required") === "true",
      requiredKnown: !!input,
      readable: !!input,
      supported: false,
      invalid: input?.getAttribute("aria-invalid") === "true",
    };
  },
  refresh: refreshIxlLocation,
};

// The phone controls share a field-group but each has its own label. Radio
// labels name individual options, while label[for] names the question.
function epicLabel(node) {
  return node
    .closest(".phone-country,.phone-number,.field-group")
    ?.querySelector("label[for]");
}
export const greenhouseEpicFeatures = {
  questionBox: ".phone-country,.phone-number,.field-group",
  descriptionBox: ".field-group",
  questionTitle: "label[for]",
  question(node, grouped, ctx) {
    const label = epicLabel(node);
    if (label)
      return ctx
        .textOnly(label)
        .replaceAll("\u2060", "")
        .replace(/\s*[:：]$/, "")
        .trim();
  },
  fieldState(node) {
    const label = epicLabel(node);
    if (label) return { required: label.textContent.includes("*") };
  },
  educationIndex(node) {
    const key = node.name || epicLabel(node)?.htmlFor;
    const index = key?.match(/^educations\[(\d+)\]\./)?.[1];
    if (index !== undefined) return Number(index);
  },
  fileField(node, ctx) {
    if (
      !node.matches('input[type="file"]') ||
      !node.closest(".custom-file-upload")
    )
      return;
    const label = epicLabel(node);
    return {
      visibleUpload:
        !!label && ctx.visible(label) && ctx.visible(node.parentElement),
      value: node.files?.length ? "[attached]" : "",
      readable: true,
      supported: false,
    };
  },
};
