import {
  confirmResume,
  resumePending,
} from "../../../src/custom/upload-completion.js";
import { accountCredentials } from "../shared/account-fields.js";
import { workdayAccountNotice } from "../shared/workday-account-notice.js";
import { isWorkdayReceipt } from "../../../src/custom/receipt-sites.js";
import {
  historyFields,
  disclosureFields,
  consentField,
  profileFields,
  addressFields,
  signatureField,
} from "../shared/profile-fields.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
import {
  navigationAction,
  navigationStep,
} from "../../../src/custom/autofill-settings.js";
import {
  fillHistoryRows,
  fillBoundHistoryRows,
} from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import {
  JobsWorkdayControls,
  workdaySourcePrompt,
} from "../../../src/custom/workday-controls.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFillAccount,
  jobsFindAllXPath,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";

const workdayRegistrationConsent =
  "input[type='checkbox'][data-automation-id='createAccountCheckbox']";

function workdayFillAccount(
  email,
  password,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  return jobsFillAccount(
    [
      { find: `input[data-automation-id='email']`, value: email },
      { find: `input[data-automation-id='password']`, value: password },
      { find: `input[data-automation-id='verifyPassword']`, value: password },
      {
        find: workdayRegistrationConsent,
        topic: "consent",
      },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
// Sign-in is a step of the application. The person's 自动下一页 setting
// permits a remembered Sign In or first default registration attempt. Other
// credentials stay with the person. Password reset remains manual.
async function workdayAccountStep(
  kind,
  button,
  account,
  settings,
  report,
  ctx,
  canProceed = () => true,
  notice = "",
  afterVerification = false,
) {
  return jobsAccountStep({
    notice,
    afterVerification,
    registrationConsent: workdayRegistrationConsent,
    ...accountCredentials(account ?? {}),
    credentialFields:
      'input[data-automation-id="email"],input[data-automation-id="password"],input[data-automation-id="verifyPassword"]',
    providers: JobsPlatformConfig.structure.workday.signInProviders,
    kind,
    switchToSignIn: JobsPlatformConfig.structure.workday.signInLink,
    switchToCreateAccount:
      JobsPlatformConfig.structure.workday.createAccountLink,
    button:
      kind === "sign-in"
        ? JobsPlatformConfig.structure.workday.signInControl
        : kind === "create-account"
          ? JobsPlatformConfig.structure.workday.createAccountControl
          : button,
    settings,
    report,
    ctx,
    canProceed,
    fill: (canProceed, onFields, writeOptions) =>
      workdayFillAccount(
        account?.accountEmail,
        account?.accountPassword,
        canProceed,
        onFields,
        writeOptions,
      ),
  });
}
// Returning to the chooser retires the previous account form, even at the
// same URL. Choice memory and automatic quotas live in the worker.
function workdayWatchAccountSteps(
  account,
  settings,
  report,
  context,
  onMailOpened,
  pageSession,
) {
  const config = JobsPlatformConfig.structure.workday;
  const reader = JobsControlFields.create(document);
  const steps = [
    { kind: "choose-sign-in", selector: config.signInChoices },
    { kind: "sign-in", selector: config.signInControl },
    { kind: "create-account", selector: config.createAccountControl },
    { kind: "reset", selector: '[data-automation-id="resetPasswordButton"]' },
  ];
  let current = null,
    accountPhase = "",
    currentNotice = "",
    resumed = false,
    controller = null,
    stopped = false;
  const stop = () => {
    stopped = true;
    controller?.abort();
    observer.disconnect();
    onMailOpened?.(null);
    window.removeEventListener("pagehide", stop);
  };
  const read = () => {
    if (isWorkdayReceipt(location.href)) return;
    return steps
      .map((step) => ({
        ...step,
        node: [...document.querySelectorAll(step.selector)].find((node) =>
          reader.visible(node),
        ),
      }))
      .find((step) => step.node);
  };
  // Workday can keep the same submit button and put the response outside
  // its form. A resend link or "may need verification" alone is only help.
  const inspect = (afterVerification = false) => {
    if (stopped || context?.isInvalid) return;
    const next = read();
    const response = isWorkdayReceipt(location.href)
      ? ""
      : workdayAccountNotice(
          document,
          document.body,
          next?.kind === "sign-in",
          reader.visible,
        );
    const unchanged =
      next?.node === current?.node &&
      next?.kind === current?.kind &&
      response === currentNotice;
    if (afterVerification) {
      // Workday leaves the original notice in place until Sign In is pressed
      // again. Only a completed helper for that same step may resume it.
      if (
        resumed ||
        !unchanged ||
        response !== "account-verification" ||
        !["sign-in", "create-account"].includes(next?.kind) ||
        navigationAction(settings, "next") !== "next"
      )
        return;
    } else if (unchanged) return;
    resumed = afterVerification;
    controller?.abort();
    // A dismissed login can leave a search page with no next form.
    // Never clear a newer report from the application or receipt observer.
    const clearStatus =
      accountPhase && (!pageSession || pageSession.phase === accountPhase);
    // Reusing the same login keeps its notice until a new report or removal.
    // Sign In can remove the form synchronously, before the press is recorded.
    if (!afterVerification) accountPhase = "";
    current = next;
    currentNotice = response;
    if (!next) {
      if (response) {
        accountPhase = response;
        report(response);
      } else if (clearStatus) report("idle");
      return;
    }
    controller = new AbortController();
    const signal = controller.signal;
    const stepContext = {
      signal,
      get isInvalid() {
        return signal.aborted || context?.isInvalid;
      },
    };
    void workdayAccountStep(
      next.kind,
      next.selector,
      account,
      settings,
      (phase, meta) => {
        if (stepContext.isInvalid) return;
        accountPhase = phase;
        return report(phase, meta);
      },
      stepContext,
      () => read()?.node === next.node,
      afterVerification ? "" : response,
      afterVerification,
    ).catch((error) => {
      if (!stepContext.isInvalid) reportFailure(report, error);
    });
  };
  const observer = new MutationObserver(() => inspect());
  onMailOpened?.(() => inspect(true));
  observer.observe(document.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "class", "style"],
  });
  context?.signal?.addEventListener("abort", stop, { once: true });
  window.addEventListener("pagehide", stop, { once: true });
  inspect();
}
async function workdayAddRepeatedSection(addButtonXPath, sectionXPath) {
  const reader = JobsControlFields.create(document),
    url = location.href;
  let scope;
  const failed = () =>
    location.href !== url ||
    reader.pageFailure() ||
    (scope && !reader.visible(scope));
  const existing = jobsFindXPath(sectionXPath);
  if (existing) return existing;
  const button = await JobsDOMWait.until(
    () => (failed() ? { cancelled: true } : jobsFindXPath(addButtonXPath)),
    { timeout: 5000 },
  );
  if (!button || button.cancelled || failed())
    throw Error("Workday 添加条目前页面未就绪");
  scope =
    button.closest(
      '[data-automation-id="myExperiencePage"],[data-automation-id="applyFlowMyExpPage"]',
    ) || button.closest("main,form");
  JobsDiagnostics?.note("auto_repeat_section_add", null, sectionXPath);
  jobsClick(addButtonXPath, true);
  const result = await JobsDOMWait.until(
    () => (failed() ? { cancelled: true } : jobsFindXPath(sectionXPath)),
    { timeout: 5000 },
  );
  if (!result || result.cancelled || failed()) {
    JobsDiagnostics?.note(
      "auto_repeat_section_failed",
      null,
      reader.pageFailure() ? "site_error" : "section_not_available",
    );
    throw Error("Workday 未成功添加条目，已停止自动填写");
  }
  return result;
}
async function workdayUploadResume(resume, canProceed = () => true) {
  const selector = `[aria-labelledby='Resume/CV-section'],[data-automation-id='resumeUpload'],[data-fkit-id='resumeAttachments--attachments']`;
  const scope =
    document.querySelector(selector) ||
    document.querySelector('[data-automation-id="quickApplyPage"]');
  if (!scope || !JobsPageActions.live(canProceed)) return null;
  const reader = JobsControlFields.create(document);
  const completed = () =>
    scope.isConnected &&
    [...scope.querySelectorAll('[data-automation-id="file-upload-item"]')].some(
      (item) =>
        item
          .querySelector('[data-automation-id="file-upload-item-name"]')
          ?.textContent?.trim() === resume.fileName &&
        item.querySelector('[data-automation-id="delete-file"]') &&
        ![
          ...scope.querySelectorAll(
            '[aria-invalid="true"],[data-automation-id="inputAlert"],[role="progressbar"]',
          ),
        ].some(
          (status) =>
            reader.visible(status) &&
            (status.matches('[aria-invalid="true"],[role="progressbar"]') ||
              status.textContent?.trim()),
        ),
    );
  if (completed()) return null;
  const pending = () =>
    !!scope.querySelector(
      '[data-automation-id="file-upload-item"],[role="progressbar"],[aria-busy="true"]',
    );
  const picker = () => scope.querySelector('input[type="file"]');
  if (!pending() && !picker())
    await JobsDOMWait.until(
      () =>
        !JobsPageActions.live(canProceed) ||
        !scope.isConnected ||
        pending() ||
        picker(),
      { root: scope, timeout: 3000 },
    );
  if (!scope.isConnected) return resumePending;
  const input = picker();
  const hold = await confirmResume(input, completed, canProceed, {
    pending: pending(),
    start: () => jobsUploadResume(resume, 'input[type="file"]', false, scope),
  });
  if (hold) return hold;
  await JobsFormPipeline.settled(document, { canProceed });
  return completed() ? null : resumePending;
}
async function workdayFillVoluntaryDisclosures(profile) {
  const disclose = disclosureFields(profile.employmentData);
  const results = await JobsFormPipeline.bind([
    disclose("race", () =>
      JobsWorkdayControls.listbox(
        document.querySelector(
          '[data-automation-id="ethnicityDropdown"],[name="ethnicity"],[data-automation-id="ethnicityPrompt"],[data-automation-id="ethnicityMulti-CheckboxGroup"]',
        ),
      ),
    ),
    disclose("gender", () =>
      JobsWorkdayControls.listbox(
        document.querySelector('[data-automation-id="gender"],[name="gender"]'),
      ),
    ),
    disclose("hispanic", () =>
      JobsWorkdayControls.listbox(
        document.querySelector(
          '[data-automation-id="hispanicOrLatino"],[name="hispanicOrLatino"]',
        ),
      ),
    ),
    ...["agreementCheckbox", "acceptTermsAndAgreements"].map((id) =>
      consentField(id, () =>
        document.querySelector(
          '[data-automation-id="' + id + '"],[name="' + id + '"]',
        ),
      ),
    ),
  ]);
  return results[0] || null;
}
async function workdayFillExperiencePage(profile, canProceed = () => true) {
  return JobsFormPipeline.sections(
    {
      employment:
        profile.jobData?.length &&
        (() => workdayFillEmploymentHistory(profile.jobData, canProceed)),
      education:
        profile.educationData?.length &&
        (() => workdayFillEducationHistory(profile.educationData, canProceed)),
      resume:
        profile.resumeData?.resumeBase64 &&
        (() => workdayUploadResume(profile.resumeData, canProceed)),
      languages:
        profile.languageData?.length &&
        (() => workdayFillLanguages(profile.languageData)),
      skills:
        profile.skillsData?.length &&
        (() => workdayFillSkills(profile.skillsData)),
      websites:
        jobsProfileWebsiteEntries(profile.websiteData || {}).length &&
        (() => workdayFillWebsites(profile.websiteData)),
    },
    canProceed,
  );
}
async function workdayFillEmploymentHistory(entries, canProceed = () => true) {
  const lower = jobsLowercaseXPath("@aria-labelledby"),
    workSection = `(contains(${lower}, 'work') or contains(${lower}, 'experience')) and not(contains(${lower}, 'network'))`;
  const addPath = `//button[contains(@aria-label, 'Add') and (contains(@aria-label, 'Work') or contains(@aria-label, 'Experience') or contains(@aria-label, 'Professional')) and not(@disabled)] | //div[${workSection} and contains(@aria-labelledby, 'section')]//button[@data-automation-id='add-button']`;
  const rows = () => {
    const candidates = jobsFindAllXPath(
      `//div[starts-with(@data-automation-id,'workExperience-') or (${workSection} and contains(@aria-labelledby,'-panel'))]`,
    ).filter((row) => row.querySelector(title) || row.querySelector(company));
    return candidates.filter(
      (row) =>
        !candidates.some((other) => other !== row && row.contains(other)),
    );
  };
  const company =
      'input[data-automation-id="company"],input[name="companyName"]',
    title = 'input[data-automation-id="jobTitle"],input[name="jobTitle"]';
  if (!rows().length && !jobsFindXPath(addPath)) return;
  return fillHistoryRows({
    entries,
    rows,
    root: document,
    canProceed,
    add: () => JobsPageActions.click(jobsFindXPath(addPath)),
    identity: (row) => ({
      company: row.querySelector(company)?.value,
      jobTitle: row.querySelector(title)?.value,
    }),
    occupied: (row) =>
      JobsControlFields.create(document, () => row)
        .scan()
        .some((field) => field.public.filled),
    bindings: (entry, row) => {
      const recordFields = historyFields(entry);
      const index = entries.indexOf(entry);
      const find = (selector) => () => row.querySelector(selector);
      const replace = (binding) => ({
        ...binding,
        name: "employment-" + index + "-" + binding.name,
        replace: true,
      });
      const month = (edge) => {
        const wrapper = row.querySelector(
          `[data-automation-id="formField-${edge}Date"]`,
        );
        return (
          wrapper?.querySelector('[data-automation-id="dateInputWrapper"]') ||
          wrapper
        );
      };
      return [
        replace(recordFields.title(find(title))),
        replace(recordFields.company(find(company))),
        replace(
          recordFields.location(
            find('input[data-automation-id="location"],input[name="location"]'),
          ),
        ),
        replace(recordFields.startDate(() => month("start"))),
        replace(recordFields.endDate(() => month("end"))),
        {
          name: `employment-${index}-current`,
          find: () =>
            row.querySelector(
              'input[data-automation-id="currentlyWorkHere"],input[name="currentlyWorkHere"]',
            ),
          checked: entry.currentlyWorkHere || undefined,
        },
        replace(
          recordFields.description(
            find(
              'textarea[data-automation-id="description"],div[data-automation-id="formField-roleDescription"] textarea',
            ),
          ),
        ),
      ];
    },
  });
}
async function workdayFillEducationHistory(entries, canProceed = () => true) {
  const lower = jobsLowercaseXPath("@aria-labelledby");
  const path = `//div[starts-with(@data-automation-id,'education-') or (contains(${lower},'education') and contains(@aria-labelledby,'-panel'))]`;
  const add = `//button[contains(@aria-label,'Add') and contains(@aria-label,'Education') and not(@disabled)] | //div[contains(${lower},'education') and contains(@aria-labelledby,'section')]//button[@data-automation-id='add-button']`;
  const rows = () => {
    const candidates = jobsFindAllXPath(path);
    return candidates.filter(
      (row) =>
        !candidates.some((other) => other !== row && row.contains(other)),
    );
  };
  if (!rows().length && !jobsFindXPath(add)) return;
  return fillBoundHistoryRows({
    entries,
    rows,
    canProceed,
    add: () => JobsPageActions.click(jobsFindXPath(add)),
    bindings: (entry, index, row) => {
      const recordFields = historyFields(entry);
      const find = (path) => () => jobsFindXPath("." + path, row);
      return [
        recordFields.schoolOption(
          () =>
            find(
              "//input[@data-automation-id='school' or @name='schoolName']",
            )() ||
            find(
              "//div[@data-automation-id='formField-schoolItem' or @data-automation-id='formField-school']//input[@data-uxi-widget-type='selectinput']",
            )(),
          { name: "education-" + index + "-school" },
        ),
        recordFields.degreeOption(
          () =>
            JobsWorkdayControls.listbox(
              find(
                "//button[(@data-automation-id='degree' or @name='degree') and not(@disabled)]",
              )(),
            ),
          { name: "education-" + index + "-degree", replace: true },
        ),
        {
          name: "education-" + index + "-major",
          find: find(
            "//div[@data-automation-id='formField-field-of-study' or @data-automation-id='formField-fieldOfStudy']//input[@data-uxi-widget-type='selectinput']",
          ),
          answer: JobsProfileAnswers.knownSpec(
            "Field of study",
            entry.fieldOfStudy,
          ),
        },
        {
          name: "education-" + index + "-start",
          find: find(
            '//div[@data-automation-id="formField-startDate" or @data-automation-id="formField-firstYearAttended"]//input',
          ),
          answer: entry.startDate?.split("-")[0],
          replace: true,
        },
        {
          name: "education-" + index + "-end",
          find: () =>
            find('//input[@data-automation-id="formField-endDate"]')() ||
            find(
              '//div[@data-automation-id="formField-lastYearAttended"]//input',
            )(),
          answer: entry.endDate?.split("-")[0],
          replace: true,
        },
        recordFields.gpa(
          () =>
            find('//input[@data-automation-id="gpa"]')() ||
            find(
              '//div[@data-automation-id="formField-gradeAverage"]//input',
            )(),
          { name: "education-" + index + "-gpa", replace: true },
        ),
      ];
    },
  });
}
async function workdayFillSkills(skills) {
  const results = await JobsFormPipeline.bind([
    {
      name: "skills",
      find: () =>
        document.querySelector(
          ':is(div[data-automation-id="formField-skillsPrompt"],div[data-automation-id="formField-skills"]) input[data-uxi-widget-type="selectinput"]',
        ),
      answers: skills.map((skill) => JobsProfileAnswers.skillSpec(skill)),
    },
  ]);
  return results[0] || null;
}
async function workdayFillLanguages(languages) {
  if (
    !jobsFindXPath(
      `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and contains(@aria-label, 'Language')] | //div[@aria-labelledby='Languages-section']`,
    )
  )
    return;
  for (const [index, entry] of languages.entries()) {
    const recordFields = historyFields(entry);
    if (!entry.language?.trim()) continue;
    const number = index + 1;
    const section = `//div[@aria-labelledby='Language-${number}-panel' or @aria-labelledby='Languages-${number}-panel' or @data-automation-id='language-${number}']`;
    if (!jobsFindXPath(section))
      await workdayAddRepeatedSection(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and contains(@aria-label, 'Language') and not(@disabled)] | //div[@aria-labelledby='Languages-section']//button[@data-automation-id='add-button']`,
        section,
      );
    const language = () =>
      jobsFindXPath(
        `${section}//button[@data-automation-id='language' or @name='language']`,
      );
    await JobsFormPipeline.bind([
      recordFields.language(() => JobsWorkdayControls.listbox(language()), {
        name: `language-${index}`,
      }),
    ]);
    // An existing row can hold a different language than the Profile row.
    const selected = language();
    if (
      !selected ||
      String(JobsWorkdayControls.value(selected)).toLowerCase() !==
        entry.language.trim().toLowerCase()
    )
      continue;
    await JobsFormPipeline.bind([
      {
        name: `language-${index}-native`,
        find: `${section}//input[@data-automation-id="nativeLanguage" or @name="native"]`,
        checked: entry.fluent ? true : undefined,
      },
    ]);
    if (!entry.proficiency && entry.fluent !== true) continue;
    // One list per skill, in row order. Workday may use opaque skill IDs.
    const level = (skill) =>
      `(${section}//button[not(@name='language' or @data-automation-id='language') and (starts-with(@data-automation-id,'languageProficiency-') or starts-with(@id,'language-'))])[${skill + 1}]`;
    for (let skill = 0; jobsFindXPath(level(skill)); skill++)
      await JobsFormPipeline.bind([
        recordFields.languageLevel(
          () => JobsWorkdayControls.listbox(jobsFindXPath(level(skill))),
          { name: `language-${index}-level-${skill}` },
        ),
      ]);
  }
}
async function workdayFillWebsites(websites) {
  const person = profileFields({ websiteData: websites });
  await JobsFormPipeline.bind([
    person.linkedin(
      `input[data-automation-id='linkedinQuestion'], input[name='linkedInAccount']`,
      { replace: true },
    ),
    person.github(
      `input[data-automation-id='githubQuestion'], input[name='githubAccount']`,
      { replace: true },
    ),
    person.website(
      `input[data-automation-id='personalWebsiteQuestion'], input[name='personalWebsite']`,
      { name: "personal-website", replace: true },
    ),
    person.twitter(
      `input[data-automation-id='twitterQuestion'], input[name='twitterAccount']`,
      { replace: true },
    ),
  ]);
  if (
    !jobsFindXPath(
      `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Website') or contains(@aria-label, 'Portfolio'))] | //div[@aria-labelledby='Websites-section']`,
    )
  )
    return;
  // A resumed draft can restore URLs in a different order. Reuse their values;
  // swapping filled rows by Profile position can trigger duplicate validation.
  const panels = `//div[starts-with(@data-automation-id, 'websitePanelSet-') or (starts-with(@aria-labelledby, 'Websites-') and contains(@aria-labelledby, '-panel'))]`,
    inputs = `${panels}//input[@data-automation-id='website' or @name='url']`,
    links = [
      ...new Set(
        jobsProfileWebsiteEntries(websites).map((entry) => entry.url.trim()),
      ),
    ];
  for (const [index, url] of links.slice(0, 6).entries()) {
    const fields = jobsFindAllXPath(inputs);
    if (fields.some((node) => node.value.trim() === url)) continue;
    const empty = fields.findIndex((node) => !node.value.trim());
    let target;
    if (empty >= 0) target = `(${inputs})[${empty + 1}]`;
    else {
      const section = `(${panels})[${jobsFindAllXPath(panels).length + 1}]`;
      await workdayAddRepeatedSection(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Website') or contains(@aria-label, 'Portfolio')) and not(@disabled)] | //div[@aria-labelledby='Websites-section']//button[@data-automation-id='add-button']`,
        section,
      );
      target = `${section}//input[@data-automation-id='website' or @name='url']`;
    }
    await JobsFormPipeline.bind([
      {
        name: `website-${index}`,
        find: target,
        answer: url,
      },
    ]);
  }
}
async function workdayFillInformationPage(profile, canProceed = () => true) {
  return JobsFormPipeline.sections(
    {
      source: () => workdayFillPriorEmploymentAndSource(profile),
      country: () => workdaySelectCountryAndWait(profile.addressData.country),
      name: () => workdayFillName(profile.nameData),
      address: () => workdayFillAddress(profile.addressData),
      contact: () => workdayFillContact(profile.contactData),
    },
    canProceed,
  );
}
async function workdayFillPriorEmploymentAndSource(profile) {
  const person = profileFields(profile);
  const results = await JobsFormPipeline.bind([
    person.source(
      () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="sourceDropdown"]:not([disabled]),button[id="source--source"]:not([disabled])',
          ),
        ) || document.querySelector(workdaySourcePrompt),
      { revealsFields: true },
    ),
  ]);
  return results[0] || null;
}
async function workdaySelectCountryAndWait(country) {
  const results = await JobsFormPipeline.bind([
    addressFields({ country }).country(
      () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="countryDropdown"]:not([disabled]),button[id="country--country"]:not([disabled])',
          ),
        ),
      {
        after: (node, canProceed) =>
          JobsFormPipeline.settled(
            node.closest(
              '[data-automation-id="applyFlowMyInfoPage"],[data-automation-id="contactInformationPage"]',
            ) || document.body,
            { canProceed },
          ),
      },
    ),
  ]);
  return results[0] || null;
}
async function workdayFillName(name) {
  const person = profileFields({ nameData: name });
  const find = (selector) => () => document.querySelector(selector);
  const results = await JobsFormPipeline.bind([
    person.firstName(
      find(
        'input[data-automation-id="legalNameSection_firstName"],#name--legalName--firstName',
      ),
      { replace: true },
    ),
    person.lastName(
      find(
        'input[data-automation-id="legalNameSection_lastName"],#name--legalName--lastName',
      ),
      { replace: true },
    ),
    ...(name.preferredName
      ? [
          {
            name: "preferred-name-enabled",
            find: find(
              'input[data-automation-id="preferredNameCheckbox"],#name--preferredCheck',
            ),
            checked: true,
            after: (_node, canProceed) =>
              JobsDOMWait.until(
                () =>
                  !canProceed()
                    ? { cancelled: true }
                    : document.querySelector(
                        '[data-automation-id="preferredNameSection"],#Preferred-Name-section',
                      ),
                { timeout: 5000 },
              ),
          },
          {
            name: "preferred-first-name",
            find: find(
              'input[data-automation-id="preferredNameSection_firstName"],#name--preferredName--firstName',
            ),
            answer: name.preferredFirstName || name.firstName,
            replace: true,
          },
          {
            name: "preferred-last-name",
            find: find(
              'input[data-automation-id="preferredNameSection_lastName"],#name--preferredName--lastName',
            ),
            answer: name.preferredLastName || name.lastName,
            replace: true,
          },
        ]
      : []),
  ]);
  return results[0] || null;
}
async function workdayFillAddress(address) {
  const geo = addressFields(address);
  const input = (id) => () =>
    document.querySelector(
      'input[data-automation-id="addressSection_' + id + '"],#address--' + id,
    );
  const results = await JobsFormPipeline.bind([
    geo.address1(input("addressLine1"), {
      name: "address-line1",
      replace: true,
    }),
    geo.address2(input("addressLine2"), {
      name: "address-line2",
      replace: true,
    }),
    geo.city(input("city"), { name: "address-city", replace: true }),
    geo.postalCode(input("postalCode"), {
      name: "address-postalCode",
      replace: true,
    }),
    geo.state(() =>
      JobsWorkdayControls.listbox(
        document.querySelector(
          'button[data-automation-id="addressSection_countryRegion"]:not([disabled]),#address--countryRegion',
        ),
      ),
    ),
  ]);
  return results[0] || null;
}
async function workdayFillContact(contact) {
  const person = profileFields({ contactData: contact });
  const results = await JobsFormPipeline.bind([
    person.email(
      () =>
        document.querySelector(
          'input[data-automation-id="email"],input[name="emailAddress"]',
        ),
      { replace: true },
    ),
    person.phoneType(() =>
      JobsWorkdayControls.listbox(
        document.querySelector(
          'button[data-automation-id="phone-device-type"]:not([disabled]),button[id="phoneNumber--phoneType"]:not([disabled])',
        ),
      ),
    ),
    person.phone(
      () =>
        document.querySelector(
          'input[data-automation-id="phone-number"],#phoneNumber--phoneNumber',
        ),
      { replace: true },
    ),
  ]);
  return results[0] || null;
}
async function workdayFillQuestionnaire(pageXPath, context) {
  const scope = jobsFindXPath(pageXPath);
  if (!scope) return;
  await jobsMountManualAnswerControls(context, [
    ["//textarea", "ancestor::fieldset[1]//legend"],
  ]);
}
async function workdayHandleReviewPage(
  settings,
  jobsProfile,
  setMessage,
  review = undefined,
) {
  JobsDiagnostics?.note(
    "review_submit_policy",
    null,
    navigationAction(settings, "submit") === "submit"
      ? "auto_submit_enabled"
      : "auto_submit_disabled",
  );
  await JobsAutomatic.advance({
    root:
      review ||
      document.querySelector(JobsPlatformConfig.structure.workday.reviewRoot),
    profile: jobsProfile,
    review: true,
    action: navigationAction(settings, "submit"),
    stopBefore: "submit",
    selector: JobsPlatformConfig.structure.workday.next,
    setMessage,
  });
}
function workdayTrackReviewSubmitClick(record = true, signal = undefined) {
  const heading = () =>
    document.querySelector(`h3, [data-automation-id='jobTitleHeading']`)
      ?.textContent || ``;
  const companyLink = () =>
    /** @type {HTMLAnchorElement} */ (
      document.querySelector(`a[data-automation-id='logoLink']`)
    )?.href ||
    location.href.match(/(https?:\/\/[^/]+\/(?:en-US\/)?[^/]+)/)?.[1] ||
    ``;
  void jobsReportJobTitle(heading(), location.href);
  if (!record) return;
  const { nextEnabled, reviewRoot } = JobsPlatformConfig.structure.workday;
  jobsTrackSubmitAttempt(
    nextEnabled,
    (button) => {
      const { visible } = JobsControlFields.create(document);
      if (
        !visible(button) ||
        ![...document.querySelectorAll(reviewRoot)].some(visible)
      )
        return;
      const href = location.href,
        cut = href.indexOf("/apply");
      return {
        jobTitle: heading(),
        jobLink: cut < 0 ? href : href.slice(0, cut),
        companyLink: companyLink(),
      };
    },
    signal,
  );
}
async function workdayFillSelfIdentification(profile) {
  const disclose = disclosureFields(profile.employmentData);
  const results = await JobsFormPipeline.bind([
    {
      name: "language",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector('[data-automation-id="language"]'),
        ),
      answer: JobsProfileAnswers.disclosureLanguage(profile),
    },
    signatureField(
      "signature-name",
      () => document.querySelector('[data-automation-id="name"],[name="name"]'),
      profile.nameData,
      { replace: true },
    ),
    {
      name: "signature-date",
      find: () =>
        document.querySelector('[data-automation-id="dateInputWrapper"]'),
      answer: () => JobsProfileAnswers.today(),
      replace: true,
    },
    disclose("disability", () =>
      document.querySelector(
        '[data-automation-id="disability"],[data-automation-id="disabilityStatus-CheckboxGroup"]',
      ),
    ),
  ]);
  return results[0] || null;
}
async function workdayRunApplication({
  setMessage,
  onMailOpened,
  pageSession,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  // Every step is one pipeline run started here; status reports never start another.
  // Observe a person's final click even while a Profile/step read is pending.
  workdayTrackReviewSubmitClick(
    Boolean(autofillSettings.saveApplications),
    context?.signal,
  );
  const next = JobsPlatformConfig.structure.workday.next;
  const loaded = (xpath) =>
    jobsWaitForXPathNodes(
      `${xpath}[not(contains(${jobsLowercaseXPath(`.`)}, 'loading')) or contains(${jobsLowercaseXPath(`.`)}, 'uploading')]`,
    );
  // Status belongs to the step's run and, after it, to the status watcher
  // (field errors are declared in platform-config). This adapter reports
  // only facts no run knows: a step that could not start, a review policy.
  async function runStep(fill, stepXPath) {
    try {
      await loaded(stepXPath);
      const root = jobsFindXPath(stepXPath);
      const url = location.href;
      const current = () =>
        !context?.isInvalid && root?.isConnected && location.href === url;
      if (!current()) return;
      await JobsFormPipeline.settled(root, { canProceed: current });
      if (!current() || jobsFindXPath(stepXPath) !== root) return;
      const profile = await getProfile();
      if (!current() || jobsFindXPath(stepXPath) !== root) return;
      JobsDiagnostics?.note("auto_adapter_preparing", null, stepXPath);
      await JobsAutomatic.advance({
        root,
        canProceed: current,
        profile,
        setMessage,
        ...navigationStep(autofillSettings, "next"),
        selector: next,
        fill: (current) => fill(profile, current),
      });
    } catch (error) {
      JobsDiagnostics?.note(
        "auto_adapter_failed",
        null,
        error.message || String(error),
      );
      reportFailure(setMessage, error);
    }
  }
  workdayWatchAccountSteps(
    accountSettings,
    autofillSettings,
    setMessage,
    context,
    onMailOpened,
    pageSession,
  );
  const structure = JobsPlatformConfig.structure.workday;
  const steps = [
    [
      structure.resumeRootXPath,
      (profile, canProceed) =>
        JobsFormPipeline.section(
          `resume`,
          () =>
            profile.resumeData?.resumeBase64 &&
            workdayUploadResume(profile.resumeData, canProceed),
          { canProceed },
        ),
    ],
    [
      structure.infoRootXPath,
      (profile, canProceed) => workdayFillInformationPage(profile, canProceed),
    ],
    [
      structure.experienceRootXPath,
      (profile, canProceed) => workdayFillExperiencePage(profile, canProceed),
    ],
    // These waits resolve once, so each questionnaire page needs its own wait.
    ...structure.questionnaireRootXPaths.map((stepXPath) => [
      stepXPath,
      () => workdayFillQuestionnaire(stepXPath, context),
    ]),
    [
      structure.disclosuresRootXPath,
      (profile, canProceed) =>
        JobsFormPipeline.section(
          `disclosures`,
          () => workdayFillVoluntaryDisclosures(profile),
          { canProceed },
        ),
    ],
    [
      structure.identityRootXPath,
      (profile, canProceed) =>
        JobsFormPipeline.section(
          `self-identification`,
          () => workdayFillSelfIdentification(profile),
          { canProceed },
        ),
    ],
  ];
  for (const [stepXPath, fill] of steps)
    jobsWaitForXPathNodes(stepXPath).then(() => runStep(fill, stepXPath));
  jobsWaitForXPathNodes(structure.reviewRootXPath).then(async () => {
    try {
      const reader = JobsControlFields.create(document);
      const review = await JobsDOMWait.until(
        () =>
          [...document.querySelectorAll(structure.reviewRoot)].find(
            reader.visible,
          ),
        { signal: context?.signal },
      );
      if (!review || context?.isInvalid) return;
      const profile = await getProfile();
      if (context?.isInvalid || !review.isConnected || !reader.visible(review))
        return;
      await workdayHandleReviewPage(
        autofillSettings,
        profile,
        setMessage,
        review,
      );
    } catch (error) {
      JobsDiagnostics?.note(
        "auto_blocked",
        null,
        error.message || String(error),
      );
      reportFailure(setMessage, error);
    }
  });
}

export {
  workdayAccountStep,
  workdayFillAccount,
  workdayAddRepeatedSection,
  workdayUploadResume,
  workdayFillVoluntaryDisclosures,
  workdayFillExperiencePage,
  workdayFillEmploymentHistory,
  workdayFillEducationHistory,
  workdayFillSkills,
  workdayFillLanguages,
  workdayFillWebsites,
  workdayFillInformationPage,
  workdayFillPriorEmploymentAndSource,
  workdaySelectCountryAndWait,
  workdayFillName,
  workdayFillAddress,
  workdayFillContact,
  workdayFillQuestionnaire,
  workdayHandleReviewPage,
  workdayTrackReviewSubmitClick,
  workdayFillSelfIdentification,
  workdayRunApplication,
};
