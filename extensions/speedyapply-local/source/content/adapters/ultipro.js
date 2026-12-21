import { fillHistoryEditors } from "../shared/history-editor.js";
import {
  accountCredentials,
  accountFields,
  registrationFields,
} from "../shared/account-fields.js";
import {
  profileFields,
  consentField,
  addressFields,
  historyFields,
  disclosureFields,
  skillsField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  ultiproHostedOrigin,
  ultiproHostedStep,
} from "../../../src/custom/ultipro-account.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { format, parse } from "../../../src/date-fns.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitAndClick,
  jobsWaitForXPathNodes,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";
function ultiproMonthYearParts(monthValue) {
  const date = parse(monthValue, `yyyy-MM`, new Date());
  return { month: format(date, `MMM`), year: format(date, `yyyy`) };
}
// The UltiPro application runs as one page pipeline: declared Profile facts,
// history, skills, links and disclosures, then the rules (referral, veteran
// status and the other questions), AI for remaining required answers, review
// and navigation. Sign-in and registration take the saved account.
async function ultiproRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  if (ultiproHostedOrigin(location.href))
    return ultiproRunHostedAccount(
      accountSettings,
      autofillSettings,
      setMessage,
      context,
    );
  const credentialFields =
    "#Email,#Password,#ConfirmPassword,.username input,.passphrase input";
  jobsWaitForXPathNodes(`//form[@id='register_form']`).then(async () =>
    jobsAccountStep({
      ...accountCredentials(accountSettings),
      credentialFields,
      kind: "create-account",
      fill: async (canProceed, onFields, writeOptions) =>
        ultiproFillRegistration(
          accountSettings,
          await getProfile(),
          canProceed,
          onFields,
          writeOptions,
        ),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  jobsWaitForXPathNodes(`//form[contains(@class, 'auth-form')]`).then(() =>
    jobsAccountStep({
      ...accountCredentials(accountSettings),
      credentialFields,
      fill: (canProceed, onFields, writeOptions) =>
        ultiproFillLogin(accountSettings, canProceed, onFields, writeOptions),
      settings: autofillSettings,
      report: setMessage,
      ctx: context,
    }),
  );
  // UKG mounts a hidden shell before the application is usable. Resolve the
  // live root again after loading the Profile, as the shell can be replaced.
  const waitForForm = () =>
    JobsDOMWait.until(() => JobsPlatformConfig.root(document, "ultipro"), {
      signal: context?.signal,
    });
  waitForForm().then(async (initial) => {
    if (!initial || context?.signal?.aborted) return;
    const profile = await getProfile();
    const person = profileFields(profile);
    const root = await waitForForm();
    if (!root || context?.signal?.aborted) return;
    // UKG collects contact details separately after hosted authentication.
    // This step has no credentials and must never inherit application submit.
    if (root.id === "registrationDetailsForm")
      return JobsAutomatic.advance({
        root,
        profile,
        setMessage,
        action: "fill",
        stopBefore: "create-account",
        fill: () =>
          JobsFormPipeline.bind([
            person.firstName('input[name="firstName"]'),
            person.lastName('input[name="lastName"]'),
            person.phone('input[name="phoneNumber"]'),
            consentField(
              "privacy",
              JobsPlatformConfig.structure.ultipro.privacy,
            ),
          ]),
      });
    await jobsMountManualAnswerControls(context, [
      [`//textarea`, `preceding-sibling::label`],
    ]);
    const navigated = await JobsAutomatic.advance({
      root,
      profile,
      setMessage,
      ...jobsFormNavigation("ultipro", root, autofillSettings),
      fill: (current) => ultiproFillApplication(profile, current),
    });
    // Submitting asks whether to continue without further attachments.
    if (navigated && JobsAutomatic.state(root)?.navigation === "submit")
      jobsWaitAndClick(`button[data-automation='attachments-modal-yes']`);
  });
  jobsWatchConfirmation("ultipro", () =>
    ultiproReadApplication(Boolean(autofillSettings.saveApplications)),
  );
}
async function ultiproRunHostedAccount(account, settings, report, ctx) {
  const loginFields = accountFields(account);

  const kind = ultiproHostedStep(location.href);
  if (!kind || !account.canReadLocal) return report("sign-in-yours");
  const signup = kind === "create-account";
  const email = signup ? "email" : "username";
  const identity = `input#${email}[name="${email}"][type="text"][autocomplete="email"]`;
  const password = `input#password[name="password"][type="password"][autocomplete="${signup ? "new" : "current"}-password"]`;
  const button = 'button[name="action"][type="submit"]';
  const registrationLink = 'a[href^="/u/signup?"]';
  const form = `form:has(${identity}):has(${password}):has(${button})`;
  const visible = JobsControlFields.create(document).visible;
  const activeForm = () => {
    const candidates = [...document.querySelectorAll(form)].filter(
      (node) =>
        visible(node) &&
        [identity, password, button].every(
          (selector) =>
            node.querySelectorAll(selector).length === 1 &&
            visible(node.querySelector(selector)),
        ),
    );
    return candidates.length === 1 ? candidates[0] : null;
  };
  const root = await JobsDOMWait.until(activeForm, { signal: ctx?.signal });
  if (!root || ctx?.isInvalid) return;
  return jobsAccountStep({
    kind,
    ...accountCredentials(account),
    credentialFields: `${form} ${identity},${form} ${password}`,
    button: `${form} ${button}`,
    switchToCreateAccount: signup ? undefined : registrationLink,
    loginRejected: signup
      ? undefined
      : () => {
          const error = document.getElementById("error-element-password");
          // UKG marks both fields when it rejects the credential pair.
          return !!(
            root.querySelector(`${identity}[aria-invalid="true"]`) &&
            root.querySelector(
              `${password}[aria-invalid="true"][aria-describedby~="error-element-password"]`,
            ) &&
            error?.textContent.trim() &&
            visible(error)
          );
        },
    fill: (canProceed, onFields, writeOptions) =>
      jobsFillAccount(
        [
          loginFields.email(() => root.querySelector(identity)),
          loginFields.password(() => root.querySelector(password)),
        ],
        { canProceed, onFields, ...writeOptions },
      ),
    canProceed: () => activeForm() === root,
    settings,
    report,
    ctx,
  });
}
function ultiproReadApplication(record = true) {
  const heading = document.querySelector(`h1`)?.textContent;
  const jobTitle = heading?.includes(`You applied for`)
    ? heading.replace(/^You applied for /, ``)
    : ``;
  const companyLink =
    /** @type {HTMLAnchorElement} */ (document.querySelector(`a.navbar-brand`))
      ?.href ||
    window.location.href.match(
      /^https:\/\/[^/]+\.ultipro\.(com|ca)\/[^/]+\/JobBoard\/[^/]+/,
    )?.[0] ||
    ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  return {
    jobTitle,
    jobLink: ``,
    companyLink,
  };
}
async function ultiproFillRegistration(
  accountSettings,
  profile,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const details = registrationFields(profile);
  const loginFields = accountFields(accountSettings);

  return jobsFillAccount(
    [
      details.firstName(`#FirstName`),
      details.lastName(`#FamilyName`),
      loginFields.email(`#Email`),
      loginFields.password(`#Password`),
      loginFields.password(`#ConfirmPassword`),
      details.phone(`#PhoneNumber`),
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function ultiproFillLogin(
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  const loginFields = accountFields(accountSettings);

  return jobsFillAccount(
    [
      loginFields.email(`//*[contains(@class, 'username')]//input`),
      loginFields.password(`//*[contains(@class, 'passphrase')]//input`),
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
// The translated section heading and action change together. Keep selectors
// tied to that section so the resume attachment cannot target the parser.
function ultiproSection(title, localTitle) {
  const heading = `//h2[contains(text(),'${title}') or normalize-space(.)='${localTitle}']`;
  return {
    region: `${heading}/../../following-sibling::div[1]`,
    action: (label, localLabel) =>
      `${heading}/following-sibling::span[3]//button[@aria-label='${label}' or @aria-label='${localLabel}']`,
  };
}
async function ultiproFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const geo = addressFields(profile.addressData);
  await section(`contact`, () =>
    JobsFormPipeline.bind([
      // The state list is loaded for the chosen country.
      geo.country(`#Country`, {
        after: () =>
          JobsFormPipeline.settled(
            document.querySelector(`#OpportunityApply`) || document.body,
            { canProceed },
          ),
      }),
      geo.address1(`#AddressLine1`),
      geo.address2(`#AddressLine2`),
      geo.city(`#City`),
      geo.state(`#State`),
      geo.postalCode(`#PostalCode`),
      person.phone(`#Phone`),
    ]),
  );
  await section(`employment`, () =>
    ultiproAddEntries(
      ["Work Experience", "工作经验"],
      ["Add Experience", "添加工作经验"],
      profile.jobData,
      (entry, item) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.title(
            `${item}//input[@data-automation='job-title-textbox']`,
          ),
          recordFields.company(
            `${item}//input[@data-automation='company-textbox']`,
          ),
          recordFields.location(
            `${item}//input[@data-automation='location-textbox']`,
          ),
          ...ultiproMonthBindings(item, `from`, entry.startDate),
          ...(entry.endDate && !entry.currentlyWorkHere
            ? ultiproMonthBindings(item, `to`, entry.endDate)
            : []),
          recordFields.description(
            `${item}//textarea[@data-automation='description-textarea']`,
          ),
        ];
      },
      canProceed,
    ),
  );
  await section(`education`, () =>
    ultiproAddEntries(
      ["Education", "教育信息"],
      ["Add Education", "添加教育信息"],
      profile.educationData,
      (entry, item) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.school(
            `${item}//input[@data-automation='school-textbox']`,
          ),
          recordFields.degree(
            `${item}//input[@data-automation='degree-textbox']`,
          ),
          recordFields.majorOption(
            `${item}//select[@data-automation='major-dropdown']`,
          ),
          ...ultiproMonthBindings(item, `from`, entry.startDate),
          ...ultiproMonthBindings(
            item,
            `to`,
            educationHistory(entry).attendanceEnd,
          ),
        ];
      },
      canProceed,
    ),
  );
  await section(`skills`, () => ultiproFillSkills(profile.skillsData));
  await section(`links`, () => ultiproFillWebsites(profile.websiteData));
  await section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      jobsUploadResume(
        profile.resumeData,
        `${ultiproSection("Documents", "文档").region}//input[@data-automation='upload-file-input']`,
        true,
      ),
  );
  await section(`source`, () => ultiproFillApplicationSource(profile));
  await section(`disclosures`, () =>
    ultiproFillDisclosures(profile.employmentData),
  );
}
async function ultiproFillApplicationSource(profile) {
  const person = profileFields(profile);
  await JobsFormPipeline.bind([
    person.source(`//select[@data-automation='applicant-source-dropdown']`),
  ]);
}
// A month field is a month list and a year box.
function ultiproMonthBindings(item, edge, date) {
  return date
    ? [
        {
          name: `${edge}-month`,
          find: `${item}//select[@data-automation='${edge}-month-dropdown']`,
          answer: JobsProfileAnswers.datePartSpec(date, "month"),
        },
        {
          name: `${edge}-year`,
          find: `${item}//input[@data-automation='${edge}-year-textbox']`,
          answer: ultiproMonthYearParts(date).year,
        },
      ]
    : [];
}
// A declined answer the list cannot take uses the question's decline box.
async function ultiproFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const select = (name) => `//select[@data-automation='${name}']`;
  const withDecline = async (name, topic, decline) => {
    const binding = disclose(topic, select(name));
    if (topic === "veteran" && !binding.answer?.declined) return;
    const [selected] = await JobsFormPipeline.bind([binding]);
    if (!selected && binding.answer?.declined)
      await JobsFormPipeline.bind([
        {
          name: `${topic}-decline`,
          find: `//input[@data-automation='${decline}']`,
          checked: true,
          whenEmpty: select(name),
        },
      ]);
  };
  await withDecline(
    `country-questions-gender`,
    `gender`,
    `gender-decline-checkbox`,
  );
  await withDecline(
    `country-questions-ethnic-origin`,
    `hispanic`,
    `ethnic-origin-decline-checkbox`,
  );
  await JobsFormPipeline.bind([
    disclose("race", () =>
      ((race) =>
        race && JobsControlFields.create(document).visible(race) ? race : null)(
        jobsFindXPath(select(`country-questions-race`)),
      ),
    ),
  ]);
  // An ordinary veteran answer is the rules'; a declined one uses the decline box.
  await withDecline(
    `country-questions-us-federal-contractor`,
    `veteran`,
    `us-federal-contractor-question-decline-checkbox`,
  );
  await JobsFormPipeline.bind([
    disclose(
      "disability",
      `//input[@data-automation='disability-status-yes' or @data-automation='disability-status-no' or @data-automation='disability-status-decline']`,
    ),
  ]);
}
// Structure: the Links editor is opened when it is empty; each link row is
// added at the top with the Add Link button.
async function ultiproFillWebsites(websites) {
  const links = jobsProfileWebsiteEntries(websites);
  const { region, action } = ultiproSection("Links", "链接");
  const edit = action("Edit Links", "编辑链接");
  if (
    !links.length ||
    !jobsFindXPath(edit) ||
    jobsFindXPath(
      `${region}//ul[contains(@class, 'listtype') and count(li) > 0]`,
    ) !== null
  )
    return;
  jobsClick(edit, true);
  if (
    !(await JobsDOMWait.until(
      () =>
        jobsFindXPath(`(${region}//input[@data-automation='url-textbox'])[1]`),
      { timeout: 5000 },
    ))
  )
    return;
  for (let index = 0; index < links.length; index++) {
    const row = (input) =>
      jobsFindXPath(`(${region}//input[@data-automation='${input}'])[1]`);
    await JobsFormPipeline.bind([
      {
        name: `link-title-${index}`,
        find: () => row(`title-textbox`),
        answer: links[index].name,
      },
      {
        name: `link-url-${index}`,
        find: () => row(`url-textbox`),
        answer: links[index].url,
      },
    ]);
    if (index < links.length - 1) {
      const previous = row(`url-textbox`);
      jobsClick(action("Add Link", "添加链接"), true);
      if (
        !(await JobsDOMWait.until(() => row(`url-textbox`) !== previous, {
          timeout: 5000,
        }))
      )
        break;
    }
  }
  jobsClick(`${region}//button[@data-automation='save-button']`, true);
}
// Skills are free-text tags added in the Skills editor.
async function ultiproFillSkills(skills) {
  const { region, action } = ultiproSection("Skills", "技能");
  const edit = action("Edit Skills", "编辑技能");
  if (
    !skills?.length ||
    !jobsFindXPath(edit) ||
    jobsFindXPath(
      `${region}//ul[contains(@class, 'listtype') and count(li) > 0]`,
    )
  )
    return;
  jobsClick(edit, true);
  const editor = await JobsDOMWait.until(
    () => jobsFindXPath(`${region}[@aria-expanded='true']`),
    { timeout: 5000 },
  );
  if (!editor) return;
  await JobsFormPipeline.bind([skillsField(() => editor, skills)]);
  const save = editor.querySelector(`[data-automation="save-button"]`);
  if (save) JobsPageActions.click(save);
}
// Structure: each Profile entry is added at the top of its section and
// edited in its dialog, which closes when saved.
async function ultiproAddEntries(
  [title, localTitle],
  [button, localButton],
  entries,
  bindings,
  canProceed = () => true,
) {
  const { region, action } = ultiproSection(title, localTitle);
  const add = action(button, localButton);
  const list = `${region}//ul[contains(@class, 'listtype')]`;
  const root = jobsFindXPath(region);
  if (!(root instanceof Element) || !jobsFindXPath(add)) return;
  const cards = () => root.querySelectorAll("ul[class*=listtype] > li");
  const editor = () =>
    [...cards()].find(
      (row) =>
        row.querySelector("[data-automation='save-button']") &&
        !row.querySelector(".dialogBox:not(.in)"),
    );
  return fillHistoryEditors({
    name: title === "Education" ? "education" : "experience",
    entries,
    canProceed,
    root,
    cards,
    editor,
    add: () => jobsFindXPath(add),
    save: (open) => open.querySelector("[data-automation='save-button']"),
    bindings: (entry, open) =>
      bindings(entry, `(${list}/li)[${[...cards()].indexOf(open) + 1}]`),
  });
}

export {
  ultiproMonthYearParts,
  ultiproRunApplication,
  ultiproFillRegistration,
  ultiproFillLogin,
  ultiproFillApplication,
  ultiproFillApplicationSource,
  ultiproMonthBindings,
  ultiproFillDisclosures,
  ultiproFillWebsites,
  ultiproFillSkills,
  ultiproAddEntries,
};
import { jobsAccountStep } from "../shared/application-steps.js";
