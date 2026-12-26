import { runSinglePage } from "../shared/single-page.js";
import {
  profileFields,
  consentField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsUploadResume } from "../shared/dom-controls.js";
// The Comeet form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the other questions), AI
// for remaining required answers, review and navigation.
function comeetRunApplication(options) {
  return runSinglePage(options, {
    manualControls: [
      [`//textarea[@id='inputNote']`, `../preceding-sibling::label`],
    ],
    track: comeetTrackApplication,
    fill: comeetFillApplication,
  });
}
async function comeetFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#inputFirstName`),
          person.lastName(`#inputLastName`),
          person.email(`#inputEmail`),
          person.phone(`#inputTel`),
          person.website(`#inputLink`),
          person.linkedin(`#linkedin`),
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(profile.resumeData, `#cv`),
      disclosures: () => comeetFillDisclosures(profile.employmentData),
      consent: () =>
        JobsFormPipeline.bind([consentField("gdpr-consent", `#gdprConsent`)]),
    },
    canProceed,
  );
}
async function comeetFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const list = (caption) =>
    `//legend[contains(text(), '${caption}')]/../following-sibling::div//ul`;
  await JobsFormPipeline.bind([
    disclose("gender", list(`Gender`)),
    disclose("race", list(`Ethnicity`)),
    disclose("disability", list(`Disability`)),
  ]);
}
async function comeetTrackApplication(record = true) {
  const source =
      [...document.querySelectorAll(`script`)].find((script) =>
        /POSITION_DATA/.test(script.textContent || ``),
      )?.textContent ?? ``,
    anchor = source.indexOf(`"position_uid"`),
    openBraces = [];
  let inString = false,
    escaped = false,
    position = null;
  // The innermost object around "position_uid"; braces inside strings do not count.
  for (
    let index = 0;
    anchor >= 0 && index < source.length && !position;
    index++
  ) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === `\\`) escaped = true;
      else if (char === `"`) inString = false;
    } else if (char === `"`) inString = true;
    else if (char === `{`) openBraces.push(index);
    else if (char === `}`) {
      const start = openBraces.pop();
      if (start !== undefined && start <= anchor && index >= anchor)
        position = source.slice(start, index + 1);
    }
  }
  const field = (name) => {
    if (!position) return null;
    const match = RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(
      position,
    );
    return match ? JSON.parse(`"` + match[1] + `"`) : null;
  };
  const jobTitle = field(`name`),
    companyName = field(`company_name`),
    jobLink = field(`careers_page_url`);
  if (!jobTitle || !jobLink) return;
  const companyLink = jobLink.split(`/`).slice(0, -2).join(`/`);
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("comeet", {
    jobTitle,
    jobLink,
    companyName: companyName || undefined,
    companyLink,
  });
}

export {
  comeetRunApplication,
  comeetFillApplication,
  comeetFillDisclosures,
  comeetTrackApplication,
};
