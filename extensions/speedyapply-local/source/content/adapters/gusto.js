import { runSinglePage } from "../shared/single-page.js";
import { profileFields } from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsFindXPath, jobsUploadResume } from "../shared/dom-controls.js";
// The Gusto form runs as one page pipeline: declared Profile facts, then the
// rules, AI for remaining required answers, review and navigation.
async function gustoRunApplication(options) {
  const { autofillSettings } = options;
  runSinglePage(options, {
    track: () => {
      void jobsReportJobTitle(gustoReadApplication().jobTitle);
    },
    fill: gustoFillApplication,
    manualControls: [
      [
        `//textarea[@id='job_applicant_additional_information']`,
        `../preceding-sibling::label`,
      ],
      [
        `//input[contains(@name, 'custom_form') and contains(@name, '[text]') and @type='text' and not(contains(@placeholder, 'optional'))]`,
        `../../label`,
      ],
    ],
  });
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("gusto", gustoReadApplication);
}
async function gustoFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#job_applicant_first_name`),
          person.lastName(`#job_applicant_last_name`),
          person.email(`#job_applicant_email`),
          person.phone(`#job_applicant_phone`),
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(profile.resumeData, `#job_applicant_resume`),
    },
    canProceed,
  );
}
function gustoReadApplication() {
  const posting = /** @type {HTMLAnchorElement} */ (
      jobsFindXPath(`//li[2]//a`)
    ),
    company = /** @type {HTMLAnchorElement} */ (jobsFindXPath(`//li[1]//a`));
  return {
    jobTitle: posting?.textContent || ``,
    jobLink:
      posting?.href ||
      window.location.href.match(
        /(https:\/\/jobs\.gusto\.com\/postings\/[^/]+-[a-f0-9-]+)/,
      )?.[1] ||
      ``,
    companyLink: company?.href || ``,
  };
}

export { gustoRunApplication, gustoFillApplication };
