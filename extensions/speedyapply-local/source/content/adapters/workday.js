import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsWorkdayControls } from "../../../src/custom/workday-controls.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import {
  bindDirect,
  fillRecordBlock,
} from "../../../src/custom/record-blocks.js";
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
) {
  return jobsAccountStep({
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
  const inspect = () => {
    if (stopped || context?.isInvalid) return;
    const next = read();
    if (next?.node === current?.node && next?.kind === current?.kind) return;
    controller?.abort();
    const wasChoice = current?.kind === "choose-sign-in";
    current = next;
    if (!next) {
      if (wasChoice) report("idle");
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
    ).catch((error) => {
      if (!stepContext.isInvalid) report(workdayFailurePhase(error));
    });
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document.documentElement, {
    childList: true,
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
  await section(`employment`, () =>
    workdayFillEmploymentHistory(profile.jobData),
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
}
// A Workday Start/End month: the section's date wrapper (month and year).
function workdayMonthField(section, edge) {
  return () => {
    const field = jobsFindXPath(
      `${section}//div[@data-automation-id='formField-${edge}Date']`,
    );
    return (
      /** @type {Element} */ (field)?.querySelector(
        '[data-automation-id="dateInputWrapper"]',
      ) || field
    );
  };
}
async function workdayFillEmploymentHistory(employmentEntries) {
  const lower = jobsLowercaseXPath(`@aria-labelledby`),
    workSection = `(contains(${lower}, 'work') or contains(${lower}, 'experience'))`;
  if (
    !jobsFindXPath(
      `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Work') or contains(@aria-label, 'Experience') or contains(@aria-label, 'Professional'))] | //div[${workSection} and contains(@aria-labelledby, 'section') and not(contains(${lower}, 'network'))]`,
    )
  )
    return;
  for (const [index, entry] of employmentEntries.entries()) {
    const section = `//div[@data-automation-id='workExperience-${index + 1}' or (${workSection} and contains(@aria-labelledby,'${index + 1}-panel'))]`;
    if (!jobsFindXPath(section))
      await workdayAddRepeatedSection(
        `//button[contains(@aria-label, 'Add') and (contains(@aria-label, 'Work') or contains(@aria-label, 'Experience') or contains(@aria-label, 'Professional')) and not(@disabled)] | //div[${workSection} and contains(@aria-labelledby, 'section')]//button[@data-automation-id='add-button']`,
        section,
      );
    await JobsFormPipeline.bind([
      {
        name: `employment-${index}-title`,
        find: `${section}//input[@data-automation-id='jobTitle' or @name='jobTitle']`,
        answer: entry.jobTitle,
        replace: true,
      },
      {
        name: `employment-${index}-company`,
        find: `${section}//input[@data-automation-id='company' or @name='companyName']`,
        answer: entry.company,
        replace: true,
      },
      {
        name: `employment-${index}-location`,
        find: `${section}//input[@data-automation-id='location' or @name='location']`,
        answer: entry.location,
        replace: true,
      },
      {
        name: `employment-${index}-start`,
        find: workdayMonthField(section, `start`),
        answer: entry.startDate,
        replace: true,
      },
      {
        name: `employment-${index}-end`,
        find: workdayMonthField(section, `end`),
        answer: entry.endDate,
        replace: true,
      },
      {
        name: `employment-${index}-current`,
        find: `${section}//input[@data-automation-id='currentlyWorkHere' or @name='currentlyWorkHere']`,
        checked: entry.currentlyWorkHere ? true : undefined,
      },
      {
        name: `employment-${index}-description`,
        find: `${section}//textarea[@data-automation-id='description'] | ${section}//div[@data-automation-id='formField-roleDescription']//textarea`,
        answer: entry.description,
        replace: true,
      },
    ]);
  }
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
    const section = `//div[@data-automation-id='language-${index + 1}' or @aria-labelledby='Languages-${index + 1}-panel']`;
    if (!jobsFindXPath(section))
      await workdayAddRepeatedSection(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and contains(@aria-label, 'Language') and not(@disabled)] | //div[@aria-labelledby='Languages-section']//button[@data-automation-id='add-button']`,
        section,
      );
    await JobsFormPipeline.bind([
      {
        name: `language-${index}`,
        find: () =>
          JobsWorkdayControls.listbox(
            jobsFindXPath(
              `${section}//button[@data-automation-id='language' or @name='language']`,
            ),
          ),
        answer: JobsProfileAnswers.literalSpec("known-answer", entry.language),
      },
      {
        name: `language-${index}-native`,
        find: `${section}//input[@data-automation-id="nativeLanguage" or @name="native"]`,
        checked: entry.fluent ? true : undefined,
      },
    ]);
    if (!entry.proficiency && entry.fluent !== true) continue;
    // One proficiency list per skill (reading, speaking, writing...).
    const level = (skill) =>
      `${section}//button[@data-automation-id="languageProficiency-${skill}"] | (${section}//button[contains(@id,'language') and not(@name='language')])[${skill + 1}]`;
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
// ---------------------------------------------------------------------------
// The direct answer path (answerFlow "direct"). The same pages, controls and
// order as above; what differs is who decides. A bound field is written when
// the Profile's value, or another spelling of it, is one of its options;
// every other choice is the answer service's, told what the field holds. A
// value the page already has is kept, and the rows of a repeated section are
// matched to the Profile's records before any of them is filled.
// ---------------------------------------------------------------------------
// The value and its other spellings, matched by equality only.
function workdayEqualSpec(spec, { first = false } = {}) {
  if (!spec) return null;
  const tiers = (first ? spec.tiers.slice(0, 1) : spec.tiers)
    .map((tier) => tier.filter((alias) => !alias.startsWith("phone-type:")))
    .filter((tier) => tier.length);
  if (!tiers.length) return null;
  return {
    topic: spec.topic,
    tiers,
    answer: spec.answer ?? tiers[0][0],
    ...(spec.query !== undefined ? { query: spec.query } : {}),
    ...(spec.queries ? { queries: spec.queries } : {}),
    ...(spec.preferenceOnly ? { preferenceOnly: true } : {}),
    ...(spec.append ? { append: true } : {}),
    ...(spec.replaceDefault ? { replaceDefault: spec.replaceDefault } : {}),
  };
}
// Adds one row of a repeated section and says why it could not.
async function workdayAddRow(addButtonXPath, rowXPath) {
  const reader = JobsControlFields.create(document),
    url = location.href;
  let scope;
  const failed = () =>
    location.href !== url ||
    reader.pageFailure() ||
    (scope && !reader.visible(scope));
  const existing = jobsFindXPath(rowXPath);
  if (existing) return { scope: existing };
  const button = await JobsDOMWait.until(
    () => (failed() ? { cancelled: true } : jobsFindXPath(addButtonXPath)),
    { timeout: 5000 },
  );
  if (!button || button.cancelled || failed())
    return { reason: "readiness_timeout" };
  scope =
    button.closest(
      '[data-automation-id="myExperiencePage"],[data-automation-id="applyFlowMyExpPage"]',
    ) || button.closest("main,form");
  JobsDiagnostics?.note("auto_repeat_section_add", null, rowXPath);
  jobsClick(addButtonXPath, true);
  const result = await JobsDOMWait.until(
    () => (failed() ? { cancelled: true } : jobsFindXPath(rowXPath)),
    { timeout: 5000 },
  );
  if (!result || result.cancelled || failed()) {
    const site = !!reader.pageFailure();
    JobsDiagnostics?.note(
      "auto_repeat_section_failed",
      null,
      site ? "site_error" : "section_not_available",
    );
    return { reason: site ? "page_unconfirmed" : "control_failure" };
  }
  return { scope: result };
}
function workdayEmploymentBlock() {
  const lower = jobsLowercaseXPath(`@aria-labelledby`),
    workSection = `(contains(${lower}, 'work') or contains(${lower}, 'experience'))`;
  const rowPath = (number) =>
    `//div[@data-automation-id='workExperience-${number}' or (${workSection} and contains(@aria-labelledby,'${number}-panel'))]`;
  return {
    name: "employment",
    list: "jobData",
    present: () =>
      !!jobsFindXPath(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Work') or contains(@aria-label, 'Experience') or contains(@aria-label, 'Professional'))] | //div[${workSection} and contains(@aria-labelledby, 'section') and not(contains(${lower}, 'network'))]`,
      ),
    row: (number) => jobsFindXPath(rowPath(number)),
    add: (number) =>
      workdayAddRow(
        `//button[contains(@aria-label, 'Add') and (contains(@aria-label, 'Work') or contains(@aria-label, 'Experience') or contains(@aria-label, 'Professional')) and not(@disabled)] | //div[${workSection} and contains(@aria-labelledby, 'section')]//button[@data-automation-id='add-button']`,
        rowPath(number),
      ),
    label: (entry) =>
      [entry?.jobTitle, entry?.company].filter(Boolean).join("，"),
    fields(number, entry) {
      const section = rowPath(number),
        name = (part) => `employment-${number - 1}-${part}`,
        current = entry.currentlyWorkHere;
      return [
        {
          key: "jobTitle",
          name: name("title"),
          find: `${section}//input[@data-automation-id='jobTitle' or @name='jobTitle']`,
          answer: entry.jobTitle,
        },
        {
          key: "company",
          name: name("company"),
          find: `${section}//input[@data-automation-id='company' or @name='companyName']`,
          answer: entry.company,
        },
        {
          key: "location",
          name: name("location"),
          find: `${section}//input[@data-automation-id='location' or @name='location']`,
          answer: entry.location,
        },
        {
          key: "startDate",
          name: name("start"),
          find: workdayMonthField(section, `start`),
          answer: entry.startDate,
        },
        // A job the Profile records as current has no end date.
        {
          key: "endDate",
          name: name("end"),
          find: workdayMonthField(section, `end`),
          answer: current === true ? undefined : entry.endDate,
        },
        // Only a recorded yes or no moves this box.
        {
          name: name("current"),
          find: `${section}//input[@data-automation-id='currentlyWorkHere' or @name='currentlyWorkHere']`,
          checked: typeof current === "boolean" ? current : undefined,
        },
        {
          key: "description",
          name: name("description"),
          find: `${section}//textarea[@data-automation-id='description'] | ${section}//div[@data-automation-id='formField-roleDescription']//textarea`,
          answer: entry.description,
        },
      ];
    },
  };
}
function workdayEducationBlock() {
  const lower = jobsLowercaseXPath("@aria-labelledby");
  const rowPath = (number) =>
    "//div[@data-automation-id='education-" +
    number +
    "' or (contains(" +
    lower +
    ",'education') and contains(@aria-labelledby,'" +
    number +
    "-panel'))]";
  return {
    name: "education",
    list: "educationData",
    present: () =>
      !!jobsFindXPath(
        "//button[contains(@aria-label,'Education')] | //div[contains(@aria-labelledby,'Education') or contains(@aria-labelledby,'education')]",
      ),
    row: (number) => jobsFindXPath(rowPath(number)),
    add: (number) =>
      workdayAddRow(
        "//button[contains(@aria-label,'Add') and contains(@aria-label,'Education') and not(@disabled)] | //div[contains(" +
          lower +
          ",'education') and contains(@aria-labelledby,'section')]//button[@data-automation-id='add-button']",
        rowPath(number),
      ),
    label: (entry) => [entry?.degree, entry?.school].filter(Boolean).join("，"),
    fields(number, entry, index) {
      const scope = rowPath(number),
        find = (path) => () => jobsFindXPath(scope + path),
        name = (part) => "education-" + (number - 1) + "-" + part,
        fact = (key) =>
          index === null ? undefined : `educationData.${index}.${key}`;
      return [
        {
          key: "school",
          name: name("school"),
          find: () =>
            find(
              "//input[@data-automation-id='school' or @name='schoolName']",
            )() ||
            find(
              "//div[@data-automation-id='formField-schoolItem' or @data-automation-id='formField-school']//input[@data-uxi-widget-type='selectinput']",
            )(),
          fact: fact("school"),
          answer: workdayEqualSpec(JobsProfileAnswers.schoolSpec(entry.school)),
        },
        {
          key: "degree",
          name: name("degree"),
          find: () =>
            JobsWorkdayControls.listbox(
              find(
                "//button[(@data-automation-id='degree' or @name='degree') and not(@disabled)]",
              )(),
            ),
          fact: fact("degree"),
          answer: entry.degree
            ? workdayEqualSpec(JobsProfileAnswers.degreeSpec(entry))
            : undefined,
        },
        {
          key: "fieldOfStudy",
          name: name("major"),
          find: find(
            "//div[@data-automation-id='formField-field-of-study' or @data-automation-id='formField-fieldOfStudy']//input[@data-uxi-widget-type='selectinput']",
          ),
          fact: fact("fieldOfStudy"),
          answer: JobsProfileAnswers.literalSpec(
            "education_fieldOfStudy",
            entry.fieldOfStudy,
          ),
        },
        // These controls take a year.
        {
          key: "startDate",
          name: name("start"),
          find: find(
            '//div[@data-automation-id="formField-startDate" or @data-automation-id="formField-firstYearAttended"]//input',
          ),
          answer: entry.startDate?.split("-")[0],
        },
        {
          key: "endDate",
          name: name("end"),
          find: () =>
            find('//input[@data-automation-id="formField-endDate"]')() ||
            find(
              '//div[@data-automation-id="formField-lastYearAttended"]//input',
            )(),
          answer: entry.endDate?.split("-")[0],
        },
        // A number box takes the GPA's number. What a text box wants (the
        // number, or the number with its scale) is read from its question.
        {
          key: "gpa",
          name: name("gpa"),
          find: () =>
            find('//input[@data-automation-id="gpa"]')() ||
            find(
              '//div[@data-automation-id="formField-gradeAverage"]//input',
            )(),
          fact: fact("gpa"),
          answer: (node) =>
            JobsFormPipeline.existing(node).row?.public.type === "number"
              ? String(entry.gpa ?? "").match(/^\s*(\d+(?:\.\d+)?)/)?.[1]
              : undefined,
        },
      ];
    },
  };
}
function workdayLanguageBlock() {
  const rowPath = (number) =>
    `//div[@data-automation-id='language-${number}' or @aria-labelledby='Languages-${number}-panel']`;
  return {
    name: "languages",
    list: "languageData",
    present: () =>
      !!jobsFindXPath(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and contains(@aria-label, 'Language')] | //div[@aria-labelledby='Languages-section']`,
      ),
    row: (number) => jobsFindXPath(rowPath(number)),
    add: (number) =>
      workdayAddRow(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and contains(@aria-label, 'Language') and not(@disabled)] | //div[@aria-labelledby='Languages-section']//button[@data-automation-id='add-button']`,
        rowPath(number),
      ),
    label: (entry) => entry?.language || "",
    fields(number, entry, index) {
      const section = rowPath(number),
        name = (part) => `language-${number - 1}${part}`;
      // One proficiency list per skill (reading, speaking, writing...).
      const level = (skill) =>
        `${section}//button[@data-automation-id="languageProficiency-${skill}"] | (${section}//button[contains(@id,'language') and not(@name='language')])[${skill + 1}]`;
      /** @type {Array<any>} */
      const fields = [
        {
          key: "language",
          name: name(""),
          find: () =>
            JobsWorkdayControls.listbox(
              jobsFindXPath(
                `${section}//button[@data-automation-id='language' or @name='language']`,
              ),
            ),
          fact: index === null ? undefined : `languageData.${index}.language`,
          answer: JobsProfileAnswers.literalSpec(
            "known-answer",
            entry.language,
          ),
        },
        // Fluency says nothing about a native language: only a recorded yes
        // or no moves this box.
        {
          name: name("-native"),
          find: `${section}//input[@data-automation-id="nativeLanguage" or @name="native"]`,
          checked: typeof entry.native === "boolean" ? entry.native : undefined,
        },
      ];
      // Each skill is its own question. The recorded level is written where a
      // list names it; otherwise the list is answered with this row's record.
      for (let skill = 0; jobsFindXPath(level(skill)); skill++)
        fields.push({
          name: name(`-level-${skill}`),
          find: () =>
            JobsWorkdayControls.listbox(jobsFindXPath(level(skill)), {
              language: true,
            }),
          answer: entry.proficiency
            ? workdayEqualSpec(
                JobsProfileAnswers.languageSpec(entry.proficiency, entry),
                { first: true },
              )
            : undefined,
        });
      return fields;
    },
  };
}
async function workdayFillWebsitesDirect(websites, canProceed = () => true) {
  const dedicated = [
    ["linkedin", "linkedinQuestion", "linkedInAccount", websites.linkedin],
    ["github", "githubQuestion", "githubAccount", websites.github],
    [
      "personal-website",
      "personalWebsiteQuestion",
      "personalWebsite",
      websites.personal,
    ],
    ["twitter", "twitterQuestion", "twitterAccount", websites.twitter],
  ];
  const outcomes = await bindDirect(
    dedicated.map(([name, id, field, url]) => ({
      name,
      find: `input[data-automation-id='${id}'], input[name='${field}']`,
      answer: url,
    })),
    { canProceed },
  );
  if (
    !jobsFindXPath(
      `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Website') or contains(@aria-label, 'Portfolio'))] | //div[@aria-labelledby='Websites-section']`,
    )
  )
    return;
  // A link its own field holds is not repeated in the list. A resumed draft
  // can restore URLs in a different order: a row that already has a link
  // keeps it.
  const held = new Set(
    dedicated
      .filter(([name]) => ["written", "kept"].includes(outcomes[name]))
      .map(([, , , url]) => String(url || "").trim()),
  );
  const panels = `//div[starts-with(@data-automation-id, 'websitePanelSet-') or (starts-with(@aria-labelledby, 'Websites-') and contains(@aria-labelledby, '-panel'))]`,
    inputs = `${panels}//input[@data-automation-id='website' or @name='url']`,
    links = [
      ...new Set(
        jobsProfileWebsiteEntries(websites).map((entry) => entry.url.trim()),
      ),
    ].filter((url) => !held.has(url));
  for (const [index, url] of links.entries()) {
    const fields = jobsFindAllXPath(inputs);
    if (fields.some((node) => node.value.trim() === url)) continue;
    const empty = fields.findIndex((node) => !node.value.trim());
    let target;
    if (empty >= 0) target = `(${inputs})[${empty + 1}]`;
    else {
      const section = `(${panels})[${jobsFindAllXPath(panels).length + 1}]`;
      // The page's own Add button decides how many rows there can be.
      const added = await workdayAddRow(
        `//button[(contains(@aria-label, 'Add') or contains(@aria-label, 'Add Another')) and (contains(@aria-label, 'Website') or contains(@aria-label, 'Portfolio')) and not(@disabled)] | //div[@aria-labelledby='Websites-section']//button[@data-automation-id='add-button']`,
        section,
      );
      if (!added.scope) {
        JobsDiagnostics?.note(
          "auto_block_entry",
          null,
          JSON.stringify({
            block: "websites",
            record: index,
            row: null,
            outcome: added.reason,
          }),
        );
        break;
      }
      target = `${section}//input[@data-automation-id='website' or @name='url']`;
    }
    await JobsFormPipeline.bind(
      [{ name: `website-${index}`, find: target, answer: url }],
      { canProceed },
    );
  }
}
async function workdayFillExperiencePageDirect(
  profile,
  canProceed = () => true,
) {
  const section = (name, run) =>
      JobsFormPipeline.section(name, run, { canProceed }),
    options = { profile, canProceed };
  const blocks = [];
  blocks.push(
    await section(`employment`, () =>
      fillRecordBlock(workdayEmploymentBlock(), profile.jobData, options),
    ),
    await section(`education`, () =>
      fillRecordBlock(workdayEducationBlock(), profile.educationData, options),
    ),
  );
  const upload = await section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      workdayUploadResume(profile.resumeData, canProceed),
  );
  // An upload the site has not confirmed holds navigation, as before. The
  // sections below do not depend on it: they are filled once the page has
  // stopped changing, and wait as usual while it is still loading or
  // rebuilding.
  if (
    upload?.hold &&
    !(await JobsFormPipeline.settled(
      jobsFindXPath(JobsPlatformConfig.structure.workday.experienceRootXPath) ||
        document.body,
      { canProceed },
    ))
  )
    return upload;
  blocks.push(
    await section(`languages`, () =>
      fillRecordBlock(workdayLanguageBlock(), profile.languageData, options),
    ),
  );
  await section(
    `skills`,
    () =>
      profile.skillsData?.length > 0 && workdayFillSkills(profile.skillsData),
  );
  await section(`websites`, () =>
    workdayFillWebsitesDirect(profile.websiteData, canProceed),
  );
  if (upload?.hold) return upload;
  // A record of the Profile that got no row is missing from the page: the
  // step is not complete and does not move on by itself.
  const unplaced = blocks.find((block) => block?.hold);
  if (unplaced) return { hold: unplaced.hold };
}
async function workdayFillInformationPageDirect(
  profile,
  canProceed = () => true,
) {
  const section = (name, run) =>
      JobsFormPipeline.section(name, run, { canProceed }),
    bind = (bindings) => bindDirect(bindings, { canProceed }),
    find = (selector) => () => document.querySelector(selector),
    name = profile.nameData,
    address = profile.addressData,
    contact = profile.contactData,
    digits = (value) => String(value ?? "").replace(/\D/g, "");
  await section(`source`, () =>
    bind([
      {
        name: "source",
        find: () =>
          JobsWorkdayControls.listbox(
            document.querySelector(
              'button[data-automation-id="sourceDropdown"]:not([disabled]),button[id="source--source"]:not([disabled])',
            ),
          ) ||
          document.querySelector(
            ':is(div[data-automation-id="formField-sourcePrompt"],div[data-automation-id="formField-source"]) input[data-uxi-widget-type="selectinput"]',
          ),
        fact: "preference.recruitingSource",
        // The recorded source, then the shared order. Notes about sources
        // are read by the answer service, not parsed here.
        answer: workdayEqualSpec(
          JobsProfileAnswers.recruitingSourceSpec({
            applicationData: {
              defaultSource: profile.applicationData?.defaultSource,
            },
          }),
        ),
      },
    ]),
  );
  await section(`country`, () =>
    bind([
      {
        name: "country",
        find: () =>
          JobsWorkdayControls.listbox(
            document.querySelector(
              'button[data-automation-id="countryDropdown"]:not([disabled]),button[id="country--country"]:not([disabled])',
            ),
          ),
        fact: "addressData.country",
        answer: workdayEqualSpec(
          JobsProfileAnswers.countrySpec(address.country),
        ),
        after: (node, canProceed) =>
          JobsFormPipeline.settled(
            node.closest(
              '[data-automation-id="applyFlowMyInfoPage"],[data-automation-id="contactInformationPage"]',
            ) || document.body,
            { canProceed },
          ),
      },
    ]),
  );
  await section(`name`, () =>
    bind([
      {
        name: "first-name",
        find: find(
          'input[data-automation-id="legalNameSection_firstName"],#name--legalName--firstName',
        ),
        answer: name.firstName,
      },
      {
        name: "last-name",
        find: find(
          'input[data-automation-id="legalNameSection_lastName"],#name--legalName--lastName',
        ),
        answer: name.lastName,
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
            },
            {
              name: "preferred-last-name",
              find: find(
                'input[data-automation-id="preferredNameSection_lastName"],#name--preferredName--lastName',
              ),
              answer: name.preferredLastName || name.lastName,
            },
          ]
        : []),
    ]),
  );
  await section(`address`, () =>
    bind([
      ...[
        ["line1", "addressLine1"],
        ["line2", "addressLine2"],
        ["city", "city"],
        ["postalCode", "postalCode"],
      ].map(([key, id]) => ({
        name: "address-" + key,
        find: find(
          'input[data-automation-id="addressSection_' +
            id +
            '"],#address--' +
            id,
        ),
        answer: address[key],
      })),
      {
        name: "state",
        find: () =>
          JobsWorkdayControls.listbox(
            document.querySelector(
              'button[data-automation-id="addressSection_countryRegion"]:not([disabled]),#address--countryRegion',
            ),
          ),
        fact: "addressData.state",
        answer: workdayEqualSpec(
          JobsProfileAnswers.regionSpec(address.state, address.country),
        ),
      },
    ]),
  );
  await section(`contact`, () =>
    bind([
      {
        name: "email",
        find: find(
          'input[data-automation-id="email"],input[name="emailAddress"]',
        ),
        answer: contact.email,
      },
      {
        name: "phone-type",
        find: () =>
          JobsWorkdayControls.listbox(
            document.querySelector(
              'button[data-automation-id="phone-device-type"]:not([disabled]),button[id="phoneNumber--phoneType"]:not([disabled])',
            ),
          ),
        fact: "contactData.phoneDeviceType",
        answer: workdayEqualSpec(
          JobsProfileAnswers.phoneTypeSpec(contact.phoneDeviceType),
        ),
      },
      {
        name: "phone",
        find: find(
          'input[data-automation-id="phone-number"],#phoneNumber--phoneNumber',
        ),
        answer: contact.phoneNumber,
        // The same number however the page punctuates it.
        same: (value) =>
          !!digits(contact.phoneNumber) &&
          (digits(value).endsWith(digits(contact.phoneNumber)) ||
            digits(contact.phoneNumber).endsWith(digits(value))),
      },
    ]),
  );
}
async function workdayFillVoluntaryDisclosuresDirect(
  profile,
  canProceed = () => true,
) {
  const employment = profile.employmentData,
    eeo = JobsProfileAnswers.eeoSpec,
    listbox = (selector) => () =>
      JobsWorkdayControls.listbox(document.querySelector(selector));
  await bindDirect(
    [
      {
        name: "race",
        find: listbox(
          '[data-automation-id="ethnicityDropdown"],[name="ethnicity"],[data-automation-id="ethnicityPrompt"],[data-automation-id="ethnicityMulti-CheckboxGroup"]',
        ),
        fact: "employmentData.ethnicity",
        // With a recorded Hispanic or Latino identity the list is read with
        // both facts; code does not rank one over the other.
        answer:
          employment?.hispanicOrLatino === true
            ? undefined
            : workdayEqualSpec(eeo("race", employment)),
      },
      {
        name: "gender",
        find: listbox('[data-automation-id="gender"],[name="gender"]'),
        fact: "employmentData.gender",
        answer: workdayEqualSpec(eeo("gender", employment), { first: true }),
      },
      {
        name: "hispanic",
        find: listbox(
          '[data-automation-id="hispanicOrLatino"],[name="hispanicOrLatino"]',
        ),
        bound: true,
      },
      ...["agreementCheckbox", "acceptTermsAndAgreements"].map((id) => ({
        name: id,
        find: () =>
          document.querySelector(
            '[data-automation-id="' + id + '"],[name="' + id + '"]',
          ),
        topic: "consent",
      })),
    ],
    { canProceed },
  );
}
async function workdayFillSelfIdentificationDirect(
  profile,
  canProceed = () => true,
) {
  const name = profile.nameData,
    today = JobsProfileAnswers.today();
  await bindDirect(
    [
      // The language this form is shown in, apart from the languages the
      // applicant speaks.
      {
        name: "language",
        find: () =>
          JobsWorkdayControls.listbox(
            document.querySelector('[data-automation-id="language"]'),
          ),
        answer: JobsProfileAnswers.literalSpec("known-answer", "English"),
      },
      {
        name: "signature-name",
        find: () =>
          document.querySelector('[data-automation-id="name"],[name="name"]'),
        answer: [name.firstName, name.middleName, name.lastName]
          .filter(Boolean)
          .join(" "),
      },
      {
        name: "signature-date",
        find: () =>
          document.querySelector('[data-automation-id="dateInputWrapper"]'),
        answer: today,
        same: (value) => JobsControlFields.calendarDate(value)?.iso === today,
      },
      // The statements are read in full, with the recorded facts.
      {
        name: "disability",
        find: () =>
          document.querySelector(
            '[data-automation-id="disability"],[data-automation-id="disabilityStatus-CheckboxGroup"]',
          ),
        bound: true,
      },
    ],
    { canProceed },
  );
}
async function workdayRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  answerFlow: answerFlow,
  ctx: context,
}) {
  // One application answers one way from its first step to its last: the
  // document is told before any step runs.
  const direct = answerFlow === "direct";
  JobsControlFields.setAnswerFlow(document, direct ? "direct" : "rules");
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
      (profile, canProceed) =>
        (direct
          ? workdayFillInformationPageDirect
          : workdayFillInformationPage)(profile, canProceed),
    ],
    [
      structure.experienceRootXPath,
      (profile, canProceed) =>
        (direct ? workdayFillExperiencePageDirect : workdayFillExperiencePage)(
          profile,
          canProceed,
        ),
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
          () =>
            direct
              ? workdayFillVoluntaryDisclosuresDirect(profile, canProceed)
              : workdayFillVoluntaryDisclosures(profile),
          { canProceed },
        ),
    ],
    [
      structure.identityRootXPath,
      (profile, canProceed) =>
        JobsFormPipeline.section(
          `self-identification`,
          () =>
            direct
              ? workdayFillSelfIdentificationDirect(profile, canProceed)
              : workdayFillSelfIdentification(profile),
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
  workdayMonthField,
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
  workdayEqualSpec,
  workdayAddRow,
  workdayEmploymentBlock,
  workdayEducationBlock,
  workdayLanguageBlock,
  workdayFillWebsitesDirect,
  workdayFillExperiencePageDirect,
  workdayFillInformationPageDirect,
  workdayFillVoluntaryDisclosuresDirect,
  workdayFillSelfIdentificationDirect,
};
