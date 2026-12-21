import {
  accountCredentials,
  accountFields,
  registrationFields,
} from "../shared/account-fields.js";
import {
  historyFields,
  profileFields,
  addressFields,
  disclosureFields,
  signatureField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait, waitWhileCurrent } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { visibleInTree } from "../../../src/custom/control-visibility.js";
import { requestAccountConsent } from "../../../src/custom/account-consent.js";
import { matchesAnswerRequest } from "../../../src/custom/answer-proof.js";
import { text } from "../../../src/custom/field-context.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsStepControl } from "../shared/step-control.js";
import {
  registrationRoute,
  successFactorsRegistration,
} from "../../../src/custom/successfactors-entry.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import {
  jobsFindAllXPath,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitAndClick,
  jobsWaitForXPathNodes,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import { jobsFormatProfileMonth } from "../shared/profile-format.js";

const registrationCountrySelector = "select#fbclc_country";
const registrationNotificationIds = [
  "fbclc_emailEnabled",
  "fbclc_campaignEmailEnabled",
];

async function successfactorsFillLogin(
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const loginFields = accountFields(accountSettings);

  return jobsFillAccount(
    [loginFields.email(`#username`), loginFields.password(`#password`)],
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
  const loginFields = accountFields(accountSettings);
  const details = registrationFields(profile);

  const residence = profile.addressData?.country;
  const country = JobsProfileAnswers.countrySpec(residence);
  const residenceSelect = document.querySelector(registrationCountrySelector);
  const code = JobsProfileAnswers.country(residence, { exact: true });
  // The registration dropdown uses ISO values even when its labels are localized.
  const residenceSpec =
    residenceSelect && country && code
      ? { ...country, nativeOptionValue: code === "UK" ? "GB" : code }
      : country;
  // These optional SAP subscriptions may already be checked by the site.
  const notificationOptOuts =
    profile.applicationData?.marketingConsent === "no"
      ? registrationNotificationIds.map((id) => ({
          find: `form:has(#fbclc_createAccountButton) input[type="checkbox"]#${id}[checked]:not(:required, [aria-required="true"])`,
          checked: false,
        }))
      : [];
  return jobsFillAccount(
    [
      loginFields.email(`//input[contains(@id,'userName')]`),
      loginFields.email(`//input[contains(@id,'emailConf')]`),
      loginFields.password(`//input[contains(@id,'pwd')]`),
      loginFields.password(`//input[contains(@id,'pwdConf')]`),
      details.firstName(`//input[contains(@id,'fName')]`),
      details.lastName(`//input[contains(@id,'lName')]`),
      details.phone(`//input[contains(@id,'phoneNumber')]`),
      { find: `//select[contains(@id,'ituCode')]`, spec: country },
      {
        find: () =>
          residenceSelect || jobsFindXPath(`//select[contains(@id,'country')]`),
        spec: residenceSpec,
      },
      ...notificationOptOuts,
    ],
    { canProceed, onFields, ...writeOptions },
  );
}

const privacyReceipt = (root) => {
  const input = root.querySelector('input#fbclc_dpcsId[type="hidden"]');
  return input instanceof HTMLInputElement ? input : null;
};
const privacyTrigger = '#dataPrivacyId[aria-haspopup="dialog"]';
const privacyDialog = '[role="dialog"]:has(.dpcs2DialogContent)';
const activePrivacyDialogs = () =>
  [...document.querySelectorAll(privacyDialog)].filter(visibleInTree);
const successfactorsRegistrationConsent = {
  pending(root) {
    const receipt = privacyReceipt(root);
    const trigger = root.querySelector(privacyTrigger);
    return (
      !!receipt &&
      !!trigger &&
      (activePrivacyDialogs().length > 0 ||
        (!receipt.value.trim() && visibleInTree(trigger)))
    );
  },
  async complete(root, canProceed) {
    const receipt = privacyReceipt(root);
    const trigger = root.querySelector(privacyTrigger);
    if (!receipt || !trigger) return;
    const country = () => {
      const select = root.querySelector(registrationCountrySelector);
      return select instanceof HTMLSelectElement ? select.value : "";
    };
    const residence = country();
    const live = () =>
      JobsPageActions.live(canProceed) &&
      privacyReceipt(root) === receipt &&
      root.querySelector(privacyTrigger) === trigger &&
      country() === residence;
    const recorded = () => !!receipt.value.trim() && !activePrivacyDialogs().length;
    if (!live()) return;
    if (receipt.value.trim()) return recorded();
    if (
      !activePrivacyDialogs().length &&
      (!visibleInTree(trigger) || !JobsPageActions.click(trigger))
    )
      return;
    const read = () => {
      const dialogs = activePrivacyDialogs();
      if (dialogs.length !== 1) return null;
      const [dialog] = dialogs;
      const content = dialog.querySelector(".dpcs2DialogContent");
      const notice =
        content instanceof HTMLElement ? text(content.innerText) : "";
      const accept = jobsStepControl(
        { find: 'button[type="button"][id^="dlgButton_"]', name: "Accept" },
        dialog,
        true,
      );
      return notice && accept ? { dialog, notice, accept } : null;
    };
    const shown = await waitWhileCurrent(document, read, live, 5000);
    if (live() && recorded()) return true;
    if (!shown) return;
    // Send the consent action; keep the full notice in the page for the recheck.
    const field = {
      fieldId: receipt.id,
      question: text(trigger.textContent),
      description:
        "Accept the employer's privacy notice for processing applicant data during recruiting.",
      type: "checkbox",
      required: true,
      options: [],
    };
    if (!field.question) return;
    const answer = await requestAccountConsent(field);
    if (!live()) return;
    if (recorded()) return true;
    if (
      answer?.kind !== "answer" ||
      answer.value !== true ||
      !matchesAnswerRequest(answer, field) ||
      receipt.value.trim()
    )
      return;
    const current = read();
    if (
      current?.dialog !== shown.dialog ||
      current.accept !== shown.accept ||
      current.notice !== shown.notice ||
      text(trigger.textContent) !== field.question ||
      !JobsPageActions.click(current.accept)
    )
      return;
    // The site's Accept handler records the agreement for this registration.
    return !!(await waitWhileCurrent(document, recorded, live, 5000));
  },
};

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
      (entry, row) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.company(
            successfactorsText(
              field(row, `contains(., 'Company') or contains(., 'Employer')`),
            ),
          ),
          recordFields.title(
            successfactorsText(
              field(row, `contains(., 'Title') or contains(., 'Position')`),
            ),
          ),
          recordFields.location(
            successfactorsText(
              field(row, `contains(., 'Location') or contains(., 'City')`),
            ),
          ),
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
        ];
      },
      { company: "company", jobTitle: "title" },
      canProceed,
    ),
  );
  const education = await section(`education`, () =>
    successfactorsAddRows(
      `contains(${jobsLowercaseXPath(`span/text()`)}, 'education')`,
      profile.educationData,
      (entry, row) => {
        const recordFields = historyFields(entry);
        return [
          // One decision over the complete paged list.
          recordFields.degreeOption(
            successfactorsList(field(row, `contains(., 'Degree')`)),
          ),
          recordFields.school(
            successfactorsText(
              field(
                row,
                `contains(${lower}, 'institution') or contains(${lower}, 'school') or contains(${lower}, 'university')`,
              ),
            ),
          ),
          recordFields.majorOption(
            successfactorsList(
              field(
                row,
                `contains(${lower}, 'major') or contains(${lower}, 'program') or contains(${lower}, 'study')`,
              ),
            ),
          ),
          recordFields.gpa(
            successfactorsText(field(row, `contains(., 'GPA')`)),
          ),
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
        ];
      },
      { school: "school", fieldOfStudy: "major" },
      canProceed,
    ),
  );
  const languages = await section(`languages`, () =>
    successfactorsAddRows(
      `contains(span/text(), 'Language')`,
      profile.languageData,
      (entry, row) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.language(
            successfactorsList(field(row, `contains(., 'Language')`)),
          ),
          ...[`Speaking`, `Reading`, `Writing`, `Fluency`, `Level`].map(
            (skill) =>
              recordFields.languageLevel(
                field(row, `contains(${lower}, '${skill.toLowerCase()}')`),
                { name: skill.toLowerCase() },
              ),
          ),
        ];
      },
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
  const person = profileFields(profile);
  const profileSection = `//button[contains(span/text(), 'Profile') and contains(@class, 'topBar')]/../following-sibling::div[contains(@id, 'sectionContent')]`;
  const field = (caption) =>
    `${profileSection}//label[${caption}]/following-sibling::div[@class='fieldComponentInput']`;
  const name = profile.nameData,
    geo = addressFields(profile.addressData);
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
    person.firstName(`input[name="firstName"]`),
    person.lastName(`input[name="lastName"]`),
    geo.country(field(`contains(., 'Country')`)),
    geo.address1(`input[name="address"]`, { name: "address" }),
    geo.address2(`input[name="custAddress"]`),
    geo.city(`input[name="city"]`),
    geo.state(stateList),
    geo.stateText(
      () => !stateList() && document.querySelector(`input[name="state"]`),
    ),
    geo.postalCode(`input[name="zip"]`, { name: "zip" }),
    person.email(`input[name="contactEmail"]`),
    person.phoneCountry(
      field(`contains(${jobsLowercaseXPath(`.`)}, 'phone country')`),
    ),
    person.phone(`input[name="cellPhone"]`, { name: "cell-phone" }),
    person.phone(`input[name="homePhone"]`, { name: "home-phone" }),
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
// Age, work authorization, sponsorship and veteran status are the rules'.
async function successfactorsFillJobQuestions(profile) {
  const person = profileFields(profile);
  const lower = jobsLowercaseXPath(`.`);
  const section = `//button[(contains(${lower}, 'specific') or (contains(${lower}, 'job') and contains(${lower}, 'questions'))) and contains(@class, 'topBar')]/../following-sibling::div[contains(@id, 'sectionContent')]`;
  if (!jobsFindXPath(section)) return;
  const field = (caption) =>
    `${section}//label[${caption}]/following-sibling::div[@class='fieldComponentInput']`;
  const list = (caption) =>
    `${field(caption)}//div[contains(@id, 'selectContainer')]//input[not(@type='hidden')]`;
  const disclose = disclosureFields(profile.employmentData);
  await JobsFormPipeline.bind([
    person.source(
      list(
        `contains(${lower}, 'source') or (contains(${lower}, 'hear') and contains(${lower}, 'about') and (contains(${lower}, 'this') or contains(${lower}, 'us')))`,
      ),
    ),
    disclose("ethnicity", list(`contains(${lower}, 'ethnicity')`)),
    disclose("race", list(`contains(${lower}, 'race')`)),
    disclose("disability", list(`contains(${lower}, 'disability')`)),
    signatureField(
      "signature",
      successfactorsText(
        field(`contains(., 'Signature') or contains(., 'Full Name')`),
      ),
      profile.nameData,
    ),
    disclose("gender", list(`contains(${lower}, 'gender')`)),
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
  jobsWatchConfirmation("successfactors", {
    jobTitle,
    jobLink: ``,
    companyLink,
  });
}
// The SuccessFactors application runs as one page pipeline: declared
// Profile facts, history and disclosures, then the rules, AI for remaining
// required answers, review and navigation. Sign-in and registration take
// the saved account.
async function successfactorsRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  jobsWaitForXPathNodes(`//input[@id='username']`).then(() => {
    const registration = jobsStepControl(
      successFactorsRegistration,
      document,
      true,
    );
    const page = new URL(location.href);
    const registrationUrl = registration
      ? registrationRoute(page, registration.href)
      : "";
    return jobsAccountStep({
      canProceed: () =>
        !registrationUrl ||
        (jobsStepControl(successFactorsRegistration, document, true) ===
          registration &&
          registrationRoute(page, registration.href) === registrationUrl),
      ...accountCredentials(accountSettings),
      credentialFields: "#username,#password",
      switchToCreateAccount: registration
        ? successFactorsRegistration
        : undefined,
      registrationUrl,
      separateRegistrationEntry: !!registration,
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
    });
  });
  jobsWaitForXPathNodes(`//input[contains(@id,'userName')]`).then(async () => {
    const url = location.href;
    const profile = await getProfile();
    if (context?.isInvalid || location.href !== url) return;
    // The startup account lookup can finish before this application binds its
    // Profile. Use the same resolved facts for the login identity and fields.
    const registrationAccount = accountSettings.useProfileEmail
      ? { ...accountSettings, accountEmail: profile.contactData.email }
      : accountSettings;
    return jobsAccountStep({
      ...accountCredentials(registrationAccount),
      kind: "create-account",
      button: "#fbclc_createAccountButton",
      registrationConsent: successfactorsRegistrationConsent,
      credentialFields:
        'input[id*="userName"],input[id*="emailConf"],input[id*="pwd"]',
      fill: (canProceed, onFields, writeOptions) =>
        successfactorsFillRegistration(
          profile,
          registrationAccount,
          canProceed,
          onFields,
          writeOptions,
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    });
  });
  // The application's sections are expanded before filling.
  jobsWaitAndClick(`//a[contains(@class, "expandCollapseTxt")]`, true).then(
    async () => {
      const profile = await getProfile();
      await successfactorsTrackApplication(
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        profile,
        setMessage,
        ...jobsFormNavigation("successfactors", null, autofillSettings),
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
