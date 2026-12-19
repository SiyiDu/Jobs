import {
  navigationAction,
  navigationStep,
} from "../../../src/custom/autofill-settings.js";
import {
  icimsProfileLogin,
  JobsPlatformConfig,
} from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsOptionMatch } from "../../../src/custom/option-match.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsIcimsControls } from "../../../src/custom/icims-controls.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { inspectIcimsProgress } from "../../../src/custom/icims-progress.js";
import { accountFieldHolds } from "../../../src/custom/account-observation.js";
import { icimsPasswordPage } from "../../../src/custom/sign-in-scope.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsWaitForConfirmation,
  jobsClick,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
import { jobsStepControl } from "../shared/application-steps.js";

function icimsFormatPhoneNumber(phoneNumber) {
  return phoneNumber.replace(/(\d{3})(\d{3})(\d{3})/, `$1-$2-$3`);
}
// An iCIMS list field is named by its container; the registered list
// control inside it is the field.
function icimsList(scope, id) {
  return () =>
    jobsFindXPath(`${scope}//div[contains(@id,'${id}_icimsDropdown_ctnr')]`)
      ?.parentElement || null;
}
// A date is a month list, a day list and a year box.
function icimsDateBindings(name, date, field) {
  const answers = JobsProfileAnswers;
  return date
    ? [
        {
          name: `${name}-month`,
          find: field(`Month`),
          answer: answers.datePartSpec(date, "month"),
        },
        {
          name: `${name}-day`,
          find: field(`Day`),
          answer: answers.datePartSpec(date, "day"),
        },
        {
          name: `${name}-year`,
          find: field(`Year`),
          answer: answers.datePartSpec(date, "year")?.answer,
        },
      ]
    : [];
}
async function icimsFillCandidateProfile(profile, canProceed = () => true) {
  const upload = await icimsPrepareResume(profile.resumeData, canProceed);
  if (upload?.hold || !JobsPageActions.live(canProceed)) return upload;
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section(`contact`, () => icimsFillContact(profile));
  await section(`address`, () => icimsFillAddress(profile.addressData));
  await section(`education`, () =>
    icimsFillEducationHistory(profile.educationData, canProceed),
  );
  await section(`employment`, () =>
    icimsFillEmploymentHistory(profile.jobData, canProceed),
  );
}
// A local selection stays in the form until Submit Profile; its hidden
// FileName can remain empty. Other tenants retain a previously saved file or
// replace the document after parsing. All three paths belong to this run.
async function icimsPrepareResume(resume, canProceed) {
  const prefix = "PortalProfileFields.Resume",
    get = (suffix) => document.getElementById(prefix + suffix),
    input = /** @type {HTMLInputElement|null} */ (get("_File")),
    reader = JobsControlFields.create(document),
    shown = (node) => !!node && reader.visible(node),
    loading = () => shown(get("_Loading"));
  if (!input && !get("_Content") && !get("_FileName")) return null;
  const ready = () => {
    const file = /** @type {HTMLInputElement|null} */ (get("_File")),
      saved = /** @type {HTMLInputElement|null} */ (get("_FileName")),
      label = get("_FileNameLabel")?.textContent?.trim() || "";
    if (
      loading() ||
      !shown(get("_CurrentFile")) ||
      !label ||
      file?.getAttribute("aria-invalid") === "true"
    )
      return false;
    // A displayed name alone is not a retained local file. Require the
    // selected File to agree with the widget, or a saved-file marker.
    return file?.files?.length
      ? label.split(/[\\/]/).at(-1) === file.files[0].name
      : !!saved?.value?.trim();
  };
  if (!JobsPageActions.live(canProceed) || ready()) return null;
  // Preserve an existing selection, including an upload still being processed.
  if (!input?.files?.length && !loading()) {
    if (!input || !resume?.resumeBase64)
      return { hold: "resume_upload_unconfirmed" };
    jobsUploadResume(resume, `input[id="${prefix}_File"][type="file"]`);
  }
  const result = await JobsDOMWait.until(
    () => (!JobsPageActions.live(canProceed) ? { cancelled: true } : ready()),
    { timeout: 30000, interval: 250 },
  );
  return result ? null : { hold: "resume_upload_unconfirmed" };
}
async function icimsFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  return icimsAddEntries(
    `contains(text(), 'Education') or contains(text(), 'School')`,
    educationEntries,
    (entry, group) => {
      const answers = JobsProfileAnswers,
        date = (id, part) =>
          `${group}//select[contains(@id,'CandProfileFields.${id}_${part === "Day" ? "Date" : part}')]`;
      const degreeTrigger = () => {
        const list = jobsFindXPath(
          `${group}//div[contains(@id,'CandProfileFields.Degree_icimsDropdown_ctnr')]//ul`,
        );
        if (!(list instanceof Element)) return null;
        return (
          [
            ...(list
              .closest(".dropdown-container")
              ?.parentElement?.querySelectorAll('a[role="combobox"]') || []),
          ].find((node) => JobsIcimsControls.isControl(node)) || null
        );
      };
      const schoolText = `${group}//label[span[text() = 'School']]/../following-sibling::div/input`;
      return [
        { name: "school", find: schoolText, answer: entry.school },
        {
          name: "school-list",
          find: () =>
            !jobsFindXPath(schoolText) &&
            icimsList(group, `CandProfileFields.School`)(),
          answer: answers.schoolSpec(entry.school),
        },
        // Degree selection cannot short-circuit the later education fields.
        {
          name: "degree",
          find: degreeTrigger,
          answer: answers.degreeSpec(entry),
        },
        {
          name: "graduated",
          find: `${group}//select[contains(@id,'CandProfileFields.IsGraduated')]`,
          answer: answers.literalSpec(
            "graduated",
            answers.resolve("Have you graduated?", { educationData: [entry] })
              ?.answer,
          ),
        },
        {
          name: "major",
          find: icimsList(group, `CandProfileFields.Major`),
          answer: answers.literalSpec("known-answer", entry.fieldOfStudy),
        },
        {
          name: "gpa",
          find: `${group}//input[contains(@id, 'CandProfileFields.GPA')]`,
          answer: entry.gpa,
        },
        ...icimsDateBindings(`start`, entry.startDate, (part) =>
          part === `Year`
            ? `${group}//input[contains(@id,'CandProfileFields.EducationStartDate_Year')]`
            : date(`EducationStartDate`, part),
        ),
        ...icimsDateBindings(
          `graduation`,
          entry.graduationDate || entry.endDate,
          (part) =>
            part === `Year`
              ? `${group}//input[contains(@id,'CandProfileFields.GraduationDate_Year')]`
              : date(`GraduationDate`, part),
        ),
      ];
    },
    canProceed,
  );
}
async function icimsFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  return icimsAddEntries(
    `contains(text(), 'Work') or contains(text(), 'Professional')`,
    employmentEntries,
    (entry, group) => {
      const input = (caption) =>
        `${group}//label[span[${caption}]]/../following-sibling::div/input`;
      const date = (edge) => (part) =>
        `${group}//label[span[text() = '${edge}']]/../following-sibling::div//label[text()='${part}']/following-sibling::${part === `Year` ? `input` : `select`}`;
      return [
        {
          name: "employer",
          find: input(`text() = 'Employer'`),
          answer: entry.company,
        },
        {
          name: "title",
          find: input(`text() = 'Title'`),
          answer: entry.jobTitle,
        },
        {
          name: "location",
          find: input(`text() = 'Location' or text() = 'City'`),
          answer: entry.location,
        },
        ...icimsDateBindings(`start`, entry.startDate, date(`Start Date`)),
        ...icimsDateBindings(
          `end`,
          entry.currentlyWorkHere ? null : entry.endDate,
          date(`End Date`),
        ),
        {
          name: "description",
          find: `${group}//label[span[text() = 'Description']]/../following-sibling::div/textarea`,
          answer: entry.description,
        },
      ];
    },
    canProceed,
  );
}
async function icimsFillContact(profile) {
  const name = profile.nameData;
  await JobsFormPipeline.bind([
    {
      name: "first-name",
      find: `#PersonProfileFields\\.FirstName`,
      answer: name.firstName,
    },
    {
      name: "preferred-name",
      find: `//label[contains(text(),'Preferred') and contains(text(), 'Name')]/../following-sibling::div/input`,
      answer: name.preferredFirstName,
    },
    {
      name: "last-name",
      find: `#PersonProfileFields\\.LastName`,
      answer: name.lastName,
    },
    {
      name: "email",
      find: `#PersonProfileFields\\.Email`,
      answer: profile.contactData.email,
    },
    {
      name: "phone-type",
      find: `//select[contains(@id, 'PersonProfileFields.PhoneType')]`,
      answer: JobsProfileAnswers.phoneTypeSpec(
        profile.contactData.phoneDeviceType,
      ),
    },
    {
      name: "phone",
      find: `//input[contains(@id, 'PersonProfileFields.PhoneNumber')]`,
      answer:
        profile.contactData.phoneNumber &&
        icimsFormatPhoneNumber(profile.contactData.phoneNumber),
    },
  ]);
}
async function icimsFillAddress(address) {
  const answers = JobsProfileAnswers,
    field = (id) => `//input[contains(@id, 'PersonProfileFields.${id}')]`;
  await JobsFormPipeline.bind([
    {
      name: "address-type",
      find: `//select[contains(@id, 'PersonProfileFields.AddressType')]`,
      answer: answers.literalSpec("address_type", address.addressType),
    },
    { name: "street1", find: field(`AddressStreet1`), answer: address.line1 },
    { name: "street2", find: field(`AddressStreet2`), answer: address.line2 },
    { name: "city", find: field(`AddressCity`), answer: address.city },
    { name: "zip", find: field(`AddressZip`), answer: address.postalCode },
    // The state list is loaded for the chosen country.
    {
      name: "country",
      find: icimsList(``, `PersonProfileFields.AddressCountry`),
      answer: answers.countrySpec(address.country),
    },
    {
      name: "state",
      find: icimsList(``, `PersonProfileFields.AddressState`),
      answer: answers.regionSpec(address.state, address.country),
    },
  ]);
}
// Structure: numbered history groups; each next one is added from the
// previous group's Add More link.
async function icimsAddEntries(
  title,
  entries,
  bindings,
  canProceed = () => true,
) {
  if (!jobsFindXPath(`//h2[${title}]|//legend/span[${title}]`)) return;
  for (
    let index = 0;
    index < entries.length && JobsPageActions.live(canProceed);
    index++
  ) {
    const group = (number) =>
      `//legend/span[contains(text(), '(${number})') and (${title})]/../../..`;
    if (!jobsFindXPath(group(index + 1))) {
      jobsClick(
        `${group(index)}//a[contains(@id, 'Button') and contains(text(), 'Add More')]`,
        true,
      );
      if (
        !(await JobsDOMWait.until(() => jobsFindXPath(group(index + 1)), {
          timeout: 5000,
        }))
      )
        break;
    }
    await JobsFormPipeline.bind(bindings(entries[index], group(index + 1)));
  }
}
// One EEO rule for every ATS; this form's own options decide the wording.
// Veteran status is the rules'.
async function icimsFillDisclosures(employment) {
  const control = (name) => () => {
    const native =
      document.getElementById(`CandProfileFields.${name}`) ||
      document.querySelector(`select[data-label='${name}']`);
    return (
      [
        ...(native?.parentElement.querySelectorAll(
          `a[role='combobox'],a[id$='_icimsDropdown']`,
        ) || []),
      ].find((node) =>
        JobsIcimsControls?.describe(node)?.group.includes(native),
      ) ||
      native ||
      null
    );
  };
  // Some tenants mount the optional disclosures after the page scaffold.
  await JobsDOMWait.until(() => control(`Gender`)() || control(`Race`)(), {
    timeout: 2000,
  });
  const eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    {
      name: "gender",
      find: control(`Gender`),
      answer: eeo(`gender`, employment),
    },
    { name: "race", find: control(`Race`), answer: eeo(`race`, employment) },
    {
      name: "disability",
      find: control(`Disability`),
      answer: eeo(`disability`, employment),
    },
  ]);
}
// The login frame can gain or lose tracking parameters as it loads, while
// its origin, step, and form remain the same.
function icimsIdentifyPageKey(href) {
  const url = new URL(href);
  url.searchParams.delete("_sp");
  url.searchParams.delete("_jsqid");
  return url.href;
}
const icimsIdentifyConsents = [
  "#accept_privacy",
  "#accept_gdpr",
  "#gdpr_consent_type",
];
async function icimsIdentifyDetails(getProfile, live) {
  const { identifyCountry, identifyPhone, identifyError } =
    JobsPlatformConfig.structure.icims;
  const reader = JobsControlFields.create(document);
  const find = (selector) => {
    const node = /** @type {HTMLInputElement | null} */ (
      document.querySelector(selector)
    );
    return node && reader.visible(node) ? node : null;
  };
  const country = find(identifyCountry);
  const root = country?.closest("form");
  let expected;
  const read = () => {
    const phone = find(identifyPhone);
    const countryField = country && reader.field(country);
    const phoneField = phone && reader.field(phone);
    return {
      label:
        countryField?.public.filled && !countryField.public.invalid
          ? String(countryField.raw || "")
          : "",
      number:
        phoneField?.public.filled && !phoneField.public.invalid
          ? JobsProfileAnswers.nationalPhoneNumber(phone.value)
          : "",
    };
  };
  const current = () => live() && find(identifyCountry) === country;
  const blocker = () => {
    if (find(identifyError)?.textContent.trim()) return "form-error";
    for (const selector of icimsIdentifyConsents) {
      const node = find(selector);
      const field = node && reader.field(node)?.public;
      if (field && JobsControlFields.blocksCompletion(field))
        return "complete-required";
    }
    if (!country && !find(identifyCountry)) return null;
    if (!current()) return "complete-required";
    const { label, number } = read();
    if (!label || !number) return "complete-required";
    return expected && (expected.label !== label || expected.number !== number)
      ? "complete-manually"
      : null;
  };
  if (!root || !find(identifyPhone)) return blocker;
  const initial = read();
  if (initial.label && initial.number) {
    expected = initial;
    return blocker;
  }
  const profile = await getProfile();
  if (!current()) return blocker;
  const answers = JobsProfileAnswers;
  const number = profile?.contactData?.phoneNumber;
  const phone = find(identifyPhone);
  const code = profile && answers.phoneCountrySpec(profile);
  if (!number || !code || !phone) return blocker;
  await JobsFormPipeline.within(
    { root, canProceed: current, ledger: JobsFormPipeline.ledger(root) },
    () =>
      JobsFormPipeline.bind([
        {
          name: "phone-country",
          find: () => (find(identifyPhone) === phone ? country : null),
          answer: () =>
            !read().label &&
            (!phone.value.trim() ||
              answers.nationalPhoneNumber(phone.value) ===
                answers.nationalPhoneNumber(number))
              ? code
              : null,
        },
        {
          name: "phone-national",
          find: () => find(identifyPhone),
          answer: (node) => {
            const { label } = read();
            return !node.value.trim() &&
              label &&
              JobsOptionMatch.pick([label], code)
              ? answers.nationalPhoneNumber(number, label)
              : null;
          },
        },
      ]),
  );
  expected = read();
  return blocker;
}
// Each iCIMS page runs as one page pipeline: declared Profile facts, history
// and disclosures, then the rules (work authorization, sponsorship, age,
// veteran status and the questions page), AI for remaining required answers,
// review and navigation. Sign-in pages take the saved account.
async function icimsRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  ctx: context,
}) {
  const run = async (fill, navigation) => {
    void jobsReportJobTitle(icimsReadApplication().jobTitle);
    const profile = await getProfile();
    await jobsMountManualAnswerControls(context, [
      [
        `//div[contains(@class, 'iCIMS_CandidatePage')]//textarea`,
        `../preceding-sibling::div`,
      ],
      [
        `//div[contains(@class, 'iCIMS_QuestionsPage')]//textarea`,
        `../preceding-sibling::div`,
      ],
    ]);
    await JobsAutomatic.advance({
      profile,
      setMessage,
      canProceed: () => !context?.isInvalid,
      ...navigation,
      fill: fill && ((canProceed) => fill(profile, canProceed)),
    });
  };
  const next = (
    target = jobsFindXPath(JobsPlatformConfig.structure.icims.nextXPath),
  ) => ({
    ...navigationStep(autofillSettings, "next"),
    target: target || undefined,
  });
  const runNumberedStep = async (
    root,
    findTarget,
    readStep,
    lateSelector = undefined,
  ) => {
    const step = (await readStep()) || undefined;
    if (context?.isInvalid || (root && !root.isConnected)) return;
    const target = findTarget() || undefined;
    const action = navigationAction(autofillSettings, step);
    return run(null, {
      root,
      target,
      selector: target ? undefined : lateSelector,
      action,
      stopBefore: step,
      verifyNavigation: async (action) => {
        if ((await readStep()) !== action)
          throw Error("iCIMS 表单进度已变化，请检查当前步骤");
        const currentTarget = findTarget();
        if (!currentTarget || (target && currentTarget !== target))
          throw Error("iCIMS 继续按钮已变化，请检查当前步骤");
      },
    });
  };
  // Cross-origin IForms receive their own content script. Run their fields
  // in that document; the portal wrapper cannot own the inner form's answers.
  // Intermediate IForms may say Next or Submit. The enclosing portal's stage
  // and form counters establish which automatic setting applies.
  if (/^\/forms\/?$/.test(window.location.pathname)) {
    jobsWaitForXPathNodes(JobsPlatformConfig.structure.icims.iformXPath).then(
      async () => {
        const root = JobsPlatformConfig.root(document, "icims");
        if (!root) return;
        const readStep = async () => {
          const result = await chrome.runtime
            .sendMessage({ type: "jobs:icims-iform-step" })
            .catch(() => null);
          if (result?.data === "next" || result?.data === "submit")
            return result.data;
        };
        const { iformContinue, iformSubmitXPath } =
          JobsPlatformConfig.structure.icims;
        const findTarget = () =>
          [...root.querySelectorAll(iformContinue)].at(-1) ||
          jobsFindXPath(iformSubmitXPath, root);
        return runNumberedStep(root, findTarget, readStep, iformContinue);
      },
    );
    return;
  }
  jobsWaitForXPathNodes(
    `//main[@class= '_widget login-id' or @class= '_widget login']`,
  ).then(([widget]) => {
    const hosted = icimsPasswordPage.test(location.href);
    const username = hosted
      ? 'main._widget.login form input[name="username"][readonly]'
      : "#username";
    const password = hosted
      ? 'main._widget.login form #password[type="password"]'
      : "#password";
    const form = hosted && jobsStepControl(password, widget)?.form;
    // iCIMS displays the email as text and keeps its read-only input hidden.
    const lockedUsername = () => form?.querySelector(username);
    const current = () => {
      if (!hosted) return true;
      const user = lockedUsername();
      return (
        !!form?.isConnected &&
        user?.form === form &&
        jobsStepControl(password)?.form === form &&
        accountFieldHolds(user, accountSettings.accountEmail)
      );
    };
    if (!current()) return setMessage("sign-in-yours");
    return jobsAccountStep({
      email: accountSettings.accountEmail,
      password: accountSettings.accountPassword,
      version: accountSettings.accountVersion || 0,
      credentialFields: hosted
        ? `${username},${password}`
        : "#username,#password,#email,#auth-entry-email-input",
      button: hosted
        ? 'main._widget.login form:has(#password[type="password"]) button[type="submit"][name="action"][value="default"][data-action-button-primary="true"]'
        : undefined,
      canProceed: current,
      fill: (canProceed, onFields, writeOptions) =>
        jobsFillAccount(
          [
            {
              find: hosted ? lockedUsername : username,
              value: accountSettings.accountEmail,
            },
            {
              find: hosted ? () => jobsStepControl(password, form) : password,
              value: accountSettings.accountPassword,
            },
          ],
          { canProceed, onFields, ...writeOptions },
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    });
  });
  jobsWaitForXPathNodes(`//div[contains(@class, 'iCIMS_LoginPage')]`).then(() =>
    jobsAccountStep({
      email: accountSettings.accountEmail,
      password: accountSettings.accountPassword,
      version: accountSettings.accountVersion || 0,
      credentialFields: "#username,#password,#email,#auth-entry-email-input",
      kind: "identify",
      pageKey: icimsIdentifyPageKey,
      button: 'input#enterEmailSubmitButton[type="submit"]',
      prepareIdentification: (live) => icimsIdentifyDetails(getProfile, live),
      fill: (canProceed, onFields, writeOptions) =>
        jobsFillAccount(
          [
            { find: `#email`, value: accountSettings.accountEmail },
            ...icimsIdentifyConsents.map((find) => ({
              find,
              topic: "consent",
            })),
          ],
          { canProceed, onFields, ...writeOptions },
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  jobsWaitForXPathNodes(`//div[contains(@class, 'iCIMS_CandidatePage')]`).then(
    async ([page]) => {
      const form = page.closest("form") || page.querySelector("form") || page;
      const login = form.querySelector(icimsProfileLogin);
      const password = form.querySelector(
        '[id="PersonProfileFields.Password"]',
      );
      const confirmation = form.querySelector(
        '[id="PersonProfileFields.Password_Confirm"]',
      );
      const profileButton = (name) =>
        jobsStepControl(
          { find: 'input[type="submit"],button,[role="button"]', name },
          form,
        );
      const existingProfile =
        jobsStepControl('a[href*="/jobs/logout"],a[href^="logout?"]') ||
        profileButton("Update Profile");
      const registering = !existingProfile && login && password && confirmation;
      // iCIMS also renders "Create a login" when updating an existing
      // profile. Its password fields can change the candidate's credentials.
      if (registering)
        await jobsFillAccount(
          [
            { find: () => login, value: accountSettings.accountEmail },
            { find: () => password, value: accountSettings.accountPassword },
            {
              find: () => confirmation,
              value: accountSettings.accountPassword,
            },
          ],
          { canProceed: () => form.isConnected && !context?.isInvalid },
        );
      if (!form.isConnected || context?.isInvalid) return;
      // Profile saves belong to the form run, after uploads and review.
      // Recheck the credential fields the answer scanner deliberately skips.
      const credentials = [login, password, confirmation].filter(Boolean);
      const resolveNavigation = () => {
        const target =
          profileButton("Update Profile") ||
          profileButton("Submit Profile") ||
          (!password &&
            !confirmation &&
            (profileButton("Next") || profileButton("Continue")));
        const ready = registering
          ? accountFieldHolds(login, accountSettings.accountEmail) &&
            accountFieldHolds(password, accountSettings.accountPassword) &&
            accountFieldHolds(confirmation, accountSettings.accountPassword)
          : ((!password && !confirmation) || existingProfile) &&
            credentials.every((node) => node.value === node.defaultValue);
        if (
          target &&
          (!target.form || target.form === form) &&
          inspectIcimsProgress().step === "next" &&
          ready &&
          credentials.every((node) => node.isConnected && node.validity.valid)
        )
          return next(target);
        return {
          action: "fill",
          stopBefore: registering ? "register-profile" : "update-profile",
          target: undefined,
        };
      };
      const navigation = resolveNavigation();
      return run(icimsFillCandidateProfile, {
        root: form,
        ...navigation,
        resolveNavigation,
        verifyNavigation: () => {
          const current = resolveNavigation();
          if (
            !current.target ||
            (navigation.target && navigation.target !== current.target)
          )
            throw Error("档案或登录信息已变化，请检查当前步骤");
        },
      });
    },
  );
  jobsWaitForXPathNodes(`//div[contains(@class, 'iCIMS_QuestionsPage')]`).then(
    () => {
      const target = /** @type {HTMLInputElement | null} */ (
        document.querySelector(JobsPlatformConfig.structure.icims.questionsNext)
      );
      const root = target?.form || undefined;
      return runNumberedStep(
        root,
        () => target,
        () =>
          root && target.isConnected && target.form === root
            ? inspectIcimsProgress().step
            : null,
      );
    },
  );
  jobsWaitForXPathNodes(`//div[contains(@class, 'iCIMS_EEOPage')]`).then(() =>
    run((profile) => icimsFillDisclosures(profile.employmentData), next()),
  );
  // The nested IForm owns its own progress; the portal must not overwrite it
  // with a blanket manual-completion status.
  autofillSettings.saveApplications &&
    jobsWaitForConfirmation("icims").then(async () => {
      (await icimsRecordApplication(), setMessage(null));
    });
}
function icimsReadApplication() {
  // iCIMS reuses its header on login, profile and confirmation steps. Only
  // pair it with actual posting content; an empty receipt title preserves the
  // server's existing role instead of promoting a step heading.
  const heading = document
      .querySelector(".iCIMS_JobContent")
      ?.textContent?.trim()
      ? jobsFindXPath(`//h1[contains(@class, 'iCIMS_Header')]`)
      : null,
    canonical = document
      .querySelector(`link[rel='canonical']`)
      ?.getAttribute(`href`);
  let companyLink = ``;
  if (canonical) {
    try {
      companyLink = new URL(canonical).origin;
    } catch {}
  }
  const url = window.location.href,
    board = url.match(/(https:\/\/[^/]+\.icims\.com\/jobs)/)?.[1];
  companyLink ||= board ? `${board}/dashboard` : ``;
  return {
    jobsSyncProof: "ats_confirmation",
    jobTitle: heading?.textContent || ``,
    jobLink:
      url.match(
        /(https:\/\/[^/]+\.icims\.com\/jobs\/\d+(?:\/[^/]+)?\/job)/,
      )?.[1] || ``,
    companyLink,
  };
}
async function icimsRecordApplication() {
  jobsSaveApplicationRecord(icimsReadApplication());
}

export {
  icimsFormatPhoneNumber,
  icimsList,
  icimsDateBindings,
  icimsFillCandidateProfile,
  icimsFillEducationHistory,
  icimsFillEmploymentHistory,
  icimsFillContact,
  icimsFillAddress,
  icimsAddEntries,
  icimsFillDisclosures,
  icimsRunApplication,
  icimsRecordApplication,
};
import { jobsAccountStep } from "../shared/application-steps.js";
