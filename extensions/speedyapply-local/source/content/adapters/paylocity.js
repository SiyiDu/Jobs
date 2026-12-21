import { fillBoundHistoryRows } from "../shared/history-rows.js";
import {
  disclosureFields,
  historyFields,
  addressFields,
  profileFields,
  skillsField,
  consentField,
} from "../shared/profile-fields.js";
import {
  jobsTrackSubmitAttempt,
  jobsWatchConfirmation,
} from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsFindXPath,
  jobsFindAllXPath,
  jobsFormNavigation,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import { jobsFormatProfileMonth } from "../shared/profile-format.js";
async function paylocityFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const list = (id) => () => document.getElementById(`acknowledgements.${id}`);
  await JobsFormPipeline.bind([
    disclose("gender", list(`eeoGender`)),
    disclose("race", list(`racialOrEthnicGroup`)),
    disclose("disability", list(`disability`)),
  ]);
}
async function paylocityFillInformationPage(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const upload = await section(`resume`, () =>
    paylocityUploadResume(profile.resumeData, canProceed),
  );
  if (upload === null || upload?.hold || !JobsPageActions.live(canProceed))
    return upload || { hold: "resume_upload_unconfirmed" };
  await section(`personal`, () => paylocityFillPersonalInformation(profile));
  await section(`employment`, () =>
    paylocityFillEmploymentHistory(profile.jobData, canProceed),
  );
  await section(`education`, () =>
    paylocityFillEducationHistory(profile.educationData, canProceed),
  );
}
async function paylocityFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  return paylocityAddEntries(
    `btnAddWorkHistory`,
    `work-history-group`,
    employmentEntries,
    (entry, group, index) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.company(
          `${group}//input[@data-automation-id='workHistoryCompanyName${index}']`,
        ),
        recordFields.title(
          `${group}//input[@data-automation-id='workHistoryPosition${index}']`,
          { name: "position" },
        ),
        recordFields.description(
          `${group}//textarea[@data-for='Responsibilities']`,
          { name: "responsibilities" },
        ),
        ...paylocityAddressFields(
          `public-candidate-work-history-address-${index}`,
          JobsProfileAnswers.historyLocation(entry),
        ),
        {
          name: "start-date",
          find: `${group}//input[@data-automation-id='txt-workHistory-startDate-${index}']`,
          answer:
            entry.startDate &&
            jobsFormatProfileMonth(entry.startDate, `MM/yyyy`),
        },
        {
          name: "end-date",
          find: `${group}//input[@data-automation-id='txt-workHistory-endDate-${index}']`,
          answer:
            entry.endDate && jobsFormatProfileMonth(entry.endDate, `MM/yyyy`),
        },
        {
          name: "current",
          find: () =>
            document.getElementById(
              `workHistory.currentlyWorkingHere.${index}`,
            ),
          checked:
            typeof entry.currentlyWorkHere === "boolean"
              ? entry.currentlyWorkHere
              : undefined,
        },
        {
          name: "contact-supervisor",
          find: `${group}//div[@id='workHistory.mayWeContactSupervisor.${index}']`,
          answer: JobsProfileAnswers.literalSpec(
            "supervisor_contact",
            typeof entry.mayContactSupervisor === "boolean"
              ? entry.mayContactSupervisor
                ? "Yes"
                : "No"
              : null,
          ),
        },
      ];
    },
    canProceed,
  );
}
async function paylocityFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  return paylocityAddEntries(
    `btnAddEducationHistory`,
    `education-history-group`,
    educationEntries,
    (entry, group, index) => {
      const recordFields = historyFields(entry);
      const answers = JobsProfileAnswers;
      return [
        recordFields.school(
          `${group}//input[@data-automation-id='educationHistoryName${index}']`,
        ),
        {
          name: "type",
          find: `${group}//div[@id='educationHistory.type.${index}']`,
          answer: answers.educationTypeSpec(entry),
        },
        recordFields.major(
          `${group}//input[@data-automation-id='educationHistoryAreaOfStudy${index}']`,
          { name: "area-of-study" },
        ),
        {
          name: "gpa",
          find: `${group}//input[@data-automation-id='educationHistoryGpa${index}']`,
          answer: (node) => {
            const expected = answers.resolve("GPA", {
              educationData: [entry],
            })?.answer;
            if (!/^\d+(?:\.\d+)?$/.test(expected || "")) return;
            if (!node.value || paylocityGpaRepairValue(node) === expected)
              return expected;
          },
          replace: true,
        },
        {
          name: "graduated",
          find: `${group}//div[@id='educationHistory.didYouGraduate.${index}']`,
          answer:
            entry.endDate &&
            answers.literalSpec(
              "graduated",
              answers.resolve("Have you graduated?", { educationData: [entry] })
                ?.answer,
            ),
        },
        {
          name: "degree",
          find: `${group}//div[@id='educationHistory.degreeId.${index}']`,
          answer: entry.endDate && answers.degreeSpec(entry),
        },
        {
          name: "graduation-date",
          find: `${group}//input[@data-automation-id='txt-educationHistory-graduationDate-${index}']`,
          answer:
            entry.endDate && jobsFormatProfileMonth(entry.endDate, `MM/yyyy`),
        },
      ];
    },
    canProceed,
  );
}
function paylocityGpaRepairValue(node) {
  const error = node
    .closest(".form-group.form-error")
    ?.querySelector(":scope > .type-footnote.show");
  if (!error) return;
  return node.value.trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*\d+(?:\.\d+)?$/)?.[1];
}
async function paylocityRepairInformationPage() {
  // A resume preserves the populated draft, including manual history entries.
  // Only change a rejected GPA whose numeric grade is already on the page.
  await JobsFormPipeline.bind(
    [
      ...document.querySelectorAll(
        '.education-history-group input[data-automation-id^="educationHistoryGpa"]',
      ),
    ].map((node) => ({
      name: "gpa-format",
      find: () => node,
      answer: paylocityGpaRepairValue,
      replace: true,
    })),
  );
}
// The resume is uploaded as an attachment only, not used to prefill the form.
async function paylocityUploadResume(resume, canProceed = () => true) {
  const input = /** @type {HTMLInputElement|null} */ (
    document.querySelector("#btn-resume")
  );
  const widget = input || document.querySelector("#remove-resume");
  if (!widget) return;
  const region = widget.closest(".section-wrapper") || widget.parentElement;
  const reader = JobsControlFields.create(document);
  const hold = { hold: "resume_upload_unconfirmed" };
  const rejected = () => {
    const error = region?.querySelector(".form-error .type-footnote.show");
    return error && reader.visible(error);
  };
  if (!input) return rejected() ? hold : undefined;
  const selected = input.files?.[0];
  if (!selected && !resume?.resumeBase64) return;
  const filename = selected?.name || resume.fileName;
  await JobsFormPipeline.bind([
    {
      name: "fill-from-resume",
      find: `#useAttachedResumeToFillOutApplication`,
      checked: false,
    },
  ]);
  if (!JobsPageActions.live(canProceed) || !input.isConnected) return hold;
  if (!selected) jobsUploadResume(resume, () => input);
  // The uploaded state replaces the picker with a filename and a Remove
  // button. A selection or an error message containing the name is not an ACK.
  const outcome = await JobsDOMWait.until(
    () => {
      if (!JobsPageActions.live(canProceed) || !region?.isConnected)
        return hold;
      if (rejected()) return hold;
      const remove = region.querySelector("#remove-resume");
      const label = remove?.closest(".rounded-box")?.querySelector(".no-wrap");
      return remove &&
        reader.visible(remove) &&
        label &&
        reader.visible(label) &&
        label.textContent.trim() === filename
        ? { ready: true }
        : null;
    },
    { timeout: 30000 },
  );
  if (!outcome?.ready) return hold;
}
function paylocityAddressFields(prefix, address) {
  const geo = addressFields(address);
  const answers = JobsProfileAnswers,
    search = (name) =>
      `//div[@data-automation-id='${prefix}-${name}-input-base']`;
  return [
    geo.country(search(`country`)),
    {
      // A street search: choosing the Profile's suggestion also fills the
      // city, region and postal code the page derives from it.
      name: "address1",
      find: `[data-automation-id='${prefix}-address-1']`,
      answer: answers.streetAddressSpec(address),
    },
    geo.address2(`[data-automation-id='${prefix}-address-2']`),
    geo.city(
      `//input[@data-automation-id='${prefix}-city' or @data-automation-id='${prefix}-locality']`,
    ),
    geo.postalCode(
      `//input[@data-automation-id='${prefix}-zip' or @data-automation-id='${prefix}-postal-code']`,
    ),
    geo.state(search(`us-state`)),
    geo.county(`[data-automation-id='${prefix}-county']`),
  ];
}
async function paylocityFillPersonalInformation(profile) {
  const person = profileFields(profile);
  await JobsFormPipeline.bind([
    person.firstName(`[data-automation-id='infoFirstName']`),
    person.lastName(`[data-automation-id='infoLastName']`),
    person.preferredName(`[data-automation-id='infoPreferredName']`),
    person.email(`[data-automation-id='infoEmail']`),
    person.phone(`[data-automation-id='infoCellPhone']`, {
      name: "cell-phone",
    }),
    person.phone(`[data-automation-id='infoPhone']`),
    ...paylocityAddressFields("public-site-address", profile.addressData),
    person.linkedin(`[data-automation-id='infoLinkedIn']`),
    skillsField(
      () => document.getElementById(`info.skills`)?.closest(`.react-tagsinput`),
      profile.skillsData || [],
    ),
  ]);
}
// Structure: one history group per Profile entry, added with the page's button.
async function paylocityAddEntries(
  button,
  group,
  entries,
  bindings,
  canProceed = () => true,
) {
  const add = `[data-automation-id='${button}']`;
  const path = `//div[contains(@class, '${group}')]`;
  const rows = () => jobsFindAllXPath(path);
  if (!document.querySelector(add) && !rows().length) return;
  return fillBoundHistoryRows({
    entries,
    rows,
    canProceed,
    add: () => JobsPageActions.click(document.querySelector(add)),
    bindings: (entry, index) =>
      bindings(entry, `(${path})[${index + 1}]`, index),
  });
}
async function paylocityFillAcknowledgements() {
  await JobsFormPipeline.bind([
    consentField("acknowledgement", `#applyAcknowledgement`),
  ]);
}
// Each Paylocity page runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (work authorization, veteran status and the
// screening pages), AI for remaining required answers, review and navigation.
async function paylocityRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const run = async (fill, repairOnResume = undefined) => {
    void jobsReportJobTitle(paylocityReadApplication().jobTitle);
    const profile = await getProfile();
    await JobsFormPipeline.settled(pageFacts.root() || document.body);
    await JobsAutomatic.advance({
      profile,
      setMessage,
      ...jobsFormNavigation("paylocity", pageFacts.root(), autofillSettings),
      fill: fill && ((canProceed) => fill(profile, canProceed)),
      repairOnResume,
    });
  };
  jobsWaitForCssNodes(JobsPlatformConfig.structure.paylocity.infoRoot).then(
    () => run(paylocityFillInformationPage, paylocityRepairInformationPage),
  );
  jobsWatchCssPresence(
    `#pcty-wr-apply-screeners,#pcty-wr-apply-references,#pcty-wr-expanded-identity-page`,
    async () => {
      await jobsMountManualAnswerControls(context, [[`//textarea`, `..`]]);
      await run(null);
    },
  );
  jobsWaitForCssNodes(JobsPlatformConfig.structure.paylocity.eeoRoot).then(() =>
    run((profile) => paylocityFillDisclosures(profile.employmentData)),
  );
  jobsWaitForCssNodes(JobsPlatformConfig.structure.paylocity.reviewRoot).then(
    () => run(paylocityFillAcknowledgements),
  );
  if (autofillSettings.saveApplications) {
    jobsTrackSubmitAttempt(
      JobsPlatformConfig.structure.paylocity.submit,
      paylocityReadApplication(),
      context.signal,
    );
    jobsWatchConfirmation("paylocity", paylocityReadApplication);
  }
}
function paylocityReadApplication() {
  const allJobs = /** @type {Element} */ (
      jobsFindXPath(`//a[contains(text(),'View All Jobs')]`)
    )?.getAttribute(`href`),
    jobId = window.location.href.match(
      /^https:\/\/recruiting\.paylocity\.com\/Recruiting\/Jobs\/([^/]+)\/([^/]+)/,
    )?.[2];
  return {
    jobTitle:
      jobsFindXPath(`//span[contains(@class,'job-apply-title')]/span`)
        ?.textContent || ``,
    jobLink: jobId
      ? `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${jobId}`
      : ``,
    companyLink: allJobs ? `https://recruiting.paylocity.com${allJobs}` : ``,
  };
}

export {
  paylocityFillDisclosures,
  paylocityFillInformationPage,
  paylocityFillEmploymentHistory,
  paylocityFillEducationHistory,
  paylocityRepairInformationPage,
  paylocityUploadResume,
  paylocityFillPersonalInformation,
  paylocityAddEntries,
  paylocityFillAcknowledgements,
  paylocityRunApplication,
};
