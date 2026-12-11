import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import {
  jobsWaitForConfirmation,
  jobsFindAllXPath,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitAndClick,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
import {
  jobsFormatFullName,
  jobsFormatProfileMonth,
} from "../shared/profile-format.js";
async function successfactorsFillLogin(
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  return jobsFillAccount(
    [
      { find: `#username`, value: accountSettings.accountEmail },
      { find: `#password`, value: accountSettings.accountPassword },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function successfactorsFillRegistration(
  profile,
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const country = JobsProfileAnswers.countrySpec(profile.addressData.country);
  return jobsFillAccount(
    [
      {
        find: `//input[contains(@id,'userName')]`,
        value: accountSettings.accountEmail,
      },
      {
        find: `//input[contains(@id,'emailConf')]`,
        value: accountSettings.accountEmail,
      },
      {
        find: `//input[contains(@id,'pwd')]`,
        value: accountSettings.accountPassword,
      },
      {
        find: `//input[contains(@id,'pwdConf')]`,
        value: accountSettings.accountPassword,
      },
      {
        find: `//input[contains(@id,'fName')]`,
        value: profile.nameData.firstName,
        credential: false,
      },
      {
        find: `//input[contains(@id,'lName')]`,
        value: profile.nameData.lastName,
        credential: false,
      },
      {
        find: `//input[contains(@id,'phoneNumber')]`,
        value: profile.contactData.phoneNumber,
        credential: false,
      },
      { find: `//select[contains(@id,'ituCode')]`, spec: country },
      { find: `//select[contains(@id,'country')]`, spec: country },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
// A field's input: the paged list inside its container, or its text box.
function successfactorsList(container) {
  return `${container}//div[contains(@id, 'selectContainer')]//input[not(@disabled)]`;
}
function successfactorsText(container) {
  return `${container}//div[not(contains(@id, 'selectContainer'))]//input`;
}
function successfactorsDate(container) {
  return `${container}/div[contains(@id, 'datepicker')]//ui5-date-picker-xweb-calendar-widget`;
}
async function successfactorsFillApplication(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const resume = await section(`resume`, () =>
    successfactorsUploadResume(profile.resumeData, canProceed),
  );
  await section(`personal`, () =>
    successfactorsFillPersonalInformation(profile),
  );
  const field = (row, caption) =>
    `${row}//label[${caption}]/following-sibling::div[@class='fieldComponentInput']`;
  const lower = jobsLowercaseXPath(`.`),
    answers = JobsProfileAnswers,
    iso = (date) => date && jobsFormatProfileMonth(date, `yyyy-MM-dd`);
  const employment = await section(`employment`, () =>
    successfactorsAddRows(
      `(contains(${jobsLowercaseXPath(`span/text()`)}, 'work') or contains(${jobsLowercaseXPath(`span/text()`)}, 'employment')) and not(contains(${jobsLowercaseXPath(`span/text()`)}, 'within'))`,
      profile.jobData,
      (entry, row) => [
        {
          name: "company",
          find: successfactorsText(
            field(row, `contains(., 'Company') or contains(., 'Employer')`),
          ),
          answer: entry.company,
        },
        {
          name: "title",
          find: successfactorsText(
            field(row, `contains(., 'Title') or contains(., 'Position')`),
          ),
          answer: entry.jobTitle,
        },
        {
          name: "location",
          find: successfactorsText(
            field(row, `contains(., 'Location') or contains(., 'City')`),
          ),
          answer: entry.location,
        },
        {
          name: "start",
          find: successfactorsDate(
            field(
              row,
              `contains(., 'Begin') or contains(., 'From') or contains(., 'Start Date')`,
            ),
          ),
          answer: iso(entry.startDate),
        },
        {
          name: "end",
          find: successfactorsDate(field(row, `contains(., 'End')`)),
          answer: entry.currentlyWorkHere ? undefined : iso(entry.endDate),
        },
      ],
      { company: "company", jobTitle: "title" },
      canProceed,
    ),
  );
  const education = await section(`education`, () =>
    successfactorsAddRows(
      `contains(${jobsLowercaseXPath(`span/text()`)}, 'education')`,
      profile.educationData,
      (entry, row) => [
        // One decision over the complete paged list.
        {
          name: "degree",
          find: successfactorsList(field(row, `contains(., 'Degree')`)),
          answer: answers.degreeSpec(entry),
        },
        {
          name: "school",
          find: successfactorsText(
            field(
              row,
              `contains(${lower}, 'institution') or contains(${lower}, 'school') or contains(${lower}, 'university')`,
            ),
          ),
          answer: entry.school,
        },
        {
          name: "major",
          find: successfactorsList(
            field(
              row,
              `contains(${lower}, 'major') or contains(${lower}, 'program') or contains(${lower}, 'study')`,
            ),
          ),
          answer: answers.literalSpec("known-answer", entry.fieldOfStudy),
        },
        {
          name: "gpa",
          find: successfactorsText(field(row, `contains(., 'GPA')`)),
          answer: entry.gpa,
        },
        {
          name: "start",
          find: successfactorsDate(
            field(
              row,
              `contains(., 'Begin') or contains(., 'From') or contains(., 'Start Date')`,
            ),
          ),
          answer: iso(entry.startDate),
        },
        {
          name: "end",
          find: successfactorsDate(
            field(row, `contains(., 'End') or contains(., 'Graduation')`),
          ),
          answer: iso(entry.graduationDate || entry.endDate),
        },
        {
          name: "graduation-year",
          find: successfactorsList(
            field(row, `contains(., 'Graduation Year')`),
          ),
          answer:
            entry.endDate &&
            answers.literalSpec(
              "known-answer",
              jobsFormatProfileMonth(entry.endDate, `yyyy`),
            ),
        },
      ],
      { school: "school", fieldOfStudy: "major" },
      canProceed,
    ),
  );
  const languages = await section(`languages`, () =>
    successfactorsAddRows(
      `contains(span/text(), 'Language')`,
      profile.languageData,
      (entry, row) => [
        {
          name: "language",
          find: successfactorsList(field(row, `contains(., 'Language')`)),
          answer: answers.literalSpec("known-answer", entry.language),
        },
        ...[`Speaking`, `Reading`, `Writing`, `Fluency`, `Level`].map(
          (skill) => ({
            name: skill.toLowerCase(),
            find: field(row, `contains(${lower}, '${skill.toLowerCase()}')`),
            answer: answers.languageSpec(entry.proficiency, entry),
          }),
        ),
      ],
      { language: "language" },
      canProceed,
    ),
  );
  await section(`questions`, () => successfactorsFillJobQuestions(profile));
  return [resume, employment, education, languages].find(
    (result) => result?.hold,
  );
}
async function successfactorsUploadResume(resume, canProceed = () => true) {
  if (!resume?.resumeBase64) return;
  const lower = jobsLowercaseXPath(".");
  const slots = jobsFindAllXPath(
    `//label[contains(${lower}, 'resume') or contains(${lower}, 'cv')]/following-sibling::div[.//*[contains(@class,'addAttachments') or contains(@class,'removeAttachments') or contains(@class,'fileUpload')]][1]`,
  );
  if (!slots.length) return;
  const review = { hold: "Review the resume attachment" };
  if (slots.length !== 1 || !JobsPageActions.live(canProceed)) return review;
  const slot = slots[0],
    selector = 'input.fileUpload[type="file"]';
  const live = () => slot.isConnected && JobsPageActions.live(canProceed);
  const attached = () =>
    slot.querySelector('[role="button"][class*="removeAttachments"]');
  const accepted = () =>
    attached() &&
    [...slot.querySelectorAll("*")].some(
      (el) =>
        el.title === resume.fileName ||
        (!el.childElementCount && el.textContent.trim() === resume.fileName),
    );
  if (attached())
    return accepted() ? undefined : { ...review, manualReview: true };
  let input = slot.querySelector(selector);
  if (!input) {
    const previous = new Set(document.querySelectorAll(selector));
    if (
      !JobsPageActions.click(
        slot.querySelector('[role="button"][class*="addAttachments"]'),
      )
    )
      return review;
    input = await JobsDOMWait.until(
      () => {
        if (!live()) return { stopped: true };
        if (slot.querySelector(selector)) return slot.querySelector(selector);
        const added = [...document.querySelectorAll(selector)].filter(
          (node) => !previous.has(node),
        );
        return added.length === 1 && added[0];
      },
      { timeout: 10000 },
    );
  }
  if (!input?.isConnected || !live()) return review;
  await jobsUploadResume(resume, () => input);
  const result = await JobsDOMWait.until(() => !live() || accepted(), {
    timeout: 30000,
  });
  return result && live() ? undefined : review;
}
async function successfactorsFillPersonalInformation(profile) {
  const profileSection = `//button[contains(span/text(), 'Profile') and contains(@class, 'topBar')]/../following-sibling::div[contains(@id, 'sectionContent')]`;
  const field = (caption) =>
    `${profileSection}//label[${caption}]/following-sibling::div[@class='fieldComponentInput']`;
  const name = profile.nameData,
    address = profile.addressData,
    answers = JobsProfileAnswers;
  // The state is a paged list for countries with regions, otherwise a text box.
  const stateList = () =>
    jobsFindXPath(
      successfactorsList(
        field(`contains(${jobsLowercaseXPath(`.`)}, 'state')`),
      ),
    );
  await JobsFormPipeline.bind([
    {
      name: "preferred-name",
      find: `input[name="preferredName"]`,
      answer:
        name.preferredName && name.preferredFirstName
          ? name.preferredFirstName
          : name.firstName,
    },
    {
      name: "first-name",
      find: `input[name="firstName"]`,
      answer: name.firstName,
    },
    {
      name: "last-name",
      find: `input[name="lastName"]`,
      answer: name.lastName,
    },
    {
      name: "country",
      find: field(`contains(., 'Country')`),
      answer: answers.countrySpec(address.country),
    },
    { name: "address", find: `input[name="address"]`, answer: address.line1 },
    {
      name: "address2",
      find: `input[name="custAddress"]`,
      answer: address.line2,
    },
    { name: "city", find: `input[name="city"]`, answer: address.city },
    {
      name: "state",
      find: stateList,
      answer: answers.regionSpec(address.state, address.country),
    },
    {
      name: "state-text",
      find: () => !stateList() && document.querySelector(`input[name="state"]`),
      answer: address.state,
    },
    { name: "zip", find: `input[name="zip"]`, answer: address.postalCode },
    {
      name: "email",
      find: `input[name="contactEmail"]`,
      answer: profile.contactData.email,
    },
    {
      name: "phone-country",
      find: field(`contains(${jobsLowercaseXPath(`.`)}, 'phone country')`),
      answer: answers.countrySpec(address.country),
    },
    {
      name: "cell-phone",
      find: `input[name="cellPhone"]`,
      answer: profile.contactData.phoneNumber,
    },
    {
      name: "home-phone",
      find: `input[name="homePhone"]`,
      answer: profile.contactData.phoneNumber,
    },
  ]);
}
async function successfactorsAddRows(
  title,
  entries,
  bindings,
  identityFields,
  canProceed = () => true,
) {
  if (!entries?.length) return;
  const roots = jobsFindAllXPath(
    `//button[${title} and contains(@class, 'topBar')]/../following-sibling::div[contains(@id, 'sectionContent')][1]`,
  );
  if (!roots.length) return;
  if (roots.length !== 1)
    return { hold: "Review existing history sections", manualReview: true };
  const root = roots[0];
  const fields = (row) => JobsControlFields.create(document, () => row).scan();
  return fillHistoryRows({
    entries,
    root,
    canProceed,
    rows: () => [...root.querySelectorAll('div[id*="sectionComponent"]')],
    identity: (row) => {
      const found = fields(row);
      return Object.fromEntries(
        Object.entries(identityFields).map(([key, name]) => {
          const binding = bindings({}, ".").find((item) => item.name === name);
          const node = jobsFindXPath(binding.find, row);
          const field = found.find((item) => item.node === node);
          return [key, field?.public.filled ? field.raw : ""];
        }),
      );
    },
    occupied: (row) => fields(row).some((item) => item.public.filled),
    add: () =>
      JobsPageActions.click(
        jobsFindXPath(
          ".//div[@role='button' and contains(@title, 'Add new')]",
          root,
        ),
      ),
    bindings: (entry, row) =>
      bindings(entry, ".").map((item) => ({
        ...item,
        find: () => jobsFindXPath(item.find, row),
      })),
  });
}
// One EEO rule for every ATS; this form's own options decide the wording.
// Age, work authorization, sponsorship and veteran status are the rules'.
async function successfactorsFillJobQuestions(profile) {
  const lower = jobsLowercaseXPath(`.`);
  const section = `//button[(contains(${lower}, 'specific') or (contains(${lower}, 'job') and contains(${lower}, 'questions'))) and contains(@class, 'topBar')]/../following-sibling::div[contains(@id, 'sectionContent')]`;
  if (!jobsFindXPath(section)) return;
  const field = (caption) =>
    `${section}//label[${caption}]/following-sibling::div[@class='fieldComponentInput']`;
  const list = (caption) =>
    `${field(caption)}//div[contains(@id, 'selectContainer')]//input[not(@type='hidden')]`;
  const eeo = JobsProfileAnswers.eeoSpec,
    employment = profile.employmentData;
  await JobsFormPipeline.bind([
    {
      name: "source",
      find: list(
        `contains(${lower}, 'source') or (contains(${lower}, 'hear') and contains(${lower}, 'about') and (contains(${lower}, 'this') or contains(${lower}, 'us')))`,
      ),
      answer: JobsProfileAnswers.recruitingSourceSpec(profile),
    },
    {
      name: "ethnicity",
      find: list(`contains(${lower}, 'ethnicity')`),
      answer: eeo(`ethnicity`, employment),
    },
    {
      name: "race",
      find: list(`contains(${lower}, 'race')`),
      answer: eeo(`race`, employment),
    },
    {
      name: "disability",
      find: list(`contains(${lower}, 'disability')`),
      answer: eeo(`disability`, employment),
    },
    {
      name: "signature",
      find: successfactorsText(
        field(`contains(., 'Signature') or contains(., 'Full Name')`),
      ),
      answer: jobsFormatFullName(profile.nameData),
    },
    {
      name: "gender",
      find: list(`contains(${lower}, 'gender')`),
      answer: eeo(`gender`, employment),
    },
  ]);
}
async function successfactorsTrackApplication(record = true) {
  const jobTitle =
      jobsFindXPath(`//div[contains(@id, 'pageTitle')]//h1`)?.textContent || ``,
    companyLink =
      /** @type {HTMLAnchorElement} */ (
        jobsFindXPath(
          `//div[@class='customheaderimagecontainer']//a | //img[contains(@class, 'logo')]/..`,
        )
      )?.href || ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWaitForConfirmation("successfactors").then(() =>
    jobsSaveApplicationRecord({
      jobsSyncProof: "ats_confirmation",
      jobTitle,
      jobLink: ``,
      companyLink,
    }),
  );
}
// The SuccessFactors application runs as one page pipeline: declared
// Profile facts, history and disclosures, then the rules, AI for remaining
// required answers, review and navigation. Sign-in and registration take
// the saved account.
async function successfactorsRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  ctx: context,
}) {
  jobsWaitForXPathNodes(`//input[@id='username']`).then(() =>
    jobsAccountStep({
      email: accountSettings.accountEmail,
      password: accountSettings.accountPassword,
      version: accountSettings.accountVersion || 0,
      credentialFields: "#username,#password",
      kind: document.querySelector("#password") ? "sign-in" : "reset",
      button: {
        find: 'form:has(#username) button,form:has(#username) [role="button"],form:has(#username) input[type="submit"]',
        name: "Sign In",
      },
      fill: (canProceed, onFields, writeOptions) =>
        successfactorsFillLogin(
          accountSettings,
          canProceed,
          onFields,
          writeOptions,
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  jobsWaitForXPathNodes(`//input[contains(@id,'userName')]`).then(async () =>
    jobsAccountStep({
      email: accountSettings.accountEmail,
      password: accountSettings.accountPassword,
      version: accountSettings.accountVersion || 0,
      kind: "create-account",
      button: "#fbclc_createAccountButton",
      credentialFields:
        'input[id*="userName"],input[id*="emailConf"],input[id*="pwd"]',
      fill: async (canProceed, onFields, writeOptions) =>
        successfactorsFillRegistration(
          await getProfile(),
          accountSettings,
          canProceed,
          onFields,
          writeOptions,
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  // The application's sections are expanded before filling.
  jobsWaitAndClick(`//a[contains(@class, "expandCollapseTxt")]`, true).then(
    async () => {
      const profile = await getProfile();
      await successfactorsTrackApplication(
        Boolean(autofillSettings.saveApplications),
      );
      const submit = jobsFindXPath(
        JobsPlatformConfig.structure.successfactors.submitXPath,
      );
      await JobsAutomatic.advance({
        profile,
        setMessage,
        action: navigationAction(
          autofillSettings,
          submit ? "submit" : undefined,
        ),
        stopBefore: submit ? `submit` : undefined,
        target: submit || undefined,
        fill: (current) => successfactorsFillApplication(profile, current),
      });
    },
  );
}

export {
  successfactorsFillLogin,
  successfactorsFillRegistration,
  successfactorsList,
  successfactorsText,
  successfactorsDate,
  successfactorsFillApplication,
  successfactorsUploadResume,
  successfactorsFillPersonalInformation,
  successfactorsAddRows,
  successfactorsFillJobQuestions,
  successfactorsTrackApplication,
  successfactorsRunApplication,
};
