import { runSinglePage } from "../shared/single-page.js";
import { profileFields } from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  jobsPageSignal,
  jobsFindXPath,
  jobsUploadResume,
} from "../shared/dom-controls.js";
// The Dover form runs as one page pipeline: declared Profile facts, then the
// rules, AI for remaining required answers, review and navigation.
function doverRunApplication(options) {
  return runSinglePage(options, {
    manualControls: [
      [
        `//div[contains(text(),'Apply')]/following-sibling::form//textarea[not(@aria-hidden='true')]`,
        `ancestor::*[contains(@class, 'MuiBox-root')][1]`,
      ],
    ],
    track: (record) => doverTrackApplication(record, options.doverCompany),
    fill: doverFillApplication,
  });
}
async function doverFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`[name='firstName']`),
          person.lastName(`[name='lastName']`),
          person.linkedin(`[name='linkedinUrl']`),
          person.email(`[name='email']`),
          person.phone(`[name='phoneNumber']`),
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(
          profile.resumeData,
          `//div[contains(text(),'Resume')]/following-sibling::div//input[@type='file']`,
          true,
        ),
    },
    canProceed,
  );
}
async function doverTrackApplication(record = true, company = "") {
  const titleUrl = location.href;
  const signal = jobsPageSignal();
  const heading = jobsFindXPath(
      `//a[img]/../following-sibling::div[1]/div | //img/../following-sibling::div[1]/div`,
    ),
    logo = /** @type {HTMLAnchorElement} */ (jobsFindXPath(`//a[img]`)),
    board = /** @type {HTMLAnchorElement} */ (
      jobsFindXPath(`//a[@href='https://dover.com']/following::a[1]`)
    );
  // The receipt names the job in its title once the page has rendered.
  if (record && !company)
    await JobsDOMWait.until(() => document.title.includes(` at `), {
      timeout: 2000,
      signal,
    });
  if (signal?.aborted || titleUrl !== location.href) return;
  const companyName =
      company ||
      document.title.match(/^Apply for .+ at (.+)$/i)?.[1]?.trim() ||
      "",
    jobTitle = heading?.textContent || ``;
  let companyLink = ``;
  if (logo?.href) companyLink = logo.href;
  else if (board?.href)
    companyLink = board.href.endsWith(`/audit`)
      ? board.href.slice(0, -6)
      : board.href;
  const jobLink =
    window.location.href.match(
      /^(https:\/\/(?:app\.dover\.(?:io|com)\/apply|jobs\.dover\.com)\/[^/?#]+\/[a-f0-9-]+)(?:[/?#]|$)/,
    )?.[1] || ``;
  jobsWatchConfirmation(
    "dover",
    {
      jobTitle,
      jobLink,
      companyLink,
      companyName,
    },
    record,
  );
}
export { doverRunApplication, doverFillApplication, doverTrackApplication };
