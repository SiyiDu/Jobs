import { fillBoundHistoryRows } from "../shared/history-rows.js";
import {
  profileFields,
  addressFields,
  historyFields,
  disclosureFields,
} from "../shared/profile-fields.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWatchXPathPresence,
} from "../shared/dom-controls.js";
import { jobsFormatProfileMonth } from "../shared/profile-format.js";
import {
  jobsTrackSubmitAttempt,
  jobsWatchReceiptRoute,
} from "../shared/response-capture.js";
import { greenhouseHostedRunApplication } from "../shared/greenhouse-hosted-form.js";

var greenhouseQuestionLabelXPath = `(//div[contains(@class, "application--questions")])[2]//label[contains(@id, "question_") and contains(@id, "-label")]`;
// Greenhouse job boards run as one page pipeline. This adapter declares where
// each Profile fact goes and adds history rows; JobsFormPipeline writes them
// through the common entrances. The sole resolver stage in
// JobsAutomatic continues with AI, review and navigation in the same run.
function greenhouseCombobox(labelXPath) {
  return jobsFindXPath(
    `${labelXPath}/following-sibling::div//input[@role="combobox"]`,
  );
}
function greenhouseAddEntries(
  container,
  form,
  button,
  entries,
  canProceed,
  bindings,
) {
  const root = document.querySelector(container);
  if (!root) return;
  return fillBoundHistoryRows({
    root,
    entries,
    canProceed,
    bindings,
    rows: () => [...root.querySelectorAll(form)],
    add: () => JobsPageActions.click(root.querySelector(button)),
  });
}
async function greenhouseFillContact(profile, canProceed = () => true) {
  const person = profileFields(profile),
    geo = addressFields(profile.addressData);
  const name = profile.nameData,
    preferred = !!(name.preferredName && name.preferredFirstName);
  return JobsFormPipeline.bind(
    [
      person.firstName(() => document.querySelector(`#first_name`)),
      person.lastName(() => document.querySelector(`#last_name`)),
      {
        name: "preferred-name",
        find: () =>
          document.querySelector(
            preferred
              ? `#preferred_name`
              : `#preferred_name[aria-required='true']`,
          ),
        answer: preferred ? name.preferredFirstName : name.firstName,
      },
      person.email(() => document.querySelector(`#email`)),
      person.phone(() => document.querySelector(`#phone`)),
      geo.country(() => greenhouseCombobox(`//label[@id='country-label']`)),
      geo.location(() =>
        greenhouseCombobox(`//label[@id='candidate-location-label']`),
      ),
    ],
    { canProceed },
  );
}
// The two editors use the same facts but different control IDs.
function greenhouseHistoryDates(entry, month, year) {
  return ["start", "end"].flatMap((edge) => {
    const date = entry[edge + "Date"];
    return [
      {
        name: edge + "-month",
        find: () => month(edge),
        answer: JobsProfileAnswers.datePartSpec(date, "month"),
      },
      {
        name: edge + "-year",
        find: () => year(edge),
        answer: date && jobsFormatProfileMonth(date, "yyyy"),
      },
    ];
  });
}
async function greenhouseFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  const answers = JobsProfileAnswers;
  return greenhouseAddEntries(
    `.education--container`,
    `.education--form`,
    `.add-another-button`,
    educationEntries,
    canProceed,
    (entry, index) => {
      const label = (id) => `//label[@id='${id}--${index}-label']`;
      const recordFields = historyFields(entry);
      return [
        recordFields.schoolOption(() => greenhouseCombobox(label("school"))),
        // One degree rule for every ATS: this control's own options, the
        // confirmed subtype first, a level fallback, never an invented subtype.
        recordFields.degreeOption(() => greenhouseCombobox(label("degree"))),
        {
          name: "discipline",
          find: () => greenhouseCombobox(label("discipline")),
          answer: () =>
            entry.fieldOfStudy &&
            answers.knownSpec(
              jobsFindXPath(label("discipline"))?.textContent,
              entry.fieldOfStudy,
            ),
        },
        ...greenhouseHistoryDates(
          entry,
          (edge) => greenhouseCombobox(label(edge + "-month")),
          (edge) => document.querySelector("input#" + edge + "-year--" + index),
        ),
      ];
    },
  );
}
async function greenhouseFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  return greenhouseAddEntries(
    `.employment--container`,
    `.employment-form`,
    `.add-another-button`,
    employmentEntries,
    canProceed,
    (entry, index) => {
      const label = (id) => `//label[@id='${id}-${index}-label']`;
      const recordFields = historyFields(entry);
      return [
        recordFields.company(() =>
          document.querySelector(`input#company-name-${index}`),
        ),
        recordFields.title(() =>
          document.querySelector(`input#title-${index}`),
        ),
        ...greenhouseHistoryDates(
          entry,
          (edge) => greenhouseCombobox(label(edge + "-date-month")),
          (edge) =>
            document.querySelector("input#" + edge + "-date-year-" + index),
        ),
        recordFields.current(
          () => document.querySelector(`#current-role-${index} input`),
          { name: "current-role" },
        ),
      ];
    },
  );
}
// The shared question entrance tells ordinary from protected veteran status
// by this question's own wording and options.

