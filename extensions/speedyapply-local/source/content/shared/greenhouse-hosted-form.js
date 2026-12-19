import { navigationAction } from "../../../src/custom/autofill-settings.js";
import {
  greenhouseHostedRoot,
  greenhouseEpicForm,
  greenhouseHostedSubmit,
  greenhousePastedResume,
  greenhouseResumeInput,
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
  for (const [index, entry] of (profile.educationData || []).entries()) {
    const prefix = `educations[${index}].`;
    for (const [field, answer] of [
      ["school_name_id", answers.schoolSpec(entry.school)],
      ["degree_id", answers.degreeSpec(entry)],
      [
        "discipline_id",
        entry.fieldOfStudy &&
          answers.knownSpec("Discipline", entry.fieldOfStudy),
      ],
    ])
      bindings.push({
        name: field,
        find: () =>
          root()
            ?.querySelector(`label[for="${prefix}${field}"]`)
            ?.closest(".field-group")
            ?.querySelector(".dropdown-autocomplete input"),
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
          find: () => root()?.querySelector(`input[name="${name}"]`),
          answer: () => jobsFormatProfileMonth(date, format),
        });
      }
    }
  }
  return bindings;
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
      document.querySelector("h1")?.textContent?.trim() || document.title,
    jobLink: location.href,
    companyLink: location.origin,
    record: Boolean(autofillSettings.saveApplications),
  });
  return JobsAutomatic.advance({
    root: root(),
    profile,
    setMessage,
    action: navigationAction(autofillSettings, "submit"),
    stopBefore: "submit",
    selector: greenhouseHostedSubmit,
    fill: async (canProceed) => {
      const epic = root()?.matches(greenhouseEpicForm);
      const prefix = epic ? "questions." : "";
      await JobsFormPipeline.bind(
        [
          ["first_name", profile.nameData.firstName],
          ["last_name", profile.nameData.lastName],
          ["email", profile.contactData.email],
          ...(epic ? [] : [["phone", profile.contactData.phoneNumber]]),
        ].map(([name, answer]) => ({
          name,
          find: () => root()?.querySelector(`input[name="${prefix}${name}"]`),
          answer,
        })),
        { canProceed },
      );
      if (epic)
        await JobsFormPipeline.bind(epicBindings(root, profile), {
          canProceed,
        });
      return JobsFormPipeline.section(
        "resume",
        () => {
          const form = root();
          const input = /** @type {HTMLInputElement} */ (
            form?.querySelector(greenhouseResumeInput)
          );
          if (
            !input ||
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
          if (!input.files?.length)
            return { hold: "resume_upload_unconfirmed" };
        },
        { canProceed },
      );
    },
  });
}
