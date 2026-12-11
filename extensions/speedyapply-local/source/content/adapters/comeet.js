import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsWaitForConfirmation,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
// The Comeet form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the other questions), AI
// for remaining required answers, review and navigation.
async function comeetRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  ctx: context,
}) {
  jobsWaitForCssNodes(JobsPlatformConfig.structure.comeet.root).then(
    async ([form]) => {
      const profile = await getProfile();
      await jobsMountManualAnswerControls(context, [
        [`//textarea[@id='inputNote']`, `../preceding-sibling::label`],
      ]);
      await comeetTrackApplication(
        setMessage,
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        action: navigationAction(autofillSettings, "submit"),
        stopBefore: `submit`,
        target:
          jobsFindXPath(JobsPlatformConfig.structure.comeet.submitXPath) ||
          undefined,
        fill: () => comeetFillApplication(profile),
      });
    },
  );
}
async function comeetFillApplication(profile) {
  await JobsFormPipeline.bind([
    {
      name: "first-name",
      find: `#inputFirstName`,
      answer: profile.nameData.firstName,
    },
    {
      name: "last-name",
      find: `#inputLastName`,
      answer: profile.nameData.lastName,
    },
    { name: "email", find: `#inputEmail`, answer: profile.contactData.email },
    {
      name: "phone",
      find: `#inputTel`,
      answer: profile.contactData.phoneNumber,
    },
    {
      name: "website",
      find: `#inputLink`,
      answer: profile.websiteData.personal,
    },
    {
      name: "linkedin",
      find: `#linkedin`,
      answer: profile.websiteData.linkedin,
    },
  ]);
  profile.resumeData?.resumeBase64 &&
    jobsUploadResume(profile.resumeData, `#cv`);
  await comeetFillDisclosures(profile.employmentData);
  await JobsFormPipeline.bind([
    { name: "gdpr-consent", find: `#gdprConsent`, topic: "consent" },
  ]);
}
// One EEO rule for every ATS; this form's own options decide the wording.
async function comeetFillDisclosures(employment) {
  const list = (caption) =>
      `//legend[contains(text(), '${caption}')]/../following-sibling::div//ul`,
    eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    { name: "gender", find: list(`Gender`), answer: eeo(`gender`, employment) },
    { name: "race", find: list(`Ethnicity`), answer: eeo(`race`, employment) },
    {
      name: "disability",
      find: list(`Disability`),
      answer: eeo(`disability`, employment),
    },
  ]);
}
async function comeetTrackApplication(setMessage, record = true) {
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
  jobsWaitForConfirmation("comeet").then(() => {
    jobsSaveApplicationRecord({
      jobsSyncProof: "ats_confirmation",
      jobTitle,
      jobLink,
      companyName: companyName || undefined,
      companyLink,
    });
    setMessage(null);
  });
}

export {
  comeetRunApplication,
  comeetFillApplication,
  comeetFillDisclosures,
  comeetTrackApplication,
};