async function greenhouseFillDemographicQuestions(
  employment,
  canProceed = () => true,
) {
  const disclose = disclosureFields(employment);
  const label = (keyword) =>
    `//label[not(@id='gender-label' or @id='race-label' or @id='hispanic_ethnicity-label' or @id='veteran_status-label' or @id='disability_status-label') and contains(${jobsLowercaseXPath(`.`)},'${keyword}')]`;
  return JobsFormPipeline.bind(
    [
      disclose("gender", () => greenhouseCombobox(label(`gender`))),
      disclose("race", () => greenhouseCombobox(label(`ethnic`))),
      disclose("disability", () => greenhouseCombobox(label(`disability`))),
    ],
    { canProceed },
  );
}
async function greenhouseFillStandardDisclosures(
  employment,
  canProceed = () => true,
) {
  const disclose = disclosureFields(employment);
  const label = (id) => `//label[@id='${id}-label']`;
  return JobsFormPipeline.bind(
    [
      disclose("gender", () => greenhouseCombobox(label(`gender`))),
      disclose("hispanic", () =>
        greenhouseCombobox(label(`hispanic_ethnicity`)),
      ),
      disclose("race", () => greenhouseCombobox(label(`race`))),
      disclose("disability", () =>
        greenhouseCombobox(label(`disability_status`)),
      ),
    ],
    { canProceed },
  );
}
async function greenhouseTrackApplication(onRecorded, record = true) {
  let jobTitle = document.querySelector(`.job__title h1`)?.textContent || ``,
    companyLink = ``;
  const logoHref = document.querySelector(`a.logo`)?.getAttribute(`href`);
  if (logoHref) {
    try {
      companyLink = new URL(logoHref).origin;
    } catch {
      companyLink = ``;
    }
  }
  const url = window.location.href,
    titleParts = document.title.split(` at `),
    companyName = titleParts[1]?.trim() || ``;
  if (!jobTitle)
    jobTitle = titleParts[0]?.replace(`Job Application for `, ``).trim() || ``;
  let jobLink;
  if (/https:\/\/job-boards(\.eu)?\.greenhouse\.io\/embed\/job_app/.test(url)) {
    const embed = new URL(url);
    const board = `${embed.origin}/${embed.searchParams.get(`for`)}`;
    companyLink ||= board;
    jobLink = `${board}/jobs/${embed.searchParams.get(`token`)}`;
  } else {
    jobLink = url.match(/(https:\/\/.+?\/jobs\/\d+)/)?.[1] || ``;
    companyLink ||= url.match(/(https?:\/\/[^/]+\/[^/]+)/)?.[1] || ``;
    if (!jobLink) return;
  }
  jobsTrackSubmitAttempt(JobsPlatformConfig.structure.greenhouse.submit, {
    jobTitle,
    jobLink,
    companyLink,
    companyName,
    onRecorded,
    record,
  });
}
async function greenhouseReadUnresolvedResponses(answered) {
  return JobsFormPipeline.unresolved(
    /** @type {Element} */ (
      jobsFindXPath(greenhouseQuestionLabelXPath)
    )?.closest(`.application--questions`),
    answered,
  );
}
// The upload is confirmed by the attached file name. A Profile without a
// resume or a page without the control skips it; an upload that is never
// confirmed holds the step (no navigation) instead of blocking the pipeline.
async function greenhouseUploadResume(resume, canProceed = () => true) {
  const selector =
    '#resume[type="file"],#resume input[type="file"],input[type="file"][name="resume"],input[type="file"][aria-labelledby="upload-label-resume"]';
  const fileName = () =>
    /** @type {HTMLDivElement | null} */ (
      jobsFindXPath(
        `//div[@aria-labelledby="upload-label-resume"]//div[contains(@class, "file-upload__filename")]`,
      )
    );
  const matches = () =>
    resume?.fileName && fileName()?.textContent?.trim() === resume.fileName;
  const completed = () =>
    matches() &&
    !fileName()?.closest('[aria-busy="true"]') &&
    !document.querySelector(selector)?.closest('[aria-busy="true"]');
  if (completed()) return null;
  if (!resume?.resumeBase64 || !document.querySelector(selector)) {
    JobsDiagnostics?.note(
      `auto_upload_skipped`,
      null,
      resume?.resumeBase64 ? `no_control` : `no_resume`,
    );
    return null;
  }
  if (!JobsPageActions.live(canProceed)) return null;
  const input = document.querySelector(selector);
  if (!matches())
    jobsUploadResume(resume, input.id === "resume" ? "#resume" : selector);
  const confirmed = await JobsDOMWait.until(
    () =>
      !JobsPageActions.live(canProceed) ? { cancelled: true } : completed(),
    { timeout: 30000, interval: 250 },
  );
  return (confirmed && !confirmed.cancelled) || confirmed?.cancelled
    ? null
    : { hold: `resume_upload_unconfirmed` };
}
async function greenhouseFillApplication(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section(`contact`, () => greenhouseFillContact(profile, canProceed));
  await section(`education`, () =>
    greenhouseFillEducationHistory(profile.educationData, canProceed),
  );
  await section(`employment`, () =>
    greenhouseFillEmploymentHistory(profile.jobData, canProceed),
  );
  await section(`demographics`, () =>
    greenhouseFillDemographicQuestions(profile.employmentData, canProceed),
  );
  await section(`disclosures`, () =>
    greenhouseFillStandardDisclosures(profile.employmentData, canProceed),
  );
  return section(`resume`, () =>
    greenhouseUploadResume(profile.resumeData, canProceed),
  );
}
var greenhouseLegacyQuestionLabelXPath = `//div[@id='custom_fields']//div[@class='field']/label`;
async function greenhouseLegacyFillContact(profile, canProceed = () => true) {
  const person = profileFields(profile);
  await JobsFormPipeline.bind(
    [
      person.firstName(() => document.querySelector(`#first_name`)),
      person.lastName(() => document.querySelector(`#last_name`)),
      person.email(() => document.querySelector(`#email`)),
      person.phone(() => document.querySelector(`#phone`)),
      addressFields(profile.addressData).location(
        () => document.querySelector("#auto_complete_input"),
        { name: "city" },
      ),
    ],
    { canProceed },
  );
}
// Legacy history dates are separate month and year text inputs ("9", "2021").
function greenhouseLegacyDatePart(value, part) {
  const parts = value?.split(`-`).map((item) => parseInt(item, 10));
  return parts?.length >= 2 &&
    Number.isInteger(parts[0]) &&
    Number.isInteger(parts[1])
    ? String(part === `month` ? parts[1] : parts[0])
    : null;
}
function greenhouseLegacyDateInput(section, edge, part, index) {
  return jobsFindXPath(
    `(//div[@class='${section}']//input[@type='text' and contains(@class, '${part}') and contains(@class, '${edge}-date-${part}')])[${index + 1}]`,
  );
}
function greenhouseLegacyDates(section, entry, index) {
  return ["start", "end"].flatMap((edge) =>
    ["month", "year"].map((part) => ({
      name: edge + "-" + part,
      find: () => greenhouseLegacyDateInput(section, edge, part, index),
      answer: greenhouseLegacyDatePart(entry[edge + "Date"], part),
    })),
  );
}
async function greenhouseLegacyFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  return greenhouseAddEntries(
    `#education_section`,
    `.education`,
    `#add_education`,
    educationEntries,
    canProceed,
    (entry, index) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.schoolOption(() =>
          jobsFindXPath(
            `//label[@for = 'education_school_name_${index}']/..//div//input`,
          ),
        ),
        recordFields.degreeOption(() =>
          document.querySelector(`#education_degree_${index}`),
        ),
        recordFields.majorOption(
          () => document.querySelector(`#education_discipline_${index}`),
          { name: "discipline" },
        ),
        ...greenhouseLegacyDates("education", entry, index),
      ];
    },
  );
}
async function greenhouseLegacyFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  return greenhouseAddEntries(
    `#employment_section`,
    `.employment`,
    `#add_employment`,
    employmentEntries,
    canProceed,
    (entry, index) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.company(() =>
          document.querySelector(`#employment_company_name_${index}`),
        ),
        recordFields.title(() =>
          document.querySelector(`#employment_title_${index}`),
        ),
        ...greenhouseLegacyDates("employment", entry, index),
        recordFields.current(
          () => document.querySelector(`#employment_current_${index}`),
          { name: "current-role" },
        ),
      ];
    },
  );
}
async function greenhouseLegacyFillDemographicQuestions(
  employment,
  canProceed = () => true,
) {
  const disclose = disclosureFields(employment);
  const field = (keyword) =>
    jobsFindXPath(
      `//div[@id='demographic_questions']//div[contains(@class,'field') and contains(${jobsLowercaseXPath(".")},'${keyword}')]//input[@type='radio' or @type='checkbox']`,
    );
  return JobsFormPipeline.bind(
    [
      disclose("gender", () => field("gender")),
      disclose("gender", () => field("legal sex"), { name: "legal-sex" }),
      disclose("race", () => field("ethnic")),
      disclose("disability", () => field("disab")),
    ],
    { canProceed },
  );
}
async function greenhouseLegacyFillStandardDisclosures(
  employment,
  canProceed = () => true,
) {
  const disclose = disclosureFields(employment);
  return JobsFormPipeline.bind(
    [
      disclose("gender", () =>
        document.querySelector(`#job_application_gender`),
      ),
      disclose("hispanic", () =>
        document.querySelector(`#job_application_hispanic_ethnicity`),
      ),
      disclose("race", () => document.querySelector(`#job_application_race`)),
      // The shared question entrance tells ordinary from protected veteran status.
      disclose("disability", () =>
        document.querySelector(`#job_application_disability_status`),
      ),
    ],
    { canProceed },
  );
}
async function greenhouseLegacyTrackApplication(record = true) {
  const url = window.location.href;
  let jobTitle = document.querySelector(`h1.app-title`)?.textContent || url,
    jobLink,
    companyLink;
  if (/https:\/\/boards(\.eu)?\.greenhouse\.io\/embed\/job_app/.test(url)) {
    const board = decodeURIComponent(url.split(`b=`)[1]);
    jobLink = `${board}?gh_jid=${new URL(url).searchParams.get(`token`)}`;
    companyLink = new URL(board).origin;
    jobTitle =
      /** @type {HTMLMetaElement} */ (
        document.querySelector(`meta[property="og:title"]`)
      )?.content ?? jobTitle;
  } else {
    jobLink = url.match(/(https:\/\/.+?\/jobs\/\d+)/)?.[1] || ``;
    companyLink = url.match(/(https?:\/\/[^/]+\/[^/]+)/)?.[1] || ``;
    if (!jobLink) return;
  }
  jobsTrackSubmitAttempt(
    JobsPlatformConfig.structure.greenhouse.olderSubmitAny,
    { jobTitle, jobLink, companyLink, record },
  );
}
async function greenhouseLegacyFillApplication(
  profile,
  canProceed = () => true,
) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section(`contact`, () =>
    greenhouseLegacyFillContact(profile, canProceed),
  );
  await section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      jobsUploadResume(
        profile.resumeData,
        `#s3_upload_for_resume input[type='file']`,
      ),
  );
  await section(`education`, () =>
    greenhouseLegacyFillEducationHistory(profile.educationData, canProceed),
  );
  await section(`employment`, () =>
    greenhouseLegacyFillEmploymentHistory(profile.jobData, canProceed),
  );
  await section(`demographics`, () =>
    greenhouseLegacyFillDemographicQuestions(profile.employmentData),
  );
  await section(`disclosures`, () =>
    greenhouseLegacyFillStandardDisclosures(profile.employmentData, canProceed),
  );
}
function greenhouseConfirmationJobUrl(value = location.href) {
  const url = new URL(value);
  if (url.username || url.password) return "";
  const config = JobsPlatformConfig.structure.greenhouse;
  const route = url.origin + url.pathname;
  const direct = config.confirmationUrl.exec(route)?.[1];
  if (direct) return direct;
  if (!config.embeddedConfirmationUrl.test(route)) return "";
  const tenants = url.searchParams.getAll("for"),
    jobs = url.searchParams.getAll("token");
  if (
    tenants.length !== 1 ||
    jobs.length !== 1 ||
    !/^[a-z\d_-]+$/i.test(tenants[0]) ||
    !/^\d+$/.test(jobs[0])
  )
    return "";
  return `${url.origin}/${tenants[0]}/jobs/${jobs[0]}`;
}
function greenhouseObserveConfirmation(context, setMessage, record) {
  if (!record) return;
  return jobsWatchReceiptRoute(
    context,
    (url) => {
      const jobLink = greenhouseConfirmationJobUrl(url.href);
      return jobLink && { jobLink, jobTitle: "" };
    },
    { requireAttempt: true, setMessage },
  );
}

