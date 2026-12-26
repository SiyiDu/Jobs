import {
  profileFields,
  addressFields,
  consentField,
  signatureField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { runFormStep } from "../shared/step-watcher.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";
// Each Tesla step runs as one page pipeline: declared Profile facts and
// acknowledgements, then the rules (the legal questions, veteran status),
// AI for remaining required answers, review and navigation.
async function teslaRunApplication(options) {
  const { autofillSettings, ctx: context } = options;
  const step = (selector, fill) =>
    jobsWaitForCssNodes(selector).then(async ([root]) => {
      void jobsReportJobTitle(teslaReadApplication().jobTitle);
      await jobsMountManualAnswerControls(context, [
        [`//textarea`, `../preceding-sibling::label`],
      ]);
      return runFormStep("tesla", options, fill, {
        visible: () => root.isConnected,
        findRoot: () =>
          root.closest(JobsPlatformConfig.structure.tesla.root) || root,
      });
    });
  step(
    JobsPlatformConfig.structure.tesla.personalRoot,
    teslaFillPersonalInformation,
  );
  step(JobsPlatformConfig.structure.tesla.jobRoot, null);
  step(JobsPlatformConfig.structure.tesla.legalRoot, teslaFillLegalPage);
  step(JobsPlatformConfig.structure.tesla.eeoRoot, teslaFillDisclosures);
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("tesla", teslaReadApplication);
}
async function teslaFillPersonalInformation(profile, canProceed = () => true) {
  const person = profileFields(profile);
  const name = profile.nameData,
    answers = JobsProfileAnswers;
  return JobsFormPipeline.sections(
    {
      personal: () =>
        JobsFormPipeline.bind([
          person.firstName(`input[name='personal.firstName']`),
          person.lastName(`input[name='personal.lastName']`),
          {
            name: "preferred-name",
            find: `input[name='personal.preferredName']`,
            answer:
              name.preferredName &&
              name.preferredFirstName + ` ` + name.preferredLastName,
          },
          person.phone(`input[name='personal.phone']`),
          person.phoneType(`select[name='personal.phoneType']`),
          person.email(`input[name='personal.email']`),
          addressFields(profile.addressData).country(
            `select[name='personal.country']`,
          ),
        ]),
      resume:
        profile.resumeData?.resumeBase64 &&
        (() =>
          jobsUploadResume(
            profile.resumeData,
            `input[name='personal.resume']`,
          )),
      websites: async () => {
        // Structure: one profile-link row per website, added with the page's button.
        const links = jobsProfileWebsiteEntries(profile.websiteData).map(
            (entry) => entry.url,
          ),
          row = (index) =>
            `//div[contains(@class,'ProfileLink_')][${index + 1}]`;
        for (
          let index = 0;
          index < links.length && JobsPageActions.live(canProceed);
          index++
        ) {
          if (!jobsFindXPath(row(index))) {
            if (
              !jobsClick(
                `//div[contains(@class,'ProfileLink')]//span[contains(@class,'Add')]/..`,
                true,
              )
            )
              break;
            if (
              !(await JobsDOMWait.until(() => jobsFindXPath(row(index)), {
                timeout: 5000,
              }))
            )
              break;
          }
          await JobsFormPipeline.bind([
            {
              name: "website",
              find: `${row(index)}//input`,
              answer: links[index],
            },
            {
              name: "website-type",
              find: `${row(index)}//select`,
              answer: answers.websiteTypeSpec(
                links[index],
                profile.websiteData,
              ),
            },
          ]);
        }
      },
    },
    canProceed,
  );
}
async function teslaFillLegalPage(profile) {
  await JobsFormPipeline.bind([
    consentField("acknowledgment", `input[name='legal.legalAcknowledgment']`),
    signatureField(
      "acknowledgment-name",
      `input[name='legal.legalAcknowledgmentName']`,
      profile.nameData,
    ),
  ]);
}
// The acknowledgement is enabled once its disclaimer is scrolled to the end.
async function teslaFillDisclosures(profile) {
  const disclaimer = /** @type {Element} */ (
    jobsFindXPath(`//div[contains(@class,'Disclaimer_')]`)
  );
  if (disclaimer) disclaimer.scrollTop = disclaimer.scrollHeight;
  if (document.querySelector(`input[name='eeo.eeoAcknowledgment']`))
    await JobsDOMWait.until(
      () =>
        document.querySelector(
          `input[name='eeo.eeoAcknowledgment']:not([disabled])`,
        ),
      { timeout: 5000 },
    );
  const disclose = disclosureFields(profile.employmentData);
  await JobsFormPipeline.bind([
    consentField(
      "acknowledgment",
      `input[name='eeo.eeoAcknowledgment']:not([disabled])`,
    ),
    disclose("gender", `select[name='eeo.eeoGender']`),
    disclose("race", `select[name='eeo.eeoRaceEthnicity']`),
    disclose("disability", `select[name='eeo.eeoDisabilityStatus']`),
    signatureField(
      "disability-name",
      `input[name='eeo.eeoDisabilityStatusName']`,
      profile.nameData,
    ),
  ]);
}
function teslaReadApplication() {
  const match = window.location.pathname.match(
    /^(\/careers\/search\/job\/)apply\/(\d+)\/?$/,
  );
  return {
    jobTitle:
      jobsFindXPath(`//p[contains(@class,'JobTitle_')]`)?.textContent || ``,
    jobLink: match ? `${location.origin}${match[1]}${match[2]}` : "",
    companyLink: `https://www.tesla.com/`,
  };
}

export {
  teslaRunApplication,
  teslaFillPersonalInformation,
  teslaFillLegalPage,
  teslaFillDisclosures,
};
