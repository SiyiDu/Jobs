import { runSinglePage } from "../shared/single-page.js";
import {
  profileFields,
  addressFields,
  disclosureFields,
} from "../shared/profile-fields.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsFindXPath, jobsUploadResume } from "../shared/dom-controls.js";
import { jobsFormatStreetAddress } from "../shared/profile-format.js";
// The BambooHR form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the custom questions), AI
// for remaining required answers, review and navigation.
async function bamboohrRunApplication(options) {
  return runSinglePage(options, {
    track: () => {
      void jobsReportJobTitle(bamboohrReadApplication().jobTitle);
    },
    prepare: (root, canProceed) =>
      JobsFormPipeline.settled(root, { canProceed }),
    onAbsent: () => options.setMessage(null),
    fill: bamboohrFillApplication,
    manualControls: [
      [`//textarea[not(@aria-hidden='true')]`, `../preceding-sibling::div`],
    ],
  });
}
function bamboohrMenu(name) {
  return `//select[@name='${name}']/preceding-sibling::div//*[self::button and @data-menu-id or @role='button' and @aria-haspopup='true']`;
}
async function bamboohrFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);

  const address = profile.addressData;
  const geo = addressFields(address);
  // The state is a menu for countries with regions, otherwise a text box;
  // it is replaced once the country is chosen.
  const stateMenu = () => jobsFindXPath(bamboohrMenu("state.value"));
  const stateText = () =>
    !stateMenu() && document.querySelector(`input[name='state.value']`);

  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#firstName`),
          person.lastName(`#lastName`),
          person.email(`#email`),
          person.phone(`#phone`),
          geo.country(bamboohrMenu("countryId.value"), {
            after: () =>
              JobsFormPipeline.settled(
                document.querySelector(
                  JobsPlatformConfig.structure.bamboohr.root,
                ) || document.body,
                { canProceed },
              ),
          }),
          geo.state(stateMenu),
          geo.stateText(stateText),
          {
            name: "street",
            find: `[name='streetAddress.value']`,
            answer: jobsFormatStreetAddress(address),
          },
          geo.city(`[name='city.value']`),
          geo.postalCode(`[name='zip.value']`),
          person.website(`#websiteUrl`),
          person.linkedin(`#linkedinUrl`),
          {
            name: "school",
            find: `#educationInstitutionName`,
            answer: profile.educationData[0]?.school,
          },
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(
          profile.resumeData,
          `//input[@name='resumeFileId']/preceding-sibling::div[1]//input[@type='file']`,
          true,
        ),
      disclosures: () => bamboohrFillDisclosures(profile.employmentData),
    },
    canProceed,
  );
}
function bamboohrReadApplication() {
  const jobTitle = document.querySelector(`h3`)?.textContent || ``;
  const match = window.location.href.match(
    /^(https:\/\/[^/]+\.bamboohr\.com\/careers)(?:\/(\d+))?/,
  );
  return {
    jobTitle,
    jobLink: match && match[2] ? `${match[1]}/${match[2]}` : ``,
    companyLink: match ? match[1] : ``,
  };
}
async function bamboohrFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  await JobsFormPipeline.bind([
    disclose("gender", bamboohrMenu(`genderId`)),
    disclose("race", bamboohrMenu(`ethnicityId`)),
    disclose("disability", bamboohrMenu(`disabilityId`)),
  ]);
}

export {
  bamboohrRunApplication,
  bamboohrFillApplication,
  bamboohrFillDisclosures,
};
