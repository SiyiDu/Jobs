import { confirmResume } from "../../../src/custom/upload-completion.js";
import {
  accountCredentials,
  accountFields,
  loginForm,
  registrationFields,
} from "../shared/account-fields.js";
import {
  historyFields,
  addressFields,
  profileFields,
  disclosureFields,
  consentField,
} from "../shared/profile-fields.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { runFormStep } from "../shared/step-watcher.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsClick,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsWatchAttribute,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import { jobsFormatHistoryDate } from "../shared/profile-format.js";
const dayforceFillLogin = loginForm(
  "#loginForm #email",
  "#loginForm #password",
);
async function dayforceFillRegistration(
  profile,
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const details = registrationFields(profile);
  const loginFields = accountFields(accountSettings);

  return jobsFillAccount(
    [
      details.firstName(`#registrationForm #firstName`),
      details.lastName(`#registrationForm #lastName`),
      loginFields.email(`#registrationForm #emailAddress`),
      loginFields.email(`#registrationForm #confirmEmailAddress`),
      loginFields.password(`#registrationForm #password`),
      loginFields.password(`#registrationForm #confirmPassword`),
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function acceptPrivacy(profile, canProceed) {
  const dialog = () =>
    JobsPlatformConfig.applicationDialog(pageFacts.root())?.node;
  const modal = dialog();
  if (!modal) return true;
  const box = modal.querySelector(
    'input[test-id="client-privacy-policy-modal-agree-checkbox"]',
  );
  if (
    !profile.applicationData?.defaultAnswers?.includes("terms") ||
    !box ||
    !JobsPageActions.live(canProceed)
  )
    return false;
  if (!box.checked && !JobsPageActions.click(box)) return false;
  const save = await JobsDOMWait.until(
    () =>
      box.checked &&
      modal.querySelector(
        '[test-id="client-privacy-policy-modal-save-button"]:not(:disabled)',
      ),
    { timeout: 2000 },
  );
  if (
    !JobsPageActions.live(canProceed) ||
    dialog() !== modal ||
    !box.checked ||
    !JobsPageActions.click(save)
  )
    return false;
  return !!(await JobsDOMWait.until(() => !dialog(), { timeout: 5000 }));
}

async function dayforceFillApplication(profile, canProceed = () => true) {
  const privacyHold = {
    hold: "Review Dayforce privacy policy",
    manualReview: true,
  };
  if (!(await acceptPrivacy(profile, canProceed))) return privacyHold;
  return JobsFormPipeline.sections(
    {
      resume: async () => {
        const done = `//div[@test-id='upload-file-item-test']//div[contains(@class, 'ant-upload-list-item-done')]`;
        if (jobsFindXPath(done) || !profile.resumeData?.resumeBase64) return;
        const input = document.getElementById(
          "jobPostingApplication_files_resume",
        );
        return confirmResume(input, () => jobsFindXPath(done), canProceed, {
          pending: !!document.querySelector(
            '[test-id="upload-file-item-test"] .ant-upload-list-item-uploading',
          ),
          start: () => jobsUploadResume(profile.resumeData, () => input),
        });
      },
      personal: async () => {
        if (!(await acceptPrivacy(profile, canProceed))) return privacyHold;
        return dayforceFillPersonalInformation(profile);
      },
      education: () =>
        dayforceFillRecords(
          `educationHistory`,
          `educationhistory`,
          profile.educationData,
          ["school", "fieldOfStudy"],
          (entry, index) => {
            const recordFields = historyFields(entry);
            const { graduated } = educationHistory(entry);
            const incomplete = graduated === undefined ? undefined : !graduated;
            const field = (name) =>
              `#jobPostingApplication_educationHistory_${index}_${name}`;
            return [
              recordFields.degree(field(`degreeName`)),
              recordFields.major(field(`majorName`)),
              recordFields.school(field(`schoolName`)),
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
      employment: () =>
        dayforceFillRecords(
          `workHistory`,
          `workhistory`,
          profile.jobData,
          ["company", "jobTitle"],
          (entry, index) => {
            const recordFields = historyFields(entry);
            const location = JobsProfileAnswers.historyLocation(entry);
            const place = addressFields(location);
            const field = (name) =>
              `#jobPostingApplication_workHistory_${index}_${name}`;
            return [
              recordFields.title(field(`title`)),
              recordFields.company(field(`companyName`)),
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
              recordFields.current(field(`isCurrent`)),
              place.country(field(`countryCode`), {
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
              }),
              place.state(field(`stateCode`)),
              place.city(field(`city`)),
              recordFields.description(field(`description`)),
            ];
          },
          canProceed,
        ),
    },
    canProceed,
  );
}
async function dayforceFillPersonalInformation(profile) {
  const person = profileFields(profile);
  const geo = addressFields(profile.addressData),
    field = (id) => `#jobPostingApplication_personalInfo_${id}`;
  await JobsFormPipeline.bind([
    person.email(field(`email`)),
    person.email(field(`confirmEmail`), { name: "confirm-email" }),
    person.firstName(field(`firstName`)),
    person.middleName(field(`middleName`)),
    person.lastName(field(`lastName`)),
    person.linkedin(field(`linkedInURL`)),
    person.phoneCountry(
      `[test-id="personal-info-mobile-phone-dropdown"] input`,
    ),
    person.phone(field(`mobilePhone`), { name: "mobile-phone" }),
    geo.country(field(`countryCode`)),
    geo.state(field(`stateCode`)),
    geo.address1(field(`address1`)),
    geo.address2(field(`address2`)),
    geo.city(field(`city`)),
    geo.postalCode(field(`postalCode`)),
    ...(profile.applicationData?.contactMethod === "email"
      ? [
          {
            name: "contact-method",
            find: field("preferredContactMethod"),
            answer: "Email",
          },
        ]
      : []),
    person.source(field(`candidateSource`)),
  ]);
  jobsClick(`[test-id="personal-info-update-button"]`);
}

const historySummaryFields = {
  jobTitle: { testId: "workHistory-read-position-title" },
  company: {
    testId: "work-history-read-company-detail-description",
    locationSeparator: " • ",
  },
  school: {
    testId: "education-history-read-schoolName-city-state",
    locationSeparator: ", ",
  },
  fieldOfStudy: { testId: "education-history-read-major" },
};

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
    historySection: form === "educationHistory" ? "education" : "experience",
  };
  // Resume import opens existing records. The editor itself already counts
  // as a record, and required fields may still need the supplemental pass.
  const openRecord = editor();
  if (openRecord) {
    if (
      form !== "educationHistory" ||
      !openRecord.matches('[test-id="educationhistory-record"]')
    )
      return review;
    const index = openRecord.id.slice(form.length + 1);
    if (!/^\d+$/.test(index)) return review;
    const read = (name) =>
      /** @type {HTMLInputElement | null} */ (
        openRecord.querySelector(
          `#jobPostingApplication_educationHistory_${index}_${name}`,
        )
      )?.value
        ?.trim()
        .toLowerCase();
    const matches = () =>
      entries.filter(
        (entry) =>
          entry.school &&
          entry.fieldOfStudy &&
          read("schoolName") === entry.school.trim().toLowerCase() &&
          read("majorName") === entry.fieldOfStudy.trim().toLowerCase(),
      );
    const candidates = matches();
    if (candidates.length !== 1) return review;
    const entry = candidates[0];
    return {
      async continueFill(live) {
        if (
          !JobsPageActions.live(live) ||
          editor() !== openRecord ||
          matches()[0] !== entry ||
          openRecord.querySelector(
            ':invalid,[aria-invalid="true"],.ant-form-item-has-error',
          ) ||
          !JobsPageActions.click(
            openRecord.querySelector(
              '[test-id="educationHistory-update-button"]',
            ),
          )
        )
          return review;
        if (
          !(await JobsDOMWait.until(
            () =>
              editor() !== openRecord &&
              [
                ...document.querySelectorAll(
                  '[test-id="educationhistory-record"]',
                ),
              ].some(
                (row) =>
                  row.id === openRecord.id ||
                  row.textContent
                    .toLowerCase()
                    .includes(entry.school.trim().toLowerCase()),
              ),
            { timeout: 5000 },
          ))
        )
          return review;
        if (editor() || entries.length > 1) return review;
      },
    };
  }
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
  const identify = (row) => {
    let labels;
    const possible = entries.filter((entry) =>
      keys.every((key) => {
        const expected = normalize(entry[key]);
        if (!expected) return false;
        const { testId, locationSeparator } = historySummaryFields[key];
        const field = row.querySelector(`[test-id="${testId}"]`);
        if (field) {
          const actual = normalize(field.textContent);
          // Compare the full name before the appended location. A school
          // name can itself contain commas.
          return (
            actual === expected ||
            (!!locationSeparator &&
              actual.startsWith(expected + locationSeparator))
          );
        }
        labels ??= new Set(
          [row, ...row.querySelectorAll("*")].map((el) =>
            normalize(el.textContent),
          ),
        );
        return labels.has(expected);
      }),
    );
    return possible.length === 1 ? possible[0] : null;
  };
  for (const row of saved()) {
    const entry = identify(row);
    if (!entry || matched.has(entry)) return review;
    matched.add(entry);
  }
  JobsFormPipeline.progress?.(matched.size, entries.length);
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
        () =>
          editor() !== open &&
          saved().length > before &&
          saved().filter((row) => identify(row) === entry).length === 1,
        { timeout: 5000 },
      ))
    )
      return review;
    matched.add(entry);
    JobsFormPipeline.progress?.(matched.size, entries.length);
  }
}
async function dayforceFillEqualOpportunity({ employmentData: employment }) {
  const disclose = disclosureFields(employment);
  await JobsFormPipeline.bind([
    disclose("race", `[test-id='personal-info-ethnicity-dropdown'] input`, {
      name: "ethnicity",
    }),
    disclose("gender", `[test-id='personal-info-gender-dropdown'] input`),
  ]);
}
async function dayforceFillDisability({ employmentData: employment }) {
  const disclose = disclosureFields(employment);
  // Keep this step's labelled native question; never find a global Yes/No.
  await JobsFormPipeline.bind([
    disclose(
      "disability",
      `//label[contains(., 'disability')]//input[@type='radio' or @type='checkbox']`,
    ),
  ]);
}
// Each Dayforce step runs as one page pipeline: declared Profile facts,
// history and disclosures, then the rules (veteran status and the
// questionnaires), AI for remaining required answers, review and navigation.
// Sign-in and registration take the saved account.
async function dayforceRunApplication(options) {
  const {
    setMessage,
    getProfile,
    autofillSettings,
    accountSettings,
    ctx: context,
  } = options;
  const run = (fill, visible) => {
    void jobsReportJobTitle(dayforceReadApplication().jobTitle);
    return runFormStep("dayforce", options, fill, { visible });
  };
  const credentialFields =
    "#loginForm #email,#loginForm #password,#registrationForm #emailAddress,#registrationForm #confirmEmailAddress,#registrationForm #password,#registrationForm #confirmPassword";
  if (accountSettings.accountPassword) {
    jobsWatchCssPresence(
      `#loginForm`,
      () =>
        jobsAccountStep({
          ...accountCredentials(accountSettings),
          credentialFields,
          button: {
            find: '#loginForm evr-button[type="submit"]',
            shadow: 'button[type="submit"]',
          },
          switchToCreateAccount:
            '#loginForm a[href^="/globalidentity/account/register"]',
          fill: dayforceFillLogin.bind(null, accountSettings),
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
          ...accountCredentials(accountSettings),
          credentialFields,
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
      ...accountCredentials(accountSettings),
      credentialFields,
      kind: "reset",
      fill: (canProceed, onFields, writeOptions) =>
        jobsFillAccount(
          [
            accountFields(accountSettings).email(
              "#verifyEmailForm #emailAddress",
            ),
          ],
          { canProceed, onFields, ...writeOptions },
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  autofillSettings.saveApplications &&
    jobsTrackSubmitAttempt(
      JobsPlatformConfig.structure.dayforce.submit,
      dayforceReadApplication(),
      context.signal,
    );
  jobsWaitForXPathNodes(
    `//input[@id='jobPostingApplication_files_resume']`,
  ).then(() =>
    run(dayforceFillApplication, () =>
      document.getElementById("jobPostingApplication_files_resume"),
    ),
  );
  const steps = new Map([
    [`equal-employment-opportunity-title`, dayforceFillEqualOpportunity],
    [`disability-form-questionnaire-title`, dayforceFillDisability],
    [`veteran-form-questionnaire-title`, null],
  ]);
  jobsWatchAttribute(
    `//div[@test-id='application-step-questionnaire']//h2[@test-id]`,
    `test-id`,
    (step) => {
      step &&
        run(
          steps.get(step) || null,
          () =>
            document
              .querySelector(
                '[test-id="application-step-questionnaire"] h2[test-id]',
              )
              ?.getAttribute("test-id") === step,
        );
    },
    true,
  );
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.dayforce.reviewXPath).then(
    () =>
      run(
        () =>
          JobsFormPipeline.bind([
            consentField(
              "acknowledged",
              JobsPlatformConfig.structure.dayforce.acknowledgement,
            ),
          ]),
        () => jobsFindXPath(JobsPlatformConfig.structure.dayforce.reviewXPath),
      ),
  );
}
function dayforceReadApplication() {
  const url = window.location.href;
  return {
    jobTitle:
      jobsFindXPath(`//h1[@test-id='job-detail-title']`)?.textContent || ``,
    jobLink: url.split(`/apply`)[0],
    companyLink: url.split(`/jobs/`)[0],
  };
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
};
import { jobsAccountStep } from "../shared/application-steps.js";
