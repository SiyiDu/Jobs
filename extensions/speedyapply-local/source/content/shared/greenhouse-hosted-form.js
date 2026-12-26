import { resumePending } from "../../../src/custom/upload-completion.js";
import { fillHistoryRows } from "./history-rows.js";
import { profileFields } from "./profile-fields.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import {
  greenhouseHostedRoot,
  greenhouseEpicForm,
  greenhouseHostedSubmit,
  greenhousePastedResume,
  greenhouseResumeInput,
  ixlForm,
} from "../../../src/custom/greenhouse-hosted-form.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsUploadResume } from "./dom-controls.js";
import { jobsTrackSubmitAttempt } from "./response-capture.js";

import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsGreenhouseControls } from "../../../src/custom/greenhouse-controls.js";
import { JobsOptionMatch } from "../../../src/custom/option-match.js";
import { jobsFormatProfileMonth } from "./profile-format.js";

function epicBindings(root, profile) {
  const answers = JobsProfileAnswers;
  const country = () => root()?.querySelector("#phoneCountry");
  const locale =
    root()?.querySelector(greenhouseResumeInput)?.getAttribute("locale") ||
    document.documentElement.lang;
  const spec = answers.phoneCountrySpec(profile, locale);
  /** @type {Array<{name: string, find: Function, answer: unknown, revealsFields?: boolean}>} */
  const bindings = [
    { name: "phone-country", find: country, answer: spec, revealsFields: true },
    {
      name: "phone",
      find: () => root()?.querySelector('input[name="questions.phone"]'),
      answer: () => {
        const picker = country();
        if (!picker) return profile.contactData.phoneNumber;
        const label = JobsGreenhouseControls.value(picker);
        if (spec && label && JobsOptionMatch.pick([label], spec))
          return answers.nationalPhoneNumber(
            profile.contactData.phoneNumber,
            label,
          );
      },
    },
  ];
  return bindings;
}

// The hosted form links controls by prefix, without a common row wrapper.
// Use the school label as a live anchor and reserve prefilled schools first.
function epicEducation(form, entries, canProceed) {
  const dropdown = (name) =>
    form
      .querySelector(`label[for="${name}"]`)
      ?.closest(".field-group")
      ?.querySelector(".dropdown-autocomplete input");
  const prefixOf = (label) => label.htmlFor.slice(0, -"school_name_id".length);
  const selected = (name) => {
    const node = dropdown(name);
    return node && JobsGreenhouseControls.value(node);
  };
  return fillHistoryRows({
    root: form,
    entries,
    canProceed,
    rows: () =>
      [
        ...form.querySelectorAll(
          'label[for^="educations["][for$="].school_name_id"]',
        ),
      ].filter((label) =>
        /^educations\[\d+\]\.school_name_id$/.test(label.htmlFor),
      ),
    identity: (label) => ({ school: selected(label.htmlFor) }),
    occupied: (label) => {
      const prefix = prefixOf(label);
      return !!(
        selected(prefix + "degree_id") ||
        selected(prefix + "discipline_id") ||
        [...form.querySelectorAll(`input[name^="${prefix}"]`)].some((field) =>
          field.value.trim(),
        )
      );
    },
    bindings(entry, label) {
      const answers = JobsProfileAnswers;
      const prefix = prefixOf(label);
      const bindings = [];
      for (const [field, answer] of /** @type {Array<[string, unknown]>} */ ([
        ["school_name_id", answers.schoolSpec(entry.school)],
        ["degree_id", answers.degreeSpec(entry)],
        [
          "discipline_id",
          entry.fieldOfStudy &&
            answers.knownSpec("Discipline", entry.fieldOfStudy),
        ],
      ]))
        bindings.push({
          name: field,
          find: () => dropdown(prefix + field),
          answer,
        });
      for (const [part, date] of [
        ["start_date", entry.startDate],
        ["end_date", entry.endDate],
      ]) {
        if (!date) continue;
        for (const [unit, format] of [
          ["year", "yyyy"],
          ["month", "MM"],
        ]) {
          const name = prefix + part + "." + unit;
          bindings.push({
            name,
            find: () => form.querySelector(`input[name="${name}"]`),
            answer: () => jobsFormatProfileMonth(date, format),
          });
        }
      }
      return bindings;
    },
  });
}

export async function greenhouseHostedRunApplication({
  getProfile,
  setMessage,
  autofillSettings,
}) {
  const root = () => document.querySelector(greenhouseHostedRoot);
  await JobsFormPipeline.settled(root());
  const profile = await getProfile();
  jobsTrackSubmitAttempt(greenhouseHostedSubmit, {
    jobTitle:
      document
        .querySelector("#job-application-mount-point .ja__title-job-title,h1")
        ?.textContent?.trim() || document.title,
    jobLink: location.href,
    companyLink: location.origin,
    record: Boolean(autofillSettings.saveApplications),
  });
  return JobsAutomatic.advance({
    root: root(),
    profile,
    setMessage,
    ...navigationStep(autofillSettings, "submit"),
    selector: greenhouseHostedSubmit,
    fill: async (canProceed) => {
      const epic = root()?.matches(greenhouseEpicForm);
      const ixl = root()?.matches(ixlForm);
      const prefix = epic ? "questions." : "";
      const person = profileFields(profile);
      const find = (name) => () =>
        root()?.querySelector(`input[name="${prefix}${name}"]`);
      await JobsFormPipeline.bind(
        [
          person.firstName(find("first_name"), { name: "first_name" }),
          person.lastName(find("last_name"), { name: "last_name" }),
          ...(ixl
            ? [
                person.preferredName(find("preferred_name"), {
                  answer:
                    (profile.nameData.preferredName &&
                      profile.nameData.preferredFirstName) ||
                    profile.nameData.firstName,
                }),
              ]
            : []),
          person.email(find("email")),
          ...(epic ? [] : [person.phone(find("phone"))]),
        ],
        { canProceed },
      );
      if (epic) {
        await JobsFormPipeline.bind(epicBindings(root, profile), {
          canProceed,
        });
        await JobsFormPipeline.section(
          "education",
          () => epicEducation(root(), profile.educationData, canProceed),
          { canProceed },
        );
      }
      return JobsFormPipeline.section(
        "resume",
        () => {
          const form = root();
          const input = /** @type {HTMLInputElement} */ (
            form?.querySelector(greenhouseResumeInput)
          );
          if (
            !input ||
            input.closest(".fufg__hidden-input") ||
            input.files?.length ||
            greenhousePastedResume(form) ||
            !profile.resumeData?.resumeBase64
          )
            return;
          jobsUploadResume(
            profile.resumeData,
            greenhouseResumeInput,
            false,
            form,
          );
          // Verify the native attachment. The sibling Cover Letter input and
          // decorative filename text are not evidence of a selected file.
          if (!input.files?.length) return resumePending;
        },
        { canProceed },
      );
    },
  });
}