async function greenhouseRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  await greenhouseObserveConfirmation(
    context,
    setMessage,
    autofillSettings.saveApplications,
  );
  if (greenhouseConfirmationJobUrl()) return;
  if (
    document.querySelector(JobsPlatformConfig.structure.greenhouse.hostedRoot)
  )
    return greenhouseHostedRunApplication({
      getProfile,
      setMessage,
      autofillSettings,
    });
  // Both Greenhouse forms run as one page pipeline: declared Profile facts
  // and the question block by rule, then AI for remaining required answers,
  // review and navigation. Filling starts once the page has loaded and the
  // form's fields stop changing, not after a fixed delay.
  const ready = async (form) => {
    await JobsDOMWait.until(() => document.readyState === `complete`, {
      root: document,
      timeout: 5000,
      interval: 100,
    });
    await JobsFormPipeline.settled(form);
  };
  (jobsWaitForCssNodes(JobsPlatformConfig.structure.greenhouse.olderRoot).then(
    async () => {
      const form = () =>
        document.querySelector(
          JobsPlatformConfig.structure.greenhouse.olderForm,
        ) ||
        document.querySelector(
          JobsPlatformConfig.structure.greenhouse.olderRoot,
        );
      await ready(form());
      const profile = await getProfile();
      await jobsMountManualAnswerControls(context, [
        [`//div[@id='custom_fields']//textarea`, `parent::label`],
      ]);
      jobsWatchXPathPresence(
        `//textarea[@id='cover_letter_text']`,
        async () =>
          await jobsMountManualAnswerControls(context, [
            [
              `//textarea[@id='cover_letter_text']`,
              `ancestor::fieldset//label`,
            ],
          ]),
      );
      await greenhouseLegacyTrackApplication(
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        // Read the live root after the async startup work. Hydration can replace
        // the original form while the Profile is being fetched.
        root: form(),
        profile,
        setMessage,
        ...navigationStep(autofillSettings, "submit"),
        selector: JobsPlatformConfig.structure.greenhouse.olderSubmit,
        fill: (current) => greenhouseLegacyFillApplication(profile, current),
      });
    },
  ),
    jobsWaitForCssNodes(JobsPlatformConfig.structure.greenhouse.root).then(
      async () => {
        const form = () =>
          document.querySelector(JobsPlatformConfig.structure.greenhouse.root);
        await ready(form());
        const profile = await getProfile();
        await jobsMountManualAnswerControls(context, [
          [
            `//div[contains(@class, 'application--questions')]//textarea`,
            `preceding-sibling::label`,
          ],
        ]);
        jobsWatchXPathPresence(
          `//textarea[@id='cover_letter_text']`,
          async () =>
            await jobsMountManualAnswerControls(context, [
              [
                `//textarea[@id='cover_letter_text']`,
                `ancestor::fieldset/legend/label`,
              ],
            ]),
        );
        await greenhouseTrackApplication(
          () => setMessage(null),
          Boolean(autofillSettings.saveApplications),
        );
        await JobsAutomatic.advance({
          root: form(),
          profile,
          setMessage,
          ...navigationStep(autofillSettings, "submit"),
          selector: JobsPlatformConfig.structure.greenhouse.submit,
          fill: (current) => greenhouseFillApplication(profile, current),
        });
      },
    ));
}

export {
  greenhouseQuestionLabelXPath,
  greenhouseCombobox,
  greenhouseAddEntries,
  greenhouseFillContact,
  greenhouseFillEducationHistory,
  greenhouseFillEmploymentHistory,
  greenhouseFillDemographicQuestions,
  greenhouseFillStandardDisclosures,
  greenhouseTrackApplication,
  greenhouseReadUnresolvedResponses,
  greenhouseUploadResume,
  greenhouseFillApplication,
  greenhouseLegacyQuestionLabelXPath,
  greenhouseLegacyFillContact,
  greenhouseLegacyDatePart,
  greenhouseLegacyDateInput,
  greenhouseLegacyFillEducationHistory,
  greenhouseLegacyFillEmploymentHistory,
  greenhouseLegacyFillDemographicQuestions,
  greenhouseLegacyFillStandardDisclosures,
  greenhouseLegacyTrackApplication,
  greenhouseLegacyFillApplication,
  greenhouseRunApplication,
  greenhouseConfirmationJobUrl,
  greenhouseObserveConfirmation,
};
