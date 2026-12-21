import { accountCredentials, accountFields } from "../shared/account-fields.js";
import {
  profileFields,
  historyFields,
  consentField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { jobsWatchReceiptRoute } from "../shared/response-capture.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsAccountStep } from "../shared/application-steps.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";
// The TikTok resume form runs as one page pipeline: declared Profile facts,
// history, languages and websites, then the rules (work authorization,
// sponsorship and the other questions), AI for remaining required answers,
// review and navigation. Sign-in and sign-up take the saved account.
async function tiktokRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  if (accountSettings.accountEmail || accountSettings.accountPassword)
    jobsWatchCssPresence(
      "form:has(input#email):has(input#password)",
      () =>
        jobsAccountStep({
          ...accountCredentials(accountSettings),
          credentialFields: "input#email,input#password",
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
        context,
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        ...navigationStep(autofillSettings, "submit"),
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
  const loginFields = accountFields(accountSettings);

  return jobsFillAccount(
    [
      loginFields.email(`input#email`),
      loginFields.password(`input#password`),
      { find: `input.atsx-checkbox-input`, topic: "consent" },
    ],
    { canProceed, onFields, ...writeOptions },
  );
}
async function tiktokFillApplication(profile, canProceed, form) {
  const person = profileFields(profile);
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
      person.fullName(`#name`),
      person.phone(`//input[contains(@class, 'phone-input')]`),
      person.email(`#email`),
    ]),
  );
  const month = (item, index) =>
    `${item}//div[contains(@class, 'atsx-date-picker')]//div[contains(@class,'atsx-date-picker-period-month-label')][${index}]`;
  const answers = JobsProfileAnswers;
  await section(`employment`, () =>
    add(`Work Experience`, profile.jobData, (entry, item) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.company(`${item}//input[contains(@id, 'company')]`, {
          identity: true,
        }),
        recordFields.title(`${item}//input[contains(@id, 'title')]`, {
          identity: true,
        }),
        recordFields.startDate(month(item, 1)),
        recordFields.endDate(month(item, 2)),
        recordFields.description(`${item}//textarea[contains(@id, 'desc')]`),
      ];
    }),
  );
  await section(`education`, () =>
    add(`Education`, profile.educationData, (entry, item) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.school(`${item}//input[contains(@id, 'school')]`, {
          identity: true,
        }),
        recordFields.degreeOption(`${item}//div[contains(@id, 'degree')]`),
        recordFields.major(`${item}//input[contains(@id, 'fieldOfStudy')]`, {
          name: "field-of-study",
          identity: true,
        }),
        recordFields.startDate(month(item, 1)),
        recordFields.endDate(month(item, 2)),
      ];
    }),
  );
  await section(`languages`, () =>
    add(`Language`, profile.languageData, (entry, item) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.language(`${item}//div[contains(@id, 'language')]`),
        recordFields.languageLevel(
          `${item}//div[contains(@id, 'proficiency')]`,
        ),
      ];
    }),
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
    consentField(
      "privacy",
      `//label[contains(@class, 'resumeEdit-privacyArea')]//input`,
    ),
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
async function tiktokFillDisclosures(profile) {
  const person = profileFields(profile);
  const select = (field) =>
    `//div[contains(@data-form-field-i18n-name, '${field}')]//div[contains(@class, 'ud__select__selector')]`;
  const disclose = disclosureFields(profile.employmentData);
  await JobsFormPipeline.bind([
    disclose("gender", select(`gender`)),
    disclose("disability", select(`disability`)),
    disclose("ethnicity", select(`ethnicity`)),
    person.source(select(`hear`), { name: "recruiting-source" }),
  ]);
}
function tiktokTrackApplication(context, record = true) {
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
  if (!jobLink) return;
  jobsWatchReceiptRoute(context, (url) =>
    url.href === origin + "/resume/applied"
      ? { jobTitle, jobLink, companyLink: origin + "/" }
      : null,
  );
}

export {
  tiktokRunApplication,
  tiktokFillAccount,
  tiktokFillApplication,
  tiktokAddEntries,
  tiktokFillDisclosures,
  tiktokTrackApplication,
};
