import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsPageSession } from "../../../src/custom/control-content.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import {
  jobsWaitForConfirmation,
  jobsClick,
  jobsFillAccount,
  jobsFindXPath,
  jobsStepNavigation,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsWatchAttribute,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import { jobsFormatHistoryDate } from "../shared/profile-format.js";
async function dayforceFillLogin(
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  return jobsFillAccount(
    [
      { find: `#loginForm #email`, value: accountSettings.accountEmail },
      { find: `#loginForm #password`, value: accountSettings.accountPassword },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function dayforceFillRegistration(
  profile,
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const result = await jobsFillAccount(
    [
      {
        find: `#registrationForm #firstName`,
        value: profile.nameData.firstName,
        credential: false,
      },
      {
        find: `#registrationForm #lastName`,
        value: profile.nameData.lastName,
        credential: false,
      },
      {
        find: `#registrationForm #emailAddress`,
        value: accountSettings.accountEmail,
      },
      {
        find: `#registrationForm #confirmEmailAddress`,
        value: accountSettings.accountEmail,
      },
      {
        find: `#registrationForm #password`,
        value: accountSettings.accountPassword,
      },
      {
        find: `#registrationForm #confirmPassword`,
        value: accountSettings.accountPassword,
      },
    ],
    { canProceed, onFields, ...writeOptions },
  );
  return result;
}
async function dayforceFillApplication(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const resume = await section(`resume`, async () => {
    const done = `//div[@test-id='upload-file-item-test']//div[contains(@class, 'ant-upload-list-item-done')]`;
    if (jobsFindXPath(done) || !profile.resumeData?.resumeBase64) return;
    jobsUploadResume(
      profile.resumeData,
      `//input[@id='jobPostingApplication_files_resume']`,
      true,
    );
    if (
      !(await JobsDOMWait.until(
        () => !JobsPageActions.live(canProceed) || jobsFindXPath(done),
        { timeout: 30000 },
      ))
    )
      return { hold: "Resume upload not confirmed" };
  });
  await section(`personal`, () => dayforceFillPersonalInformation(profile));
  const education = await section(`education`, () =>
    dayforceFillRecords(
      `educationHistory`,
      `educationhistory`,
      profile.educationData,
      ["school", "fieldOfStudy"],
      (entry, index) => {
        const { graduated } = educationHistory(entry);
        const incomplete = graduated === undefined ? undefined : !graduated;
        const field = (name) =>
          `#jobPostingApplication_educationHistory_${index}_${name}`;
        return [
          { name: "degree", find: field(`degreeName`), answer: entry.degree },
          {
            name: "major",
            find: field(`majorName`),
            answer: entry.fieldOfStudy,
          },
          { name: "school", find: field(`schoolName`), answer: entry.school },
          {
            name: "start",
            find: field(`effectiveStart`),
            answer: jobsFormatHistoryDate(entry.startDate),
          },
          {
            name: "end",
            find: field(`effectiveEnd`),
            answer: jobsFormatHistoryDate(
              entry.graduationDate || entry.endDate,
            ),
          },
          {
            name: "not-completed",
            find: field(`notCompleted`),
            checked: incomplete,
          },
        ];
      },
      canProceed,
    ),
  );
  const employment = await section(`employment`, () =>
    dayforceFillRecords(
      `workHistory`,
      `workhistory`,
      profile.jobData,
      ["company", "jobTitle"],
      (entry, index) => {
        const location = JobsProfileAnswers.historyLocation(entry);
        const field = (name) =>
          `#jobPostingApplication_workHistory_${index}_${name}`;
        return [
          { name: "title", find: field(`title`), answer: entry.jobTitle },
          {
            name: "company",
            find: field(`companyName`),
            answer: entry.company,
          },
          {
            name: "start",
            find: field(`effectiveStart`),
            answer: jobsFormatHistoryDate(entry.startDate),
          },
          {
            name: "end",
            find: field(`effectiveEnd`),
            answer: entry.currentlyWorkHere
              ? undefined
              : jobsFormatHistoryDate(entry.endDate),
          },
          {
            name: "current",
            find: field(`isCurrent`),
            checked: entry.currentlyWorkHere === true ? true : undefined,
          },
          {
            name: "country",
            find: field(`countryCode`),
            answer: JobsProfileAnswers.countrySpec(location.country),
            after: async (_node, live) => {
              if (!location.state) return;
              await JobsDOMWait.until(
                () => {
                  const state = document.querySelector(field(`stateCode`));
                  return (
                    !JobsPageActions.live(live) ||
                    !state ||
                    (!state.matches(':disabled, [aria-disabled="true"]') &&
                      !state.closest(".ant-select-disabled"))
                  );
                },
                { timeout: 5000 },
              );
            },
          },
          {
            name: "state",
            find: field(`stateCode`),
            answer: JobsProfileAnswers.regionSpec(
              location.state,
              location.country,
            ),
          },
          { name: "city", find: field(`city`), answer: location.city },
          {
            name: "description",
            find: field(`description`),
            answer: entry.description,
          },
        ];
      },
      canProceed,
    ),
  );
  return [resume, education, employment].find((result) => result?.hold);
}
async function dayforceFillPersonalInformation(profile) {
  const name = profile.nameData,
    address = profile.addressData,
    answers = JobsProfileAnswers,
    field = (id) => `#jobPostingApplication_personalInfo_${id}`;
  await JobsFormPipeline.bind([
    { name: "email", find: field(`email`), answer: profile.contactData.email },
    {
      name: "confirm-email",
      find: field(`confirmEmail`),
      answer: profile.contactData.email,
    },
    { name: "first-name", find: field(`firstName`), answer: name.firstName },
    {
      name: "middle-name",
      find: field(`middleName`),
      answer: name.middleName,
    },
    { name: "last-name", find: field(`lastName`), answer: name.lastName },
    {
      name: "linkedin",
      find: field(`linkedInURL`),
      answer: profile.websiteData.linkedin,
    },
    {
      name: "phone-country",
      find: `[test-id="personal-info-mobile-phone-dropdown"] input`,
      answer: answers.countrySpec(address.country),
    },
    {
      name: "mobile-phone",
      find: field(`mobilePhone`),
      answer: profile.contactData.phoneNumber,
    },
    {
      name: "country",
      find: field(`countryCode`),
      answer: answers.countrySpec(address.country),
    },
    {
      name: "state",
      find: field(`stateCode`),
      answer: answers.regionSpec(address.state, address.country),
    },
    { name: "address1", find: field(`address1`), answer: address.line1 },
    { name: "address2", find: field(`address2`), answer: address.line2 },
    { name: "city", find: field(`city`), answer: address.city },
    {
      name: "postal-code",
      find: field(`postalCode`),
      answer: address.postalCode,
    },
    {
      name: "source",
      find: field(`candidateSource`),
      answer: answers.recruitingSourceSpec(profile),
    },
  ]);
  jobsClick(`[test-id="personal-info-update-button"]`);
}
// Read saved records before opening the editor. A record whose identity the
// page doesn't expose needs review; removing it would discard manual details.
async function dayforceFillRecords(
  form,
  record,
  entries,
  keys,
  bindings,
  canProceed = () => true,
) {
  if (!entries?.length) return;
  const editor = () =>
    [...document.querySelectorAll(`form[id^="${form}-"]`)].find((node) =>
      node.querySelector(
        `input:not([type="hidden"]),textarea,select,[test-id="${form}-update-button"],[test-id="${form}-cancel-button"]`,
      ),
    );
  const review = {
    hold: "Review the Dayforce history section",
    manualReview: true,
  };
  if (editor()) return review;
  const saved = () => [
    ...document.querySelectorAll(`[test-id="${record}-record"]`),
  ];
  const add = () => document.querySelector(`[test-id="add-${record}-record"]`);
  if (!saved().length && !add()) return;
  const normalize = (value) =>
    String(value || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  const matched = new Set();
  for (const row of saved()) {
    const labels = new Set(
      [row, ...row.querySelectorAll("*")].map((el) =>
        normalize(el.textContent),
      ),
    );
    const possible = entries.filter((entry) =>
      keys.every((key) => entry[key] && labels.has(normalize(entry[key]))),
    );
    if (possible.length !== 1 || matched.has(possible[0])) return review;
    matched.add(possible[0]);
  }
  for (const entry of entries.filter((item) => !matched.has(item))) {
    const before = saved().length;
    if (
      !JobsPageActions.live(canProceed) ||
      editor() ||
      !JobsPageActions.click(add())
    )
      return review;
    const open = await JobsDOMWait.until(editor, { timeout: 5000 });
    const index = open?.id.slice(form.length + 1);
    if (!open || !/^\d+$/.test(index)) return review;
    const current = () => canProceed() && editor() === open;
    await JobsFormPipeline.bind(bindings(entry, index), {
      canProceed: current,
    });
    if (
      !JobsPageActions.live(current) ||
      !JobsPageActions.click(
        open.querySelector(`[test-id="${form}-update-button"]`),
      )
    )
      return review;
    if (
      !(await JobsDOMWait.until(
        () => editor() !== open && saved().length > before,
        { timeout: 5000 },
      ))
    )
      return review;
  }
}
// One EEO rule for every ATS; this form's own options decide the wording.
async function dayforceFillEqualOpportunity({ employmentData: employment }) {
  const eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    {
      name: "ethnicity",
      find: `[test-id='personal-info-ethnicity-dropdown'] input`,
      answer: eeo(`race`, employment),
    },
    {
      name: "gender",
      find: `[test-id='personal-info-gender-dropdown'] input`,
      answer: eeo(`gender`, employment),
    },
  ]);
}
async function dayforceFillDisability({ employmentData: employment }) {
  // Keep this step's labelled native question; never find a global Yes/No.
  await JobsFormPipeline.bind([
    {
      name: "disability",
      find: `//label[contains(., 'disability')]//input[@type='radio' or @type='checkbox']`,
      answer: JobsProfileAnswers.eeoSpec(`disability`, employment),
    },
  ]);
}
// Each Dayforce step runs as one page pipeline: declared Profile facts,
// history and disclosures, then the rules (veteran status and the
// questionnaires), AI for remaining required answers, review and navigation.
// Sign-in and registration take the saved account.
async function dayforceRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  ctx: context,
}) {
  const run = async (fill) => {
    void jobsReportJobTitle(dayforceReadApplication().jobTitle);
    const profile = await getProfile();
    await JobsFormPipeline.settled(JobsPageSession?.root() || document.body);
    await JobsAutomatic.advance({
      profile,
      setMessage,
      ...jobsStepNavigation(
        autofillSettings,
        JobsPlatformConfig.structure.dayforce.next,
        JobsPlatformConfig.structure.dayforce.submit,
      ),
      fill: fill && ((canProceed) => fill(profile, canProceed)),
    });
  };
  if (accountSettings.accountPassword) {
    jobsWatchCssPresence(
      `#loginForm`,
      () =>
        jobsAccountStep({
          email: accountSettings.accountEmail,
          password: accountSettings.accountPassword,
          credentialFields:
            "#loginForm #email,#loginForm #password,#registrationForm #emailAddress,#registrationForm #confirmEmailAddress,#registrationForm #password,#registrationForm #confirmPassword",
          version: accountSettings.accountVersion || 0,
          button: {
            find: '#loginForm evr-button[type="submit"]',
            shadow: 'button[type="submit"]',
          },
          switchToCreateAccount:
            '#loginForm a[href^="/globalidentity/account/register"]',
          fill: (canProceed, onFields, writeOptions) =>
            dayforceFillLogin(
              accountSettings,
              canProceed,
              onFields,
              writeOptions,
            ),
          settings: autofillSettings,
          report: setMessage,
          ctx: context,
        }),
      undefined,
      () => setMessage(null),
    );
    jobsWatchCssPresence(
      `#registrationForm`,
      () =>
        jobsAccountStep({
          email: accountSettings.accountEmail,
          password: accountSettings.accountPassword,
          credentialFields:
            "#loginForm #email,#loginForm #password,#registrationForm #emailAddress,#registrationForm #confirmEmailAddress,#registrationForm #password,#registrationForm #confirmPassword",
          version: accountSettings.accountVersion || 0,
          kind: "create-account",
          button: {
            find: '#registrationForm evr-button[type="submit"]',
            shadow: 'button[type="submit"]',
          },
          manualSubmit: true,
          fill: async (canProceed, onFields, writeOptions) =>
            dayforceFillRegistration(
              await getProfile(),
              accountSettings,
              canProceed,
              onFields,
              writeOptions,
            ),
          settings: autofillSettings,
          report: (phase, details) =>
            setMessage(
              phase === "create-account" ? "review-registration-terms" : phase,
              details,
            ),
          ctx: context,
        }),
      undefined,
      () => setMessage(null),
    );
  }
  jobsWatchCssPresence("#verifyEmailForm", () =>
    jobsAccountStep({
      email: accountSettings.accountEmail,
      password: accountSettings.accountPassword,
      credentialFields:
        "#loginForm #email,#loginForm #password,#registrationForm #emailAddress,#registrationForm #confirmEmailAddress,#registrationForm #password,#registrationForm #confirmPassword",
      version: accountSettings.accountVersion || 0,
      kind: "reset",
      fill: (canProceed, onFields, writeOptions) =>
        jobsFillAccount(
          [
            {
              find: "#verifyEmailForm #emailAddress",
              value: accountSettings.accountEmail,
            },
          ],
          { canProceed, onFields, ...writeOptions },
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  autofillSettings.saveApplications &&
    jobsWaitForConfirmation("dayforce").then(() => {
      (setMessage(null), dayforceRecordApplication());
    });
  jobsWaitForXPathNodes(
    `//input[@id='jobPostingApplication_files_resume']`,
  ).then(() => run(dayforceFillApplication));
  const steps = new Map([
    [`equal-employment-opportunity-title`, dayforceFillEqualOpportunity],
    [`disability-form-questionnaire-title`, dayforceFillDisability],
    [`veteran-form-questionnaire-title`, null],
  ]);
  jobsWatchAttribute(
    `//div[@test-id='application-step-questionnaire']//h2[@test-id]`,
    `test-id`,
    (step) => {
      step && run(steps.get(step) || null);
    },
    true,
  );
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.dayforce.reviewXPath).then(
    () =>
      run(() =>
        JobsFormPipeline.bind([
          {
            name: "acknowledged",
            find: `//input[@type='checkbox' and @test-id='user-acknowledged-checkbox']`,
            topic: "consent",
          },
        ]),
      ),
  );
}
function dayforceReadApplication() {
  const url = window.location.href;
  return {
    jobsSyncProof: "ats_confirmation",
    jobTitle:
      jobsFindXPath(`//h1[@test-id='job-detail-title']`)?.textContent || ``,
    jobLink: url.split(`/apply`)[0],
    companyLink: url.split(`/jobs/`)[0],
  };
}
async function dayforceRecordApplication() {
  await jobsSaveApplicationRecord(dayforceReadApplication());
}

export {
  dayforceFillLogin,
  dayforceFillRegistration,
  dayforceFillApplication,
  dayforceFillPersonalInformation,
  dayforceFillRecords,
  dayforceFillEqualOpportunity,
  dayforceFillDisability,
  dayforceRunApplication,
  dayforceRecordApplication,
};
import { jobsAccountStep } from "../shared/application-steps.js";
