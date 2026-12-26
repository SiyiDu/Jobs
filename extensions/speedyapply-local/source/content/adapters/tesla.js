import { fillBoundHistoryRows } from "../shared/history-rows.js";
import {
  historyFields,
  profileFields,
  addressFields,
  consentField,
  signatureField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { formSteps } from "../shared/step-watcher.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";
// Each Tesla step runs as one page pipeline: declared Profile facts and
// acknowledgements, then the rules (the legal questions, veteran status),
// AI for remaining required answers, review and navigation.
async function teslaRunApplication(options) {
  const { autofillSettings } = options;
  const step = formSteps("tesla", options, {
    read: teslaReadApplication,
    closest: JobsPlatformConfig.structure.tesla.root,
    manualControls: [["//textarea", "../preceding-sibling::label"]],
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
      websites: () => {
        const add = `//div[contains(@class,'ProfileLink')]//span[contains(@class,'Add')]/..`;
        const rows = () => [
          ...document.querySelectorAll('div[class*="ProfileLink_"]:has(input)'),
        ];
        if (!rows().length && !jobsFindXPath(add)) return;
        return fillBoundHistoryRows({
          entries: jobsProfileWebsiteEntries(profile.websiteData),
          rows,
          canProceed,
          add: jobsFindXPath(add) ? () => jobsClick(add, true) : undefined,
          bindings: (entry, _, row) => [
            historyFields(entry).url(() => row.querySelector("input")),
            {
              name: "website-type",
              find: () => row.querySelector("select"),
              answer: answers.websiteTypeSpec(entry.url, profile.websiteData),
            },
          ],
        });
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
