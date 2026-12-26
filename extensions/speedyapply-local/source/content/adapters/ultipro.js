import { fillHistoryRows } from "../shared/history-rows.js";
import { fillHistoryEditors } from "../shared/history-editor.js";
import {
  jobsAccountStep,
  accountForm,
  loginForm,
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
import { bindApplication } from "../shared/step-watcher.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait, waitWhileCurrent } from "../../../src/custom/dom-wait.js";
import {
  ultiproHostedOrigin,
  ultiproHostedStep,
} from "../../../src/custom/ultipro-account.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { format, parse } from "../../../src/date-fns.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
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
async function ultiproRunApplication(options) {
  const { getProfile, autofillSettings, ctx: context } = options;
  if (ultiproHostedOrigin(location.href))
    return ultiproRunHostedAccount(options);
  // Contact anchors may change while UKG is still mounting the application.
  const ids = new URL(location.href).searchParams.getAll("opportunityId");
  const runForm = bindApplication(
    options,
    /\/OpportunityApply\/?$/i.test(location.pathname) &&
      ids.length === 1 &&
      ids[0]
      ? () => location.origin + location.pathname + location.search
      : undefined,
  );
  const credentialFields =
    "#Email,#Password,#ConfirmPassword,.username input,.passphrase input";
  jobsWaitForXPathNodes(`//form[@id='register_form']`).then(async () =>
    jobsAccountStep(options, {
      credentialFields,
      kind: "create-account",
      fill: accountForm(async (login) => {
        const details = registrationFields(await getProfile());
        return [
          details.firstName("#FirstName"),
          details.lastName("#FamilyName"),
          login.email("#Email"),
          login.password("#Password"),
          login.password("#ConfirmPassword"),
          details.phone("#PhoneNumber"),
        ];
      }),
    }),
  );
  jobsWaitForXPathNodes(`//form[contains(@class, 'auth-form')]`).then(() =>
    jobsAccountStep(options, {
      credentialFields,
      fill: ultiproFillLogin,
    }),
  );
  // UKG mounts a hidden shell before the application is usable. Resolve the
  // live root again after loading the Profile, as the shell can be replaced.
  const waitForForm = () =>
    JobsDOMWait.until(() => JobsPlatformConfig.root(document, "ultipro"), {
      signal: context?.signal,
    });
  waitForForm().then((initial) => {
    if (!initial || context?.signal?.aborted) return;
    return runForm(null, async ({ profile, current, advance }) => {
      const person = profileFields(profile);
      const root = await waitForForm();
      if (!root || !current() || root.id !== initial.id) return;
      // UKG collects contact details separately after hosted authentication.
      // This step has no credentials and must never inherit application submit.
      if (root.id === "registrationDetailsForm")
        return advance({
          root,
          action: "fill",
          stopBefore: "create-account",
          fill: (_, canProceed) =>
            JobsFormPipeline.bind(
              [
                person.firstName('input[name="firstName"]'),
                person.lastName('input[name="lastName"]'),
                person.phone('input[name="phoneNumber"]'),
                consentField(
                  "privacy",
                  JobsPlatformConfig.structure.ultipro.privacy,
                ),
              ],
              { canProceed },
            ),
        });
      const navigated = await advance({
        root,
        manualControls: [[`//textarea`, `preceding-sibling::label`]],
        ...jobsFormNavigation("ultipro", root, autofillSettings),
        fill: ultiproFillApplication,
      });
      // Submitting asks whether to continue without further attachments.
      if (
        !navigated ||
        !current() ||
        JobsAutomatic.state(root)?.navigation !== "submit"
      )
        return;
      const confirm = await JobsDOMWait.until(
        () =>
          !current() ||
          document.querySelector(
            "button[data-automation='attachments-modal-yes']",
          ),
        { signal: context?.signal },
      );
      if (current() && confirm) JobsPageActions.click(confirm);
    });
  });
  jobsWatchConfirmation("ultipro", () =>
    ultiproReadApplication(Boolean(autofillSettings.saveApplications)),
  );
}
async function ultiproRunHostedAccount(options) {
  const { accountSettings: account, setMessage: report, ctx } = options;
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
  return jobsAccountStep(options, {
    kind,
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
    fill: loginForm(
      () => root.querySelector(identity),
      () => root.querySelector(password),
    ),
    canProceed: () => activeForm() === root,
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
const ultiproFillLogin = loginForm(
  "//*[contains(@class, 'username')]//input",
  "//*[contains(@class, 'passphrase')]//input",
);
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

  const geo = addressFields(profile.addressData);

  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          // The state list is loaded for the chosen country.
          geo.country(`#Country`, {
            after: JobsFormPipeline.settleForm,
          }),
          geo.address1(`#AddressLine1`),
          geo.address2(`#AddressLine2`),
          geo.city(`#City`),
          geo.state(`#State`),
          geo.postalCode(`#PostalCode`),
          person.phone(`#Phone`),
        ]),
      employment: () =>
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
      education: () =>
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
      skills: () => ultiproFillSkills(profile.skillsData, canProceed),
      links: () => ultiproFillWebsites(profile.websiteData, canProceed),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(
          profile.resumeData,
          `${ultiproSection("Documents", "文档").region}//input[@data-automation='upload-file-input']`,
          true,
        ),
      source: () => ultiproFillApplicationSource(profile),
      disclosures: () => ultiproFillDisclosures(profile.employmentData),
    },
    canProceed,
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
// Both inline editors leave saved entries alone. Only the editor we
// opened may be saved, even if a later step has an identical Save button.
async function editEmptySection(section, edit, ready, canProceed, fill) {
  const { region, action } = section;
  const live = () => JobsPageActions.live(canProceed);
  if (
    !live() ||
    jobsFindXPath(
      `${region}//ul[contains(@class, 'listtype') and count(li) > 0]`,
    ) ||
    !jobsClick(action(edit[0], edit[1]), true)
  )
    return;
  const editor = await waitWhileCurrent(
    document,
    () => {
      const root = jobsFindXPath(region);
      return root instanceof Element && root.matches(ready) && root;
    },
    live,
    5000,
  );
  if (!editor) return;
  const current = () =>
    live() && editor.isConnected && jobsFindXPath(region) === editor;
  const result = await fill(editor, current);
  if (result?.hold || !current()) return result;
  JobsPageActions.click(
    editor.querySelector('[data-automation="save-button"]'),
  );
}

// UltiPro prepends each new link. Pair the title with the chosen URL row.
async function ultiproFillWebsites(websites, canProceed = () => true) {
  const links = jobsProfileWebsiteEntries(websites);
  if (!links.length) return;
  const section = ultiproSection("Links", "链接");
  return editEmptySection(
    section,
    ["Edit Links", "编辑链接"],
    ':has(input[data-automation="url-textbox"])',
    canProceed,
    (root, live) => {
      const fields = (type) => [
        ...root.querySelectorAll(`input[data-automation="${type}-textbox"]`),
      ];
      const rows = () => fields("url");
      const title = (row) => fields("title")[rows().indexOf(row)];
      return fillHistoryRows({
        entries: links,
        root,
        rows,
        canProceed: live,
        identity: (row) => ({ url: row.value }),
        occupied: (row) => !!title(row)?.value,
        add: () => jobsClick(section.action("Add Link", "添加链接"), true),
        bindings: (entry, row) => [
          { name: "link-title", find: () => title(row), answer: entry.name },
          historyFields(entry).url(() => row),
        ],
      });
    },
  );
}

async function ultiproFillSkills(skills, canProceed = () => true) {
  if (!skills?.length) return;
  return editEmptySection(
    ultiproSection("Skills", "技能"),
    ["Edit Skills", "编辑技能"],
    '[aria-expanded="true"]',
    canProceed,
    (editor, live) =>
      JobsFormPipeline.bind([skillsField(() => editor, skills)], {
        canProceed: live,
      }),
  );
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
  ultiproFillLogin,
  ultiproFillApplication,
  ultiproFillApplicationSource,
  ultiproMonthBindings,
  ultiproFillDisclosures,
  ultiproFillWebsites,
  ultiproFillSkills,
  ultiproAddEntries,
};
