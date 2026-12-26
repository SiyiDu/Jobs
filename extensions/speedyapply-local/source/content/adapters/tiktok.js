import { confirmResume } from "../../../src/custom/upload-completion.js";
import { accountCredentials, loginForm } from "../shared/account-fields.js";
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
import { fillBoundHistoryRows } from "../shared/history-rows.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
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
          fill: tiktokFillAccount.bind(null, accountSettings),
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
const tiktokFillAccount = loginForm("input#email", "input#password", [
  { find: "input.atsx-checkbox-input", topic: "consent" },
]);
async function tiktokFillApplication(profile, canProceed, form) {
  const person = profileFields(profile);
  const uploaded = () =>
    form.querySelector('p[class*="loadedFilename"]')?.textContent.trim();
  const input = form.querySelector("[data-test='uploadResume'] input");
  const add = (title, entries, bindings) =>
    tiktokAddEntries(title, entries, bindings, canProceed, form);
  const month = (item, index) =>
    `${item}//div[contains(@class, 'atsx-date-picker')]//div[contains(@class,'atsx-date-picker-period-month-label')][${index}]`;
  const answers = JobsProfileAnswers;
  const websites = profile.websiteData;
  const kind = (url) =>
    websites.linkedin && url === websites.linkedin
      ? "LinkedIn"
      : websites.github && url === websites.github
        ? "GitHub"
        : websites.twitter && url === websites.twitter
          ? "Twitter"
          : "Personal website";
  return JobsFormPipeline.sections(
    {
      resume:
        profile.resumeData?.resumeBase64 &&
        (input || uploaded()) &&
        (() => {
          if (uploaded() && uploaded() !== profile.resumeData.fileName)
            return { hold: "Review the resume attachment", manualReview: true };
          return confirmResume(
            input,
            () => uploaded() === profile.resumeData.fileName,
            canProceed,
            {
              root: form,
              start: () => jobsUploadResume(profile.resumeData, () => input),
            },
          );
        }),
      contact: () =>
        JobsFormPipeline.bind([
          person.fullName(`#name`),
          person.phone(`//input[contains(@class, 'phone-input')]`),
          person.email(`#email`),
        ]),
      employment: () =>
        add(`Work Experience`, profile.jobData, (entry, item) => {
          const recordFields = historyFields(entry);
          return [
            recordFields.company(`${item}//input[contains(@id, 'company')]`),
            recordFields.title(`${item}//input[contains(@id, 'title')]`),
            recordFields.startDate(month(item, 1)),
            recordFields.endDate(month(item, 2)),
            recordFields.description(
              `${item}//textarea[contains(@id, 'desc')]`,
            ),
          ];
        }),
      education: () =>
        add(`Education`, profile.educationData, (entry, item) => {
          const recordFields = historyFields(entry);
          return [
            recordFields.school(`${item}//input[contains(@id, 'school')]`),
            recordFields.degreeOption(`${item}//div[contains(@id, 'degree')]`),
            recordFields.major(
              `${item}//input[contains(@id, 'fieldOfStudy')]`,
              {
                name: "field-of-study",
              },
            ),
            recordFields.startDate(month(item, 1)),
            recordFields.endDate(month(item, 2)),
          ];
        }),
      languages: () =>
        add(`Language`, profile.languageData, (entry, item) => {
          const recordFields = historyFields(entry);
          return [
            recordFields.language(`${item}//div[contains(@id, 'language')]`, {
              historyKey: "language",
            }),
            recordFields.languageLevel(
              `${item}//div[contains(@id, 'proficiency')]`,
            ),
          ];
        }),
      websites: () =>
        add(`SNS`, jobsProfileWebsiteEntries(websites), ({ url }, item) => [
          {
            name: "type",
            find: `${item}//div[contains(@id, 'snsType')]`,
            answer: answers.literalSpec("known-answer", kind(url)),
          },
          {
            name: "link",
            historyKey: "url",
            find: `${item}//input[contains(@id, 'link')]`,
            answer: url,
          },
        ]),
      disclosures: () => tiktokFillDisclosures(profile),
      consent: () =>
        JobsFormPipeline.bind([
          consentField(
            "privacy",
            `//label[contains(@class, 'resumeEdit-privacyArea')]//input`,
          ),
        ]),
    },
    canProceed,
  );
}
// Structure: one item per Profile entry in a titled section, added with its plus button.
async function tiktokAddEntries(title, entries, bindings, canProceed, form) {
  if (!entries?.length) return;
  const section = `//p[contains(@class, 'createFormSection-text') and contains(text(), '${title}')]/../../following-sibling::div[1]`;
  const group = jobsFindXPath("." + section, form);
  if (!(group instanceof Element)) return;
  // A parsed or restored row can be a person's edit. Use the same one-to-one
  // identity check as other sites, without deleting or realigning their rows.
  return fillBoundHistoryRows({
    root: group,
    entries,
    canProceed,
    rows: () => [
      ...group.querySelectorAll("div[class*='resumeEditForm-item']"),
    ],
    add: () =>
      JobsPageActions.click(group.querySelector('i[class*="addMore-plus"]')),
    bindings: (entry, index) =>
      bindings(
        entry,
        `(${section}//div[contains(@class, 'resumeEditForm-item')])[${index + 1}]`,
      ),
  });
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
