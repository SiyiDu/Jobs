import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
import {
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import {
  jobsFormatFullName,
  jobsProfileWebsiteEntries,
} from "../shared/profile-format.js";
// The TikTok resume form runs as one page pipeline: declared Profile facts,
// history, languages and websites, then the rules (work authorization,
// sponsorship and the other questions), AI for remaining required answers,
// review and navigation. Sign-in and sign-up take the saved account.
async function tiktokRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  accountSettings: accountSettings,
  ctx: context,
}) {
  if (accountSettings.accountEmail || accountSettings.accountPassword)
    jobsWatchCssPresence(
      "form:has(input#email):has(input#password)",
      () =>
        jobsAccountStep({
          email: accountSettings.accountEmail,
          password: accountSettings.accountPassword,
          credentialFields: "input#email,input#password",
          version: accountSettings.accountVersion || 0,
          kind: /\/create-?account/i.test(location.pathname)
            ? "create-account"
            : /\/reset-?password/i.test(location.pathname)
              ? "reset"
              : "sign-in",
          button: 'button[data-test="signInBtn"]',
          fill: (canProceed, onFields, writeOptions) =>
            tiktokFillAccount(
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
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.tiktok.rootXPath).then(
    async ([form]) => {
      const profile = await getProfile();
      tiktokTrackApplication(
        { ctx: context, setMessage: setMessage },
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        action: navigationAction(autofillSettings, "submit"),
        stopBefore: `submit`,
        selector: JobsPlatformConfig.structure.tiktok.submit,
        fill: (current) => tiktokFillApplication(profile, current, form),
      });
    },
  );
}
async function tiktokFillAccount(
  accountSettings,
  canProceed = () => true,
  onFields = undefined,
  writeOptions = {},
) {
  return jobsFillAccount(
    [
      { find: `input#email`, value: accountSettings.accountEmail },
      { find: `input#password`, value: accountSettings.accountPassword },
      { find: `input.atsx-checkbox-input`, topic: "consent" },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function tiktokFillApplication(profile, canProceed, form) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const uploaded = () =>
    form.querySelector('p[class*="loadedFilename"]')?.textContent.trim();
  const input = form.querySelector("[data-test='uploadResume'] input");
  let parsedRows;
  if (profile.resumeData?.resumeBase64 && input && !uploaded()) {
    const pristine = !form.querySelector(
      ".formOperate-remove,div[class*='resumeEditForm-item']",
    );
    const acknowledged = await section(`resume`, async () => {
      if (!JobsPageActions.live(canProceed)) return false;
      if (!(await jobsUploadResume(profile.resumeData, () => input)))
        return false;
      return JobsDOMWait.until(
        () => !JobsPageActions.live(canProceed) || uploaded(),
        { root: form, timeout: 30000 },
      );
    });
    if (!acknowledged || !JobsPageActions.live(canProceed))
      return { hold: "resume_upload_unconfirmed" };
    // Only this upload into an empty draft can own rows for replacement.
    if (pristine)
      parsedRows = new Set(form.querySelectorAll(".resumeEditForm-item"));
  }
  let entryHold;
  const add = async (title, entries, bindings) => {
    const result = await tiktokAddEntries(
      title,
      entries,
      bindings,
      canProceed,
      form,
      parsedRows,
    );
    if (result?.hold) entryHold = result;
  };
  await section(`contact`, () =>
    JobsFormPipeline.bind([
      {
        name: "name",
        find: `#name`,
        answer: jobsFormatFullName(profile.nameData),
      },
      {
        name: "phone",
        find: `//input[contains(@class, 'phone-input')]`,
        answer: profile.contactData.phoneNumber,
      },
      { name: "email", find: `#email`, answer: profile.contactData.email },
    ]),
  );
  const month = (item, index) =>
    `${item}//div[contains(@class, 'atsx-date-picker')]//div[contains(@class,'atsx-date-picker-period-month-label')][${index}]`;
  const answers = JobsProfileAnswers;
  await section(`employment`, () =>
    add(`Work Experience`, profile.jobData, (entry, item) => [
      {
        name: "company",
        identity: true,
        find: `${item}//input[contains(@id, 'company')]`,
        answer: entry.company,
      },
      {
        name: "title",
        identity: true,
        find: `${item}//input[contains(@id, 'title')]`,
        answer: entry.jobTitle,
      },
      { name: "start", find: month(item, 1), answer: entry.startDate },
      { name: "end", find: month(item, 2), answer: entry.endDate },
      {
        name: "description",
        find: `${item}//textarea[contains(@id, 'desc')]`,
        answer: entry.description,
      },
    ]),
  );
  await section(`education`, () =>
    add(`Education`, profile.educationData, (entry, item) => [
      {
        name: "school",
        identity: true,
        find: `${item}//input[contains(@id, 'school')]`,
        answer: entry.school,
      },
      {
        name: "degree",
        find: `${item}//div[contains(@id, 'degree')]`,
        answer: answers.degreeSpec(entry),
      },
      {
        name: "field-of-study",
        identity: true,
        find: `${item}//input[contains(@id, 'fieldOfStudy')]`,
        answer: entry.fieldOfStudy,
      },
      {
        name: "start",
        find: month(item, 1),
        answer: entry.startDate,
      },
      { name: "end", find: month(item, 2), answer: entry.endDate },
    ]),
  );
  await section(`languages`, () =>
    add(`Language`, profile.languageData, (entry, item) => [
      {
        name: "language",
        find: `${item}//div[contains(@id, 'language')]`,
        answer: answers.literalSpec("known-answer", entry.language),
      },
      {
        name: "proficiency",
        find: `${item}//div[contains(@id, 'proficiency')]`,
        answer: answers.languageSpec(entry.proficiency, entry),
      },
    ]),
  );
  const websites = profile.websiteData,
    links = jobsProfileWebsiteEntries(websites).map((entry) => entry.url);
  const kind = (url) =>
    websites.linkedin && url === websites.linkedin
      ? `LinkedIn`
      : websites.github && url === websites.github
        ? `GitHub`
        : websites.twitter && url === websites.twitter
          ? `Twitter`
          : `Personal website`;
  await section(`websites`, () =>
    add(`SNS`, links, (url, item) => [
      {
        name: "type",
        find: `${item}//div[contains(@id, 'snsType')]`,
        answer: answers.literalSpec("known-answer", kind(url)),
      },
      {
        name: "link",
        identity: true,
        find: `${item}//input[contains(@id, 'link')]`,
        answer: url,
      },
    ]),
  );
  await section(`disclosures`, () => tiktokFillDisclosures(profile));
  await JobsFormPipeline.bind([
    {
      name: "privacy",
      find: `//label[contains(@class, 'resumeEdit-privacyArea')]//input`,
      topic: "consent",
    },
  ]);
  return entryHold;
}
// Structure: one item per Profile entry in a titled section, added with its plus button.
async function tiktokAddEntries(
  title,
  entries,
  bindings,
  canProceed,
  form,
  parsedRows,
) {
  if (!entries?.length) return;
  const section = `//p[contains(@class, 'createFormSection-text') and contains(text(), '${title}')]/../../following-sibling::div[1]`;
  const group = jobsFindXPath("." + section, form);
  if (!(group instanceof Element)) return;
  const add = () => group.querySelector('i[class*="addMore-plus"]');
  const items = `(.${section}//div[contains(@class, 'resumeEditForm-item')])`;
  const used = new Set();
  let replacementsReady = true;
  for (const entry of entries) {
    if (!JobsPageActions.live(canProceed)) return;
    const rows = Array.from(
      group.querySelectorAll("div[class*='resumeEditForm-item']"),
    );
    const identity = bindings(entry, ".").filter(
      (field) =>
        field.identity &&
        typeof field.answer === "string" &&
        field.answer.trim(),
    );
    let best = -1,
      bestScore = -1;
    for (const [index, row] of rows.entries()) {
      if (used.has(index)) continue;
      let score = 0;
      for (const field of identity) {
        const control = jobsFindXPath(field.find, row);
        const existing =
          control instanceof HTMLInputElement ? control.value.trim() : "";
        if (!existing) continue;
        const expected = field.answer.trim();
        if (
          field.name === "link"
            ? existing !== expected
            : existing.toLowerCase() !== expected.toLowerCase()
        ) {
          score = -1;
          break;
        }
        score++;
      }
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    }
    const target = best < 0 ? rows.length : best,
      item = `${items}[${target + 1}]`;
    if (best < 0) {
      const hold = {
        hold: title + " entry could not be added",
        manualReview: true,
      };
      if (!JobsPageActions.click(add())) return hold;
      if (
        !(await JobsDOMWait.until(() => jobsFindXPath(item, form), {
          root: group,
          timeout: 5000,
        }))
      )
        return hold;
    }
    used.add(target);
    const fields = bindings(entry, item);
    const results = await JobsFormPipeline.bind(
      parsedRows?.has(rows[target])
        ? fields.map((field) => ({ ...field, replace: true }))
        : fields,
    );
    if (!fields.some((field, index) => field.identity && results[index]))
      replacementsReady = false;
  }
  // Leave the original rows intact if a replacement could not be opened.
  if (parsedRows?.size && replacementsReady) {
    const rows = group.querySelectorAll("div[class*='resumeEditForm-item']");
    for (const [index, row] of Array.from(rows).entries()) {
      if (!parsedRows.has(row) || used.has(index)) continue;
      const remove = row.querySelector(".formOperate-remove");
      if (
        remove &&
        (!JobsPageActions.live(canProceed) || !JobsPageActions.click(remove))
      )
        return;
    }
  }
}
// One EEO rule for every ATS; this form's own options decide the wording.
async function tiktokFillDisclosures(profile) {
  const select = (field) =>
    `//div[contains(@data-form-field-i18n-name, '${field}')]//div[contains(@class, 'ud__select__selector')]`;
  const eeo = JobsProfileAnswers.eeoSpec,
    employment = profile.employmentData;
  await JobsFormPipeline.bind([
    {
      name: "gender",
      find: select(`gender`),
      answer: eeo(`gender`, employment),
    },
    {
      name: "disability",
      find: select(`disability`),
      answer: eeo(`disability`, employment),
    },
    {
      name: "ethnicity",
      find: select(`ethnicity`),
      answer: eeo(`ethnicity`, employment),
    },
    {
      name: "recruiting-source",
      find: select(`hear`),
      answer: JobsProfileAnswers.recruitingSourceSpec(profile),
    },
  ]);
}
function tiktokTrackApplication(
  { ctx: context, setMessage: setMessage },
  record = true,
) {
  const jobTitle =
      jobsFindXPath(`//div[contains(@class, 'resumeEditForm-headerText')]`)
        ?.textContent || ``,
    match = window.location.href.match(
      /^(https:\/\/(careers\.tiktok\.com|lifeattiktok\.com)\/resume\/)(\d+)\/apply$/,
    ),
    origin = match ? match[1].split(`/resume/`)[0] : ``,
    jobId = match ? match[3] : ``,
    jobLink = jobId ? `${origin}/position/${jobId}/detail` : ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  let receiptSave,
    receiptRecorded = false;
  context.addEventListener(window, `jobs:locationchange`, ({ newUrl }) => {
    if (newUrl.href !== `${origin}/resume/applied` || receiptRecorded) return;
    if (!receiptSave)
      receiptSave = jobsSaveApplicationRecord({
        jobsSyncProof: "ats_confirmation",
        jobTitle,
        jobLink,
        companyLink: `${origin}/`,
      })
        .then((reply) => {
          if (reply?.ok !== true) throw Error("Receipt was not acknowledged");
          receiptRecorded = true;
          setMessage(null);
        })
        .catch(() => setMessage("receipt-unsaved"))
        .finally(() => {
          receiptSave = undefined;
        });
    return receiptSave;
  });
}

export {
  tiktokRunApplication,
  tiktokFillAccount,
  tiktokFillApplication,
  tiktokAddEntries,
  tiktokFillDisclosures,
  tiktokTrackApplication,
};
