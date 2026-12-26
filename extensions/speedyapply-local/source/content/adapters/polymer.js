import { runSinglePage } from "../shared/single-page.js";
import { profileFields } from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsUploadResume } from "../shared/dom-controls.js";
// The Polymer form runs as one page pipeline: declared Profile facts, then
// the rules, AI for remaining required answers, review and navigation.
function polymerRunApplication(options) {
  return runSinglePage(options, {
    manualControls: [
      [`//div[@id='apply']//form//textarea`, `preceding-sibling::div`],
    ],
    track: polymerTrackApplication,
    fill: polymerFillApplication,
  });
}
async function polymerFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  const address = profile.addressData;
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.fullName(`#inputName`),
          person.email(`#inputEmailaddress`),
          person.phone(`#inputPhonenumber`),
          {
            name: "location",
            find: `#inputLocation`,
            answer: `${address.city}${address.state ? `, ${address.state}` : ``}, ${address.country}`,
          },
          person.linkedin(`#inputLinkedInprofile`),
          person.github(`#inputGitHubprofile`),
          person.twitter(`#inputTwitterprofile`),
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(profile.resumeData, `#file`),
    },
    canProceed,
  );
}
async function polymerTrackApplication(record = true) {
  const jobTitle = document.querySelector(`.title`)?.textContent || ``,
    website = /** @type {HTMLAnchorElement} */ (
      document.querySelector(`.header__website`)
    )?.href,
    url = window.location.href,
    jobLink = url.match(/(https:\/\/jobs\.polymer\.co\/[^/]+\/\d+)/)?.[1] || ``;
  let companyLink = ``;
  if (website) {
    const site = new URL(website);
    companyLink = site.origin + site.pathname;
  } else
    companyLink = url.match(/(https:\/\/jobs\.polymer\.co\/[^/]+)/)?.[1] || ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("polymer", {
    jobTitle,
    jobLink,
    companyLink,
  });
}
export {
  polymerRunApplication,
  polymerFillApplication,
  polymerTrackApplication,
};
