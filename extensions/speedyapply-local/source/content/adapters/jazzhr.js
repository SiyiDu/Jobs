import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
import { jobsTrackApplicationOnUnload } from "../shared/response-capture.js";
// The JazzHR form runs as one page pipeline: declared Profile facts, then
// the rules (age, completed education, veteran status and the other
// questions), AI for remaining required answers and review.
async function jazzhrRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  ctx: context,
}) {
  jobsWaitForCssNodes(JobsPlatformConfig.structure.jazzhr.root).then(
    async ([form]) => {
      const profile = await getProfile();
      await jobsMountManualAnswerControls(context, [
        [
          `//div[contains(@class, 'form-group') and not(@id='resumator-resume')]//textarea`,
          `preceding-sibling::label`,
        ],
      ]);
      await jazzhrTrackApplication(Boolean(autofillSettings.saveApplications));
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        action: navigationAction(autofillSettings, "submit"),
        stopBefore: "submit",
        selector: JobsPlatformConfig.structure.jazzhr.submit,
        fill: (current) => jazzhrFillApplication(profile, current),
      });
    },
  );
}
async function jazzhrFillApplication(profile, canProceed = () => true) {
  const address = profile.addressData,
    school = JobsProfileAnswers.highestEducation(profile.educationData)?.school;
  await JobsFormPipeline.bind([
    {
      name: "first-name",
      find: `#resumator-firstname-value`,
      answer: profile.nameData.firstName,
    },
    {
      name: "last-name",
      find: `#resumator-lastname-value`,
      answer: profile.nameData.lastName,
    },
    {
      name: "email",
      find: `#resumator-email-value`,
      answer: profile.contactData.email,
    },
    {
      name: "phone",
      find: `#resumator-phone-value`,
      answer: profile.contactData.phoneNumber,
    },
    {
      name: "address",
      find: `#resumator-address-value`,
      answer:
        address.line1 &&
        address.line1 + (address.line2 ? `, ` + address.line2 : ``),
    },
    { name: "city", find: `#resumator-city-value`, answer: address.city },
    { name: "state", find: `#resumator-state-value`, answer: address.state },
    {
      name: "postal-code",
      find: `#resumator-postal-value`,
      answer: address.postalCode,
    },
    {
      name: "linkedin",
      find: `#resumator-linkedin-value`,
      answer: profile.websiteData.linkedin,
    },
    { name: "college", find: `#resumator-college-value`, answer: school },
    {
      name: "languages",
      find: `#resumator-languages-value`,
      answer: profile.languageData
        .filter((entry) => entry.fluent)
        .map((entry) => entry.language)
        .join(`, `),
    },
  ]);
  await jazzhrFillDisclosures(profile.employmentData);
  if (profile.resumeData?.resumeBase64) {
    if (!JobsPageActions.live(canProceed)) return null;
    // Switch from pasted text before assigning a file: switching modes can
    // clear/recreate the file input and install its upload listener.
    jobsClick(`#resumator-choose-upload`);
    const input = await JobsDOMWait.until(
      () =>
        !JobsPageActions.live(canProceed)
          ? { cancelled: true }
          : document.querySelector('#resumator-resume-value[type="file"]'),
      { timeout: 3000 },
    );
    if (input?.cancelled) return null;
    if (!input) return { hold: "resume_upload_unconfirmed" };
    if (!input.files?.length)
      jobsUploadResume(profile.resumeData, `#resumator-resume-value`);
    const accepted = await JobsDOMWait.until(
      () =>
        !JobsPageActions.live(canProceed)
          ? { cancelled: true }
          : input.isConnected &&
            input.files?.length &&
            input.files[0].name === profile.resumeData.fileName &&
            !input.validity?.valueMissing,
      { timeout: 3000 },
    );
    return accepted ? null : { hold: "resume_upload_unconfirmed" };
  }
}
// One EEO rule for every ATS; this form's own options decide the wording.
async function jazzhrFillDisclosures(employment) {
  const eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    {
      name: "gender",
      find: `#resumator-eeo_gender-value`,
      answer: eeo(`gender`, employment),
    },
    {
      name: "race",
      find: `#resumator-eeo_race-value`,
      answer: eeo(`race`, employment),
    },
  ]);
}
async function jazzhrTrackApplication(record = true) {
  const jobTitle =
      document.querySelector(`.job_title, .job-header h1`)?.textContent || ``,
    website = /** @type {HTMLAnchorElement} */ (
      jobsFindXPath(`//span[@id='resumator-view-our-website-text']/..`)
    ),
    structured = document.querySelector(
      `script[type='application/ld+json']`,
    )?.textContent;
  let companyName = ``;
  if (structured) {
    try {
      const data = JSON.parse(structured);
      if (data["@type"] === "Organization" && typeof data.name === "string")
        companyName = data.name;
    } catch {}
  } else
    companyName =
      document.title
        .match(/-\s*([^-\n]+?)(?:\s*-\s*Career Page)?$/)?.[1]
        .trim() || ``;
  const jobLink = window.location.href,
    companyLink =
      website?.href ||
      jobLink.match(
        /(https:\/\/[^/]*\.(applytojob|theresumator)\.com\/apply)/,
      )?.[1] ||
      ``;
  jobsTrackApplicationOnUnload(
    JobsPlatformConfig.structure.jazzhr.submit,
    jobTitle,
    jobLink,
    companyLink,
    companyName,
    undefined,
    undefined,
    undefined,
    record,
  );
}

export {
  jazzhrRunApplication,
  jazzhrFillApplication,
  jazzhrFillDisclosures,
  jazzhrTrackApplication,
};
