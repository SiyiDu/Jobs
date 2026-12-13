import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsWorkdayControls } from "../../../src/custom/workday-controls.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFillAccount,
  jobsFindAllXPath,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWaitForXPathNodes,
  jobsWaitForXPathRemoval,
} from "../shared/dom-controls.js";
import {
  jobsFormatFullName,
  jobsProfileWebsiteEntries,
} from "../shared/profile-format.js";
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
        find: `input[data-automation-id='createAccountCheckbox']`,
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
) {
  return jobsAccountStep({
    notice,
    email: account?.accountEmail,
    password: account?.accountPassword,
    version: account?.accountVersion || 0,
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
function workdayWatchAccountSteps(account, settings, report, context) {
  const config = JobsPlatformConfig.structure.workday;
  const reader = JobsControlFields.create(document);
  const steps = [
    { kind: "choose-sign-in", selector: config.signInChoices },
    { kind: "sign-in", selector: config.signInControl },
    { kind: "create-account", selector: config.createAccountControl },
    { kind: "reset", selector: '[data-automation-id="resetPasswordButton"]' },
  ];
  let current = null,
    currentNotice = "",
    controller = null,
    stopped = false;
  const stop = () => {
    stopped = true;
    controller?.abort();
    observer.disconnect();
    window.removeEventListener("pagehide", stop);
  };
  const read = () =>
    steps
      .map((step) => ({
        ...step,
        node: [...document.querySelectorAll(step.selector)].find((node) =>
          reader.visible(node),
        ),
      }))
      .find((step) => step.node);
  // Workday can keep the same submit button and put the response outside
  // its form. A resend link or "may need verification" alone is only help.
  const notice = (step) => {
    const body = document.body;
    if (
      !body ||
      !/verify\s+your|verification\s+email|wrong\s+email|account\s+(?:might\s+be|is)\s+locked/i.test(
        body.textContent,
      )
    )
      return "";
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let text; (text = walker.nextNode());) {
      const message = text.nodeValue.trim().replace(/\s+/g, " ");
      const node = text.parentElement;
      const verify =
        /^(?:please )?verify your (?:account|email(?: address)?)(?:[.!]?$| before | to continue)|\bverification email (?:has been|was) sent\b|\blink in (?:the |your )?email to verify your account\b/i.test(
          message,
        );
      const denied =
        step?.kind === "sign-in" &&
        /\b(?:wrong email(?: address)? or password|account (?:might be|is) locked)\b/i.test(
          message,
        );
      if (
        (!verify && !denied) ||
        node.closest(
          'script,style,textarea,button,[role="button"],[data-jobs-ui],[data-jobs-owner],[data-automation-id="jobPostingDescription"]',
        ) ||
        !reader.visible(node)
      )
        continue;
      return verify ? "account-verification" : "sign-in-denied";
    }
    return "";
  };
  const inspect = () => {
    if (stopped || context?.isInvalid) return;
    const next = read();
    const response = notice(next);
    if (
      next?.node === current?.node &&
      next?.kind === current?.kind &&
      response === currentNotice
    )
      return;
    controller?.abort();
    const clearStatus = current?.kind === "choose-sign-in" || currentNotice;
    current = next;
    currentNotice = response;
    if (!next) {
      if (response) report(response);
      else if (clearStatus) report("idle");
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
      (phase, meta) => !stepContext.isInvalid && report(phase, meta),
      stepContext,
      () => read()?.node === next.node,
      response,
    ).catch((error) => {
      if (!stepContext.isInvalid) report(workdayFailurePhase(error));
    });
  };
  const observer = new MutationObserver(inspect);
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
  // Never remove unrelated attachments or re-upload an already pending file.
  if (!scope.querySelector('[data-automation-id="file-upload-item"]')) {
    const input = await JobsDOMWait.until(
      () =>
        !JobsPageActions.live(canProceed)
          ? { cancelled: true }
          : scope.querySelector('input[type="file"]'),
      { root: scope, timeout: 3000 },
    );
    if (input?.cancelled) return null;
    if (!input) return { hold: "resume_upload_unconfirmed" };
    jobsUploadResume(resume, 'input[type="file"]', false, scope);
  }
  const accepted = await JobsDOMWait.until(
    () =>
      !JobsPageActions.live(canProceed)
        ? { cancelled: true }
        : scope.isConnected && completed(),
    { root: document, timeout: 30000 },
  );
  if (accepted?.cancelled) return null;
  if (!accepted) return { hold: "resume_upload_unconfirmed" };
  await JobsFormPipeline.settled(document, { canProceed });
  if (!JobsPageActions.live(canProceed)) return null;
  return completed() ? null : { hold: "resume_upload_unconfirmed" };
}
async function workdayFillVoluntaryDisclosures(profile) {
  const employment = profile.employmentData,
    eeo = JobsProfileAnswers.eeoSpec;
  const results = await JobsFormPipeline.bind([
    {
      name: "race",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            '[data-automation-id="ethnicityDropdown"],[name="ethnicity"],[data-automation-id="ethnicityPrompt"],[data-automation-id="ethnicityMulti-CheckboxGroup"]',
          ),
        ),
      answer: eeo("race", employment),
    },
    {
      name: "gender",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            '[data-automation-id="gender"],[name="gender"]',
          ),
        ),
      answer: eeo("gender", employment),
    },
    {
      name: "hispanic",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            '[data-automation-id="hispanicOrLatino"],[name="hispanicOrLatino"]',
          ),
        ),
      answer: eeo("hispanic", employment),
    },
    ...["agreementCheckbox", "acceptTermsAndAgreements"].map((id) => ({
      name: id,
      find: () =>
        document.querySelector(
          '[data-automation-id="' + id + '"],[name="' + id + '"]',
        ),
      topic: "consent",
    })),
  ]);
  return results[0] || null;
}
async function workdayFillExperiencePage(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const employment = await section(`employment`, () =>
    workdayFillEmploymentHistory(profile.jobData, canProceed),
  );
  await section(`education`, () =>
    workdayFillEducationHistory(profile.educationData),
  );
  const upload = await section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      workdayUploadResume(profile.resumeData, canProceed),
  );
  if (upload?.hold) return upload;
  await section(`languages`, () => workdayFillLanguages(profile.languageData));
  await section(
    `skills`,
    () =>
      profile.skillsData?.length > 0 && workdayFillSkills(profile.skillsData),
  );
  await section(`websites`, () => workdayFillWebsites(profile.websiteData));
  return employment;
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
      const index = entries.indexOf(entry);
      const field = (name, selector, answer) => ({
        name: `employment-${index}-${name}`,
        find: () => row.querySelector(selector),
        answer,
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
        field("title", title, entry.jobTitle),
        field("company", company, entry.company),
        field(
          "location",
          'input[data-automation-id="location"],input[name="location"]',
          entry.location,
        ),
        {
          name: `employment-${index}-start`,
          find: () => month("start"),
          answer: entry.startDate,
          replace: true,
        },
        {
          name: `employment-${index}-end`,
          find: () => month("end"),
          answer: entry.endDate,
          replace: true,
        },
        {
          name: `employment-${index}-current`,
          find: () =>
            row.querySelector(
              'input[data-automation-id="currentlyWorkHere"],input[name="currentlyWorkHere"]',
            ),
          checked: entry.currentlyWorkHere || undefined,
        },
        field(
          "description",
          'textarea[data-automation-id="description"],div[data-automation-id="formField-roleDescription"] textarea',
          entry.description,
        ),
      ];
    },
  });
}
async function workdayFillEducationHistory(educationEntries) {
  if (
    !jobsFindXPath(
      "//button[contains(@aria-label,'Education')] | //div[contains(@aria-labelledby,'Education') or contains(@aria-labelledby,'education')]",
    )
  )
    return;
  for (const [index, entry] of educationEntries.entries()) {
    const scope =
      "//div[@data-automation-id='education-" +
      (index + 1) +
      "' or (contains(" +
      jobsLowercaseXPath("@aria-labelledby") +
      ",'education') and contains(@aria-labelledby,'" +
      (index + 1) +
      "-panel'))]";
    if (!jobsFindXPath(scope))
      await workdayAddRepeatedSection(
        "//button[contains(@aria-label,'Add') and contains(@aria-label,'Education') and not(@disabled)] | //div[contains(" +
          jobsLowercaseXPath("@aria-labelledby") +
          ",'education') and contains(@aria-labelledby,'section')]//button[@data-automation-id='add-button']",
        scope,
      );
    const find = (path) => () => jobsFindXPath(scope + path);
    await JobsFormPipeline.bind([
      {
        name: "education-" + index + "-school",
        find: () =>
          find(
            "//input[@data-automation-id='school' or @name='schoolName']",
          )() ||
          find(
            "//div[@data-automation-id='formField-schoolItem' or @data-automation-id='formField-school']//input[@data-uxi-widget-type='selectinput']",
          )(),
        answer: JobsProfileAnswers.schoolSpec(entry.school),
      },
      {
        name: "education-" + index + "-degree",
        find: () =>
          JobsWorkdayControls.listbox(
            find(
              "//button[(@data-automation-id='degree' or @name='degree') and not(@disabled)]",
            )(),
          ),
        answer: JobsProfileAnswers.degreeSpec(entry),
        replace: true,
      },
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
      {
        name: "education-" + index + "-gpa",
        find: () =>
          find('//input[@data-automation-id="gpa"]')() ||
          find('//div[@data-automation-id="formField-gradeAverage"]//input')(),
        answer: entry.gpa,
        replace: true,
      },
    ]);
  }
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
      {
        name: `language-${index}`,
        find: () => JobsWorkdayControls.listbox(language()),
        answer: JobsProfileAnswers.literalSpec("known-answer", entry.language),
      },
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
        {
          name: `language-${index}-level-${skill}`,
          find: () =>
            JobsWorkdayControls.listbox(jobsFindXPath(level(skill)), {
              language: true,
            }),
          answer: JobsProfileAnswers.languageSpec(entry.proficiency, entry),
        },
      ]);
  }
}
async function workdayFillWebsites(websites) {
  await JobsFormPipeline.bind([
    {
      name: "linkedin",
      find: `input[data-automation-id='linkedinQuestion'], input[name='linkedInAccount']`,
      answer: websites.linkedin,
      replace: true,
    },
    {
      name: "github",
      find: `input[data-automation-id='githubQuestion'], input[name='githubAccount']`,
      answer: websites.github,
      replace: true,
    },
    {
      name: "personal-website",
      find: `input[data-automation-id='personalWebsiteQuestion'], input[name='personalWebsite']`,
      answer: websites.personal,
      replace: true,
    },
    {
      name: "twitter",
      find: `input[data-automation-id='twitterQuestion'], input[name='twitterAccount']`,
      answer: websites.twitter,
      replace: true,
    },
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
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section(`source`, () => workdayFillPriorEmploymentAndSource(profile));
  await section(`country`, () =>
    workdaySelectCountryAndWait(profile.addressData.country),
  );
  await section(`name`, () => workdayFillName(profile.nameData));
  await section(`address`, () => workdayFillAddress(profile.addressData));
  await section(`contact`, () => workdayFillContact(profile.contactData));
}
async function workdayFillPriorEmploymentAndSource(profile) {
  const results = await JobsFormPipeline.bind([
    {
      name: "source",
      revealsFields: true,
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="sourceDropdown"]:not([disabled]),button[id="source--source"]:not([disabled])',
          ),
        ) ||
        document.querySelector(
          ':is(div[data-automation-id="formField-sourcePrompt"],div[data-automation-id="formField-source"]) input[data-uxi-widget-type="selectinput"]',
        ),
      answer: JobsProfileAnswers.recruitingSourceSpec(profile),
    },
  ]);
  return results[0] || null;
}
async function workdaySelectCountryAndWait(country) {
  const results = await JobsFormPipeline.bind([
    {
      name: "country",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="countryDropdown"]:not([disabled]),button[id="country--country"]:not([disabled])',
          ),
        ),
      answer: JobsProfileAnswers.countrySpec(country),
      after: (node, canProceed) =>
        JobsFormPipeline.settled(
          node.closest(
            '[data-automation-id="applyFlowMyInfoPage"],[data-automation-id="contactInformationPage"]',
          ) || document.body,
          { canProceed },
        ),
    },
  ]);
  return results[0] || null;
}
async function workdayFillName(name) {
  const find = (selector) => () => document.querySelector(selector);
  const results = await JobsFormPipeline.bind([
    {
      name: "first-name",
      find: find(
        'input[data-automation-id="legalNameSection_firstName"],#name--legalName--firstName',
      ),
      answer: name.firstName,
      replace: true,
    },
    {
      name: "last-name",
      find: find(
        'input[data-automation-id="legalNameSection_lastName"],#name--legalName--lastName',
      ),
      answer: name.lastName,
      replace: true,
    },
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
  const results = await JobsFormPipeline.bind([
    ...[
      ["line1", "addressLine1"],
      ["line2", "addressLine2"],
      ["city", "city"],
      ["postalCode", "postalCode"],
    ].map(([key, id]) => ({
      name: "address-" + key,
      find: () =>
        document.querySelector(
          'input[data-automation-id="addressSection_' +
            id +
            '"],#address--' +
            id,
        ),
      answer: address[key],
      replace: true,
    })),
    {
      name: "state",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="addressSection_countryRegion"]:not([disabled]),#address--countryRegion',
          ),
        ),
      answer: JobsProfileAnswers.regionSpec(address.state, address.country),
    },
  ]);
  return results[0] || null;
}
async function workdayFillContact(contact) {
  const results = await JobsFormPipeline.bind([
    {
      name: "email",
      find: () =>
        document.querySelector(
          'input[data-automation-id="email"],input[name="emailAddress"]',
        ),
      answer: contact.email,
      replace: true,
    },
    {
      name: "phone-type",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector(
            'button[data-automation-id="phone-device-type"]:not([disabled]),button[id="phoneNumber--phoneType"]:not([disabled])',
          ),
        ),
      answer: JobsProfileAnswers.phoneTypeSpec(contact.phoneDeviceType),
    },
    {
      name: "phone",
      find: () =>
        document.querySelector(
          'input[data-automation-id="phone-number"],#phoneNumber--phoneNumber',
        ),
      answer: contact.phoneNumber,
      replace: true,
    },
  ]);
  return results[0] || null;
}
async function workdayFillQuestionnaire(
  profile,
  pageXPath,
  saveResponses,
  context,
  canProceed = () => true,
) {
  const scope = jobsFindXPath(pageXPath);
  if (!scope) return;
  await jobsMountManualAnswerControls(context, [
    ["//textarea", "ancestor::fieldset[1]//legend"],
  ]);
}
async function workdayReadUnresolvedResponses(pageXPath, answered) {
  return JobsFormPipeline.unresolved(jobsFindXPath(pageXPath), answered);
}
// A failed step names its cause: the site, the Profile, or the plugin itself.
function workdayFailurePhase(error) {
  if (JobsControlFields.create(document).pageFailure()) return "site-error";
  return /Profile/.test(error?.message || "")
    ? "profile-unavailable"
    : "plugin-error";
}
async function workdayHandleReviewPage(settings, jobsProfile, setMessage) {
  JobsDiagnostics?.note(
    "review_submit_policy",
    null,
    settings.autoSubmit ? "auto_submit_enabled" : "auto_submit_disabled",
  );
  (await workdayTrackReviewSubmitClick(Boolean(settings.saveApplications)),
    await JobsAutomatic.advance({
      root: document.querySelector(
        JobsPlatformConfig.structure.workday.reviewRoot,
      ),
      profile: jobsProfile,
      review: true,
      action: settings.autoSubmit ? "submit" : "fill",
      stopBefore: "submit",
      selector: JobsPlatformConfig.structure.workday.next,
      setMessage,
    }));
}
async function workdayTrackReviewSubmitClick(record = true) {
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
  // One delegated listener per document: Workday re-renders its footer, which
  // dropped a listener bound to the first Submit button. A click counts only
  // on the Review step's own Submit; the posting is read at click time.
  const installed = Symbol.for(`jobs.workdayReviewSubmit`);
  if (document[installed]) return;
  document[installed] = true;
  document.addEventListener(
    `click`,
    (event) => {
      const { nextEnabled, reviewRoot } = JobsPlatformConfig.structure.workday;
      const button = event
        .composedPath()
        .find((node) => node instanceof Element && node.matches(nextEnabled));
      const reader = JobsControlFields.create(document);
      if (
        !button ||
        !reader.visible(button) ||
        ![...document.querySelectorAll(reviewRoot)].some(reader.visible)
      )
        return;
      const href = location.href,
        cut = href.indexOf(`/apply`);
      void jobsSaveApplicationRecord({
        jobsSyncProof: "submit_attempt",
        jobTitle: heading(),
        jobLink: cut < 0 ? href : href.slice(0, cut),
        companyLink: companyLink(),
      });
    },
    true,
  );
}
async function workdayFillSelfIdentification(profile) {
  const results = await JobsFormPipeline.bind([
    {
      name: "language",
      find: () =>
        JobsWorkdayControls.listbox(
          document.querySelector('[data-automation-id="language"]'),
        ),
      answer: JobsProfileAnswers.disclosureLanguage(profile),
    },
    {
      name: "signature-name",
      find: () =>
        document.querySelector('[data-automation-id="name"],[name="name"]'),
      answer: jobsFormatFullName(profile.nameData),
      replace: true,
    },
    {
      name: "signature-date",
      find: () =>
        document.querySelector('[data-automation-id="dateInputWrapper"]'),
      answer: () => JobsProfileAnswers.today(),
      replace: true,
    },
    {
      name: "disability",
      find: () =>
        document.querySelector(
          '[data-automation-id="disability"],[data-automation-id="disabilityStatus-CheckboxGroup"]',
        ),
      answer: JobsProfileAnswers.eeoSpec("disability", profile.employmentData),
    },
  ]);
  return results[0] || null;
}
async function workdayRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  ctx: context,
}) {
  // Every step is one pipeline run started here; status reports never start another.
  // Observe a person's final click even while a Profile/step read is pending.
  await workdayTrackReviewSubmitClick(
    Boolean(autofillSettings.saveApplications),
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
      await JobsFormPipeline.settled(jobsFindXPath(stepXPath));
      // The step may already be gone (Apply Manually, a quick continue); a
      // missing step is not a manual-completion status for the next one.
      if (!jobsFindXPath(stepXPath)) return;
      const profile = await getProfile();
      JobsDiagnostics?.note("auto_adapter_preparing", null, stepXPath);
      await JobsAutomatic.advance({
        root: jobsFindXPath(stepXPath),
        profile,
        setMessage: setMessage,
        action:
          autofillSettings && autofillSettings.autoClickNextPage
            ? "next"
            : "fill",
        stopBefore: "next",
        selector: next,
        fill: (current) => fill(profile, current),
      });
    } catch (error) {
      JobsDiagnostics?.note(
        "auto_adapter_failed",
        null,
        error.message || String(error),
      );
      setMessage(workdayFailurePhase(error));
    }
  }
  workdayWatchAccountSteps(
    accountSettings,
    autofillSettings,
    setMessage,
    context,
  );
  const structure = JobsPlatformConfig.structure.workday;
  const questionnaire = (stepXPath) => (profile, canProceed) =>
    workdayFillQuestionnaire(
      profile,
      stepXPath,
      autofillSettings.saveResponses,
      context,
      canProceed,
    );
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
    [
      structure.firstQuestionsRootXPath,
      questionnaire(structure.firstQuestionsRootXPath),
    ],
    [
      structure.secondQuestionsRootXPath,
      questionnaire(structure.secondQuestionsRootXPath),
    ],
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
      await workdayHandleReviewPage(
        autofillSettings,
        await getProfile(),
        setMessage,
      );
    } catch (error) {
      JobsDiagnostics?.note(
        "auto_blocked",
        null,
        error.message || String(error),
      );
      setMessage(workdayFailurePhase(error));
    }
  });
}

export {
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
  workdayReadUnresolvedResponses,
  workdayHandleReviewPage,
  workdayTrackReviewSubmitClick,
  workdayFillSelfIdentification,
  workdayRunApplication,
};
