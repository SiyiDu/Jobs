import {
  addressFields,
  profileFields,
  disclosureFields,
  signatureField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsFindAllXPath,
  jobsFindXPath,
  jobsFormNavigation,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
import { jobsFormatToday } from "../shared/profile-format.js";
// Each Jobvite step runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the other questions), AI
// for remaining required answers, review and navigation.
async function jobviteRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const step = (found, fill) =>
    found.then(async ([node]) => {
      const profile = await getProfile();
      await jobsMountManualAnswerControls(context, [
        [
          `//form[contains(@name, 'applyForm')]//textarea`,
          `../preceding-sibling::label`,
        ],
      ]);
      const root =
        node.closest(JobsPlatformConfig.structure.jobvite.root) || node;
      await JobsFormPipeline.settled(root);
      await JobsAutomatic.advance({
        root,
        profile,
        setMessage,
        ...jobsFormNavigation("jobvite", root, autofillSettings),
        fill: (current) => fill(profile, current),
      });
    });
  step(
    jobsWaitForCssNodes(JobsPlatformConfig.structure.jobvite.consentRoot),
    jobviteSelectConsentCountry,
  );
  step(
    jobsWaitForXPathNodes(JobsPlatformConfig.structure.jobvite.firstRootXPath),
    jobviteFillPersonalInformation,
  );
  step(
    jobsWaitForXPathNodes(JobsPlatformConfig.structure.jobvite.secondRootXPath),
    jobviteFillDisclosures,
  );
  step(
    jobsWaitForXPathNodes(JobsPlatformConfig.structure.jobvite.thirdRootXPath),
    jobviteFillDisclosures,
  );
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("jobvite", jobviteReadApplication);
}
async function jobviteSelectConsentCountry(profile) {
  await JobsFormPipeline.bind([
    addressFields(profile.addressData).country(`#jv-country-select`),
  ]);
}
async function jobviteFillPersonalInformation(profile) {
  const person = profileFields(profile);
  if (profile.resumeData?.resumeBase64) {
    jobsUploadResume(profile.resumeData, `(//input[@type='file'])[1]`, true);
    // The resume parser prefills the form; its spinner hides when it is done.
    await JobsDOMWait.until(
      () =>
        jobsFindXPath(
          `//span[@class='jv-spinner ng-hide' and @ng-show='resumeLoading']`,
        ),
      { timeout: 30000 },
    );
  }
  const name = profile.nameData,
    geo = addressFields(profile.addressData);
  const input = (caption) =>
    `//label[contains(text(),'${caption}')]/following-sibling::div/input`;
  await JobsFormPipeline.bind([
    person.firstName(`input[autocomplete='given-name']`),
    person.lastName(`input[autocomplete='family-name']`),
    {
      name: "preferred-name",
      find: input(`Preferred`),
      answer: name.preferredName && name.firstName,
    },
    person.email(`input[autocomplete='email']`),
    geo.street(
      `//label[contains(text(),'Address') and not(contains(text(),'Email'))]/following-sibling::div/input`,
    ),
    geo.city(input(`City`)),
    geo.state(
      `//label[contains(text(),'State')]/following-sibling::div//select`,
    ),
    geo.country(
      `//label[contains(text(),'Country')]/following-sibling::div//select`,
    ),
    geo.postalCode(`input[autocomplete='postal-code']`),
    person.phone(`input[autocomplete='tel']`),
    person.linkedin(input(`LinkedIn`)),
  ]);
}
// Each signature on the step takes today's date and the full name.
async function jobviteFillDisclosures(profile) {
  const disclose = disclosureFields(profile.employmentData);
  const first =
    (...finds) =>
    () =>
      finds.map((find) => jobsFindXPath(find)).find(Boolean) || null;
  await JobsFormPipeline.bind([
    disclose(
      "gender",
      first(
        `//input[@name='gender'] | //legend[contains(text(),'Gender')]/following-sibling::label/input`,
        `//label[contains(text(),'gender')]/following-sibling::div//select`,
      ),
    ),
    disclose(
      "hispanic",
      `//legend[contains(text(),'Hispanic or Latino')]/following-sibling::label/input`,
    ),
    disclose("race", "select[name='input-race']"),
    disclose("disability", `//input[contains(@value,'disability')]`),
    ...jobsFindAllXPath(`//input[@type='date']`).map((node, index) => ({
      name: `signature-date-${index}`,
      find: () => node,
      answer: jobsFormatToday(`yyyy-MM-dd`),
    })),
    ...jobsFindAllXPath(
      `//label[contains(text(),'Name')]/following-sibling::div/input`,
    ).map((node, index) =>
      signatureField(`signature-name-${index}`, () => node, profile.nameData),
    ),
  ]);
}
function jobviteReadApplication() {
  const script = jobsFindXPath(
    `//script[@type='text/javascript' and contains(., 'function getCompanyName()')]`,
  )?.textContent;
  const companyName = script
    ? script.match(/return\s+['"](.+?)['"]/)?.[1] || ``
    : document.title.replace(/\s*Careers\s*$/i, ``).trim();
  const url = window.location.href;
  return {
    jobTitle: ``,
    jobLink:
      url.match(
        /^(https:\/\/jobs\.jobvite\.com\/[^/]+\/job\/[^/]+)(\/.*)?/,
      )?.[1] || ``,
    companyLink:
      url.match(/^(https:\/\/jobs\.jobvite\.com\/[^/]+)\/.*/)?.[1] || ``,
    companyName,
  };
}

export {
  jobviteRunApplication,
  jobviteSelectConsentCountry,
  jobviteFillPersonalInformation,
  jobviteFillDisclosures,
};
