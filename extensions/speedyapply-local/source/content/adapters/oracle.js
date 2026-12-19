import { educationHistory } from "../../../src/custom/education-history.js";
import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsOptionMatch } from "../../../src/custom/option-match.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsPageSession } from "../../../src/custom/control-content.js";
import { JobsSubmissionGuard } from "../../../src/custom/submission-guard.js";
import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { readEmailVerification } from "../../../src/custom/email-verification.js";
import { jobsUploadResume } from "../shared/dom-controls.js";
// Oracle Recruiting Candidate Experience. The host route deliberately excludes
// Taleo, job descriptions, sign-in and candidate self-service pages.
// A field of this scope, named by its selector.
function oracleBinding(scope, name, selector, answer) {
  return { name, find: () => scope.querySelector(selector), answer };
}
async function oracleFillContact(root, profile) {
  const name = profile.nameData || {},
    address = profile.addressData || {},
    answers = JobsProfileAnswers;
  const phone = root.querySelector('input[type="tel"]'),
    phoneNumber = profile.contactData?.phoneNumber;
  // A new run can revalidate the same number left by an earlier attempt.
  const retryPhone =
    phone?.matches('.phone-row .phone-row__input[aria-invalid="true"]') &&
    phone.value === phoneNumber;
  await JobsFormPipeline.bind([
    oracleBinding(
      root,
      "first-name",
      'input[name="firstName"]',
      name.firstName,
    ),
    oracleBinding(root, "last-name", 'input[name="lastName"]', name.lastName),
    oracleBinding(
      root,
      "middle-names",
      'input[name="middleNames"]',
      name.middleName,
    ),
    oracleBinding(
      root,
      "signature",
      '[role="region"][aria-label*="Signature"] input[name="fullName"]',
      [name.firstName, name.middleName, name.lastName]
        .filter(Boolean)
        .join(" "),
    ),
    oracleBinding(
      root,
      "email",
      'input[name="email"]:not([readonly])',
      profile.contactData?.email,
    ),
    {
      name: "phone",
      find: () => root.querySelector('input[type="tel"]'),
      answer: (node) =>
        !retryPhone ||
        (node === phone &&
          node.getAttribute("aria-invalid") === "true" &&
          node.value === phoneNumber)
          ? phoneNumber
          : null,
      replace: retryPhone,
    },
    oracleBinding(
      root,
      "country",
      'input[name="country"]',
      answers.countrySpec(address.country),
    ),
    oracleBinding(
      root,
      "address2",
      'input[name="addressLine2"]',
      address.line2,
    ),
    oracleBinding(
      root,
      "address1",
      'input[name="addressLine1"]',
      address.line1,
    ),
    oracleBinding(
      root,
      "state",
      'input[name="region2"]',
      answers.regionSpec(address.state, address.country),
    ),
    oracleBinding(root, "city", 'input[name="city"]', address.city),
    oracleBinding(
      root,
      "postal-code",
      'input[name="postalCode"]',
      answers.postalPlaceSpec(address) || address.postalCode,
    ),
    oracleBinding(
      root,
      "website",
      'input[name="siteLink-1"]',
      profile.websiteData?.linkedin || profile.websiteData?.personal,
    ),
  ]);
}
// A month field is a month list and a year box ("2021-09" -> September, 2021).
function oracleMonthBindings(scope, name, answer) {
  const match = String(answer || "").match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (!match || +match[2] < 1 || +match[2] > 12) return [];
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return [
    oracleBinding(
      scope,
      name + "-month",
      `input[name="${name}"][id^="month-"]`,
      months[+match[2] - 1],
    ),
    oracleBinding(
      scope,
      name + "-year",
      `input[name="${name}"][id^="year-"]`,
      match[1],
    ),
  ];
}
async function oracleFillDemographics(root, profile, canProceed = () => true) {
  const reader = JobsControlFields.create(document, () => root);
  const races = reader
    .scan()
    .filter(
      (row) =>
        row.public.type === "checkbox" &&
        row.public.question.startsWith(
          "Select the races you identify with. — ",
        ),
    );
  // Optional individual race boxes are outside the required-question pass.
  // Preserve a manual selection; let the common EEO rule choose from the
  // labelled group so this entrance agrees with supplementation.
  if (races.some((row) => row.node.checked)) return;
  await JobsFormPipeline.bind(
    [
      {
        name: "race",
        find: () => races[0]?.node,
        answer: JobsProfileAnswers.eeoSpec("race", profile.employmentData),
      },
    ],
    { canProceed },
  );
}
function oracleHistoryIdentity(label, entry) {
  return label === "Education"
    ? [entry.fieldOfStudy, entry.school]
    : label === "Experience"
      ? [entry.jobTitle, entry.company]
      : [label === "Skills" ? entry.skill : entry.language];
}
function oracleHistoryMatches(label, entry, values) {
  const norm = (value) =>
    String(value || "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  if (label === "Experience")
    values = [
      values[0],
      String(values[1] || "").replace(
        /\s+\d{1,2}\/\d{4}\s*-\s*(?:\d{1,2}\/\d{4}|Present|Current)\s*$/i,
        "",
      ),
    ];
  const expected = oracleHistoryIdentity(label, entry);
  if (label === "Skills")
    return !!JobsOptionMatch.pick(
      [values[0] || ""],
      JobsProfileAnswers.skillSpec(entry.skill),
    );
  return expected.every(
    (value, index) =>
      value &&
      values[index] &&
      (label === "Education" && index === 1
        ? JobsProfileAnswers.schoolMatches(values[index], value)
        : norm(values[index]) === norm(value)),
  );
}
async function oracleFillHistoryEntry(
  region,
  label,
  entry,
  canProceed = () => true,
) {
  const answers = JobsProfileAnswers,
    location = answers.historyLocation(entry),
    question = (text) => () =>
      JobsControlFields.create(document, () => region)
        .scan()
        .find((row) => row.public.question === text)?.node;
  const bind = async (bindings) => {
    const requested = bindings.filter(
      (binding) =>
        binding.find() &&
        (binding.checked !== undefined ||
          (binding.answer != null && binding.answer !== "")),
    );
    const results = await JobsFormPipeline.bind(requested, { canProceed });
    return (
      requested.length > 0 &&
      results.length === requested.length &&
      results.every(Boolean)
    );
  };
  if (label === "Skills")
    return bind([
      oracleBinding(
        region,
        "skill",
        'input[name="skills"]',
        answers.skillSpec(entry.skill),
      ),
    ]);
  if (label === "Education") {
    const { end, attending, graduated } = educationHistory(entry);
    const projected = attending === true || graduated === false;
    return bind([
      oracleBinding(region, "major", 'input[name="major"]', entry.fieldOfStudy),
      // The shared degree rule over this list's own options (subtype, then level).
      {
        name: "degree",
        find: question("Degree"),
        answer: answers.degreeSpec(entry),
      },
      oracleBinding(
        region,
        "school",
        'input[name="educationalEstablishment"]',
        answers.schoolSpec(entry.school),
      ),
      oracleBinding(
        region,
        "country",
        'input[name="countryCode"]',
        entry.country,
      ),
      oracleBinding(region, "city", 'input[name="city"]', entry.city),
      // A planned end date does not assert that the degree has been completed.
      ...oracleMonthBindings(
        region,
        projected ? "projectedCompletionDate" : "dateAcquired",
        projected ? end : graduated === true ? entry.graduationDate : undefined,
      ),
    ]);
  }
  if (label === "Experience")
    return bind(
      [
        oracleBinding(
          region,
          "employer",
          'input[name="employerName"]',
          entry.company,
        ),
        oracleBinding(
          region,
          "title",
          'input[name="jobTitle"]',
          entry.jobTitle,
        ),
        oracleBinding(
          region,
          "responsibilities",
          'textarea[name="responsibilities"]',
          entry.description,
        ),
        oracleBinding(
          region,
          "country",
          'input[name="countryCode"]',
          answers.countrySpec(location.country),
        ),
        oracleBinding(
          region,
          "city",
          'input[name="employerCity"]',
          location.city,
        ),
        ...oracleMonthBindings(region, "startDate", entry.startDate),
        entry.currentlyWorkHere === true
          ? {
              name: "current",
              find: () =>
                region.querySelector(
                  'input[id^="af-checkbox-currentJobFlag-"]',
                ),
              checked: true,
            }
          : null,
        ...(entry.currentlyWorkHere === true
          ? []
          : oracleMonthBindings(region, "endDate", entry.endDate)),
      ].filter(Boolean),
    );
  return bind([
    oracleBinding(
      region,
      "language",
      'input[name="contentItemId"]',
      entry.language,
    ),
    ...["Reading", "Writing", "Speaking"].map((skill) => ({
      name: skill.toLowerCase(),
      find: question(skill),
      answer: answers.languageSpec(entry.proficiency, entry),
    })),
    {
      name: "native",
      find: question("Native"),
      answer:
        typeof entry.native === "boolean"
          ? answers.literalSpec("known-answer", entry.native ? "Yes" : "No")
          : null,
    },
  ]);
}
async function oracleFillHistory(root, profile, canProceed = () => true) {
  let complete = true;
  for (const [label, entries] of [
    ["Education", profile.educationData],
    ["Experience", profile.jobData],
    ["Languages", profile.languageData],
    [
      "Skills",
      profile.skillsData
        ?.filter((skill) => typeof skill === "string" && skill.trim())
        .map((skill) => ({ skill })),
    ],
  ]) {
    const region = [...root.querySelectorAll('[role="region"]')].find(
      (node) =>
        node.getAttribute("aria-label")?.trim() === label ||
        [
          ...node.querySelectorAll(
            "button.apply-flow-profile-item-tile__new-tile",
          ),
        ].some(
          (button) =>
            button.closest('[role="region"]') === node &&
            button.textContent.trim().toLowerCase() ===
              "add " + label.toLowerCase(),
        ) ||
        (label === "Skills" && node.querySelector(".skills-desired")),
    );
    if (!region || !entries?.length) continue;
    try {
      const summaries = () => [
        ...region.querySelectorAll(
          ".apply-flow-profile-item-tile:not(.apply-flow-profile-item-tile--active) .apply-flow-profile-item-tile__summary",
        ),
      ];
      const existing = (entry) =>
        summaries().find((tile) =>
          oracleHistoryMatches(label, entry, [
            tile.querySelector(".apply-flow-profile-item-tile__summary-title")
              ?.textContent,
            tile.querySelector(
              ".apply-flow-profile-item-tile__summary-subtitle",
            )?.textContent,
          ]),
        );
      const invalidTile = (tile) =>
        !!tile?.closest(".apply-flow-profile-item-tile--invalid") ||
        !!tile?.querySelector(
          ".apply-flow-profile-item-tile__summary-validation",
        );
      const missingDates = (entry) =>
        label === "Experience" &&
        entry.startDate &&
        entry.endDate &&
        existing(entry) &&
        !/\d{1,2}\/\d{4}\s*-\s*\d{1,2}\/\d{4}/.test(
          existing(entry).querySelector(
            ".apply-flow-profile-item-tile__summary-subtitle",
          )?.textContent || "",
        );
      const open = () => region.querySelector(".save-btn");
      let currentEntry;
      if (open()) {
        const names =
          label === "Education"
            ? ["major", "educationalEstablishment"]
            : label === "Experience"
              ? ["jobTitle", "employerName"]
              : label === "Skills"
                ? ["skills"]
                : ["contentItemId"];
        const values = names.map(
          (name) => region.querySelector(`input[name="${name}"]`)?.value,
        );
        const matches = entries.filter((entry) =>
          oracleHistoryMatches(label, entry, values),
        );
        // Only resume an editor whose record identity is unambiguous. A blank
        // or unrelated user editor is not evidence that it belongs to us.
        if (matches.length !== 1) {
          complete = false;
          continue;
        }
        currentEntry = matches[0];
      }
      const pending = [
        ...(currentEntry ? [currentEntry] : []),
        ...entries.filter(
          (entry) =>
            entry !== currentEntry &&
            (!existing(entry) ||
              invalidTile(existing(entry)) ||
              missingDates(entry)),
        ),
      ];
      // An unidentified saved record cannot safely be deduplicated.
      if (
        (!currentEntry &&
          region.querySelector(
            ".apply-flow-profile-item-tile__edit-item-icon",
          ) &&
          !summaries().length) ||
        (pending.length &&
          ["Education", "Experience"].includes(label) &&
          summaries().some(
            (tile) =>
              !tile
                .querySelector(
                  ".apply-flow-profile-item-tile__summary-subtitle",
                )
                ?.textContent.trim(),
          ))
      ) {
        complete = false;
        continue;
      }
      for (const entry of pending) {
        if (!canProceed()) return false;
        if (!open()) {
          const add =
            existing(entry)
              ?.closest(".apply-flow-profile-item-tile")
              ?.querySelector(
                ".apply-flow-profile-item-tile__edit-item-icon",
              ) ||
            region.querySelector(
              "button.apply-flow-profile-item-tile__new-tile",
            );
          if (!add || add.disabled) {
            complete = false;
            break;
          }
          if (!JobsPageActions.click(add)) {
            complete = false;
            break;
          }
          if (
            !(await JobsDOMWait.until(() => canProceed() && open(), {
              root: region,
              timeout: 2500,
            }))
          ) {
            complete = false;
            break;
          }
        }
        // Each editor is a separate record, even when its labels and DOM IDs repeat.
        JobsControlFields.beginEntry(region);
        const filled = await oracleFillHistoryEntry(
          region,
          label,
          entry,
          canProceed,
        );
        const reader = JobsControlFields.create(document, () => region);
        if (!filled || !reader.state().ready) {
          complete = false;
          break;
        }
        const save = open();
        if (!canProceed() || !save || save.disabled) {
          complete = false;
          break;
        }
        if (!JobsPageActions.click(save)) {
          complete = false;
          break;
        }
        if (
          !(await JobsDOMWait.until(
            () =>
              canProceed() &&
              !open() &&
              existing(entry) &&
              !invalidTile(existing(entry)),
            { root: region, timeout: 3000 },
          ))
        ) {
          complete = false;
          break;
        }
      }
    } catch (error) {
      complete = false;
      JobsDiagnostics?.note("oracle_history_pending", region, error.message);
    }
  }
  return complete;
}
async function oracleFillApplication(root, profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section("contact", () => oracleFillContact(root, profile));
  await section("resume", () => {
    const resume = [...root.querySelectorAll('input[type="file"]')].find(
      (node) =>
        [...(node.labels || [])].some(
          (label) => label.textContent.trim() === "Upload Resume",
        ),
    );
    if (
      resume?.closest(".attachment-upload-button--waiting") &&
      !resume.files?.length &&
      profile.resumeData?.resumeBase64
    )
      return jobsUploadResume(
        profile.resumeData,
        `input[id="${resume.id}"]`,
        false,
        root,
      );
  });
  const historyComplete = await section("history", () =>
    oracleFillHistory(root, profile, canProceed),
  );
  await section("demographics", () =>
    oracleFillDemographics(root, profile, canProceed),
  );
  if (historyComplete !== true)
    return { hold: "oracle_history_pending", manualReview: true };
}
// The Oracle page runs as one page pipeline: declared Profile facts and
// history, then the rules, AI for remaining required answers and review.
// A final submit is intentionally left manual until live success/consent
// paths have been validated across Oracle tenants.
function oracleRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const structure = JobsPlatformConfig.structure.oracle,
    jobUrl = location.href,
    { visible } = JobsControlFields.create(document);
  let step,
    stopped = false,
    pending = Promise.resolve();
  let lastNextUrl = null;
  const current = (owner) =>
    !stopped &&
    !context?.isInvalid &&
    step === owner &&
    !owner.released &&
    owner.root.isConnected &&
    owner.root.contains(owner.ready) &&
    location.href === owner.url &&
    !readEmailVerification(owner.root) &&
    (!owner.number ||
      (owner.ready.getAttribute("data-section-number") === owner.number &&
        owner.scope.contains(owner.ready) &&
        visible(owner.ready)));
  const run = async (owner) => {
    if (!current(owner)) return;
    setMessage("preparing");
    const profile = await getProfile();
    if (!current(owner)) return;
    const root = owner.root,
      canProceed = () => current(owner);
    JobsSubmissionGuard?.trackManualSubmit(root, structure.manualSubmitText);
    if (/\/apply\/email\/?$/i.test(new URL(owner.url).pathname)) {
      const buttons = [...root.querySelectorAll(structure.emailNext)].filter(
        (button) =>
          button instanceof HTMLButtonElement && button.type === "submit",
      );
      if (buttons.length === 1) owner.next = buttons[0];
    } else if (owner.number && owner.scope === owner.ready) {
      const buttons = [...root.querySelectorAll(structure.sectionNext)].filter(
        visible,
      );
      if (buttons.length === 1) owner.next = buttons[0];
    }
    const submit = JobsPlatformConfig.navigation(
      document,
      "oracle",
      "submit",
      root,
    );
    const action =
      owner.next && lastNextUrl !== owner.url
        ? "next"
        : !owner.next && submit
          ? "submit"
          : undefined;
    const fill = () =>
      JobsAutomatic.advance({
        root,
        profile,
        action: navigationAction(autofillSettings, action),
        target: owner.next || submit,
        stopBefore: owner.next ? "next" : action,
        retry: true,
        setMessage,
        canProceed,
        fill: (proceed) => oracleFillApplication(owner.scope, profile, proceed),
      });
    JobsPageSession?.setAutofill(fill);
    await fill();
  };
  // Oracle can remount a form before the route changes. Do not replay Next.
  const recordNext = (event) => {
    if (step?.next && event.composedPath().includes(step.next))
      lastNextUrl = step.url;
  };
  const release = () => {
    if (step && !step.released) {
      step.released = true;
      JobsAutomatic.release(step.root);
    }
  };
  const check = () => {
    if (stopped || context?.isInvalid) return;
    if (step && !current(step)) release();
    const root = document.querySelector(structure.root);
    if (!root || !JobsJobMatch.same(jobUrl, location.href)) return;
    if (readEmailVerification(root)) return;
    const sections = [
      ...root.querySelectorAll(".apply-flow-section[data-section-number]"),
    ];
    let scope = root,
      number = null,
      ready;
    if (sections.length) {
      // The resume-import presection shares the first section's number.
      // Paginated forms hide other sections; a one-page form displays them together.
      number = location.pathname.match(/\/apply\/section\/(\d+)\/?$/i)?.[1];
      if (!number) return;
      const shown = sections.filter(
        (section) =>
          !section.closest('apply-flow-section[id^="presection-"]') &&
          visible(section),
      );
      const matching = shown.filter(
        (section) => section.getAttribute("data-section-number") === number,
      );
      if (matching.length !== 1) return;
      ready = matching[0];
      scope = ready.closest(".apply-flow-page--one-page") || ready;
      if (shown.some((section) => !scope.contains(section))) return;
    } else {
      ready = document.querySelector(structure.ready);
    }
    if (!ready) return;
    if (number && lastNextUrl !== location.href) lastNextUrl = null;
    // Unnumbered forms may mount under the prior route during sign-in.
    const sameForm =
      root === step?.root &&
      scope === step.scope &&
      ready === step.ready &&
      number === step.number;
    if (sameForm && (location.href === step.url || !step.awaitingRoute)) return;
    if (number) {
      // Contact and address blocks mount independently. When the section
      // declares a contact form, its siblings cannot signal that it is ready.
      const list = ready.querySelector(".apply-flow-page-list");
      const contact = list?.querySelector(
        ".apply-flow-block--personal-information-basic",
      );
      const form = contact && visible(contact) ? contact : list;
      if (
        !form ||
        ![
          ...form.querySelectorAll(
            'input:not([type="hidden"]),textarea,select,button,[role="combobox"],[role="checkbox"],[role="radio"]',
          ),
        ].some(visible)
      )
        return;
    }
    const awaitingRoute =
      !number && !!step && !sameForm && step.url === location.href;
    release();
    const owner = {
      root,
      scope,
      number,
      ready,
      url: location.href,
      released: false,
      awaitingRoute,
    };
    step = owner;
    pending = pending
      .then(() => run(owner))
      .catch((error) => {
        if (current(owner)) setMessage(error.message);
      });
  };
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-section-number",
      "style",
      "hidden",
      "aria-hidden",
      "aria-label",
      "class",
      "inert",
    ],
  });
  document.addEventListener("click", recordNext, true);
  window.addEventListener("jobs:locationchange", check);
  const stop = () => {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("click", recordNext, true);
    window.removeEventListener("jobs:locationchange", check);
    window.removeEventListener("pagehide", stop);
    release();
  };
  context?.onInvalidated?.(stop);
  window.addEventListener("pagehide", stop, { once: true });
  check();
  return pending;
}

export {
  oracleBinding,
  oracleFillContact,
  oracleMonthBindings,
  oracleFillDemographics,
  oracleHistoryIdentity,
  oracleHistoryMatches,
  oracleFillHistoryEntry,
  oracleFillHistory,
  oracleFillApplication,
  oracleRunApplication,
};
