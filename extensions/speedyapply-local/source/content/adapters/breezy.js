import {
  profileFields,
  consentField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import {
  confirmResume,
  hasDifferentResume,
  resumeFailed,
  resumeReview,
} from "../../../src/custom/upload-completion.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { bindApplication } from "../shared/step-watcher.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
// Each Breezy section runs as one page pipeline: the first declares Profile
// facts, history and disclosures; every section then gets the rules (veteran
// status and the questionnaire), AI for remaining required answers, review
// and navigation to the next section.
async function breezyRunApplication(options) {
  const runForm = bindApplication(options);
  const { setMessage, autofillSettings, ctx: context } = options;
  const [root] = await jobsWaitForCssNodes(
    JobsPlatformConfig.structure.breezy.root,
  );
  if (!root) return;
  return runForm(root, async ({ current: live, advance }) => {
    await breezyTrackApplication(Boolean(autofillSettings.saveApplications));
    const reader = JobsControlFields.create(document, () => root);
    const shape = () =>
      reader
        .scan()
        .map((row) => row.public.id + ":" + row.public.question)
        .join("|");
    let fill = async (profile, current) => {
      const result = await breezyFillApplication(profile, current, root);
      if (current() && !result?.hold)
        await jobsMountManualAnswerControls(context, [
          [
            "//textarea[@name='cSummary' or @name='cCoverLetter']",
            "preceding-sibling::div[contains(@class, 'section-header')][1]",
          ],
          ["//div[contains(@class, 'questionnaire-section')]//textarea", ".."],
        ]);
      return result;
    };
    while (live()) {
      let before;
      const done = await advance({
        ...jobsFormNavigation("breezy", root, autofillSettings),
        fill,
        // Breezy keeps one container. Changes by the resume parser or the
        // questionnaire before Next cannot prove that the next page opened.
        verifyNavigation(action) {
          if (action === "next") before = shape();
        },
      });
      if (
        !done ||
        before === undefined ||
        JobsAutomatic.state(root)?.navigation !== "next"
      )
        return;
      fill = undefined;
      const changed = await JobsDOMWait.until(
        () => !live() || shape() !== before,
        { root, timeout: 5000 },
      );
      if (!changed && live()) {
        setMessage("plugin-error", { reason: "next_unanswered" });
        return;
      }
    }
  });
}
async function breezyFillApplication(
  profile,
  canProceed = () => true,
  root = document,
) {
  const person = profileFields(profile);

  // A required summary takes the Profile's work history.
  const summary = () =>
    /** @type {HTMLTextAreaElement} */ (
      document.querySelector(`textarea[name='cSummary']`)
    )?.required
      ? document.querySelector(`textarea[name='cSummary']`)
      : null;

  return JobsFormPipeline.sections(
    {
      resume: () => breezyUploadResume(profile.resumeData, canProceed, root),
      contact: () =>
        JobsFormPipeline.bind([
          person.fullName(`input[name='cName']`),
          person.email(`input[name='cEmail']`),
          person.phone(`input[name='cPhoneNumber']`),
          {
            name: "address",
            find: `input[name='cAddress']`,
            answer: breezyFormatAddress(profile.addressData),
          },
          {
            name: "summary",
            find: summary,
            answer: (profile.jobData || [])
              .map(
                (job) =>
                  [job.jobTitle, job.company].filter(Boolean).join(" at ") +
                  (job.description ? "\n" + job.description : ""),
              )
              .filter(Boolean)
              .join("\n\n"),
          },
        ]),
      employment: () =>
        breezyFillEmploymentHistory(profile.jobData, canProceed),
      education: () =>
        breezyFillEducationHistory(profile.educationData, canProceed),
      disclosures: () => breezyFillDisclosures(profile.employmentData),
      consent: () =>
        JobsFormPipeline.bind([
          consentField("gdpr-agreement", `input[name='gdprAgreement']`),
        ]),
    },
    canProceed,
  );
}
function breezyUploadResume(resume, canProceed, root) {
  const input = root.querySelector("input[name='cResume']");
  const area = () =>
    root
      .querySelector("input[name='cResume']")
      ?.closest(".file-input-container");
  const reader = JobsControlFields.create(document);
  const visible = (node) => reader.visible(node) && !node.closest(".ng-hide");
  const busy = () =>
    [...root.querySelectorAll(".resume [ng-if='uploadingResume']")].some(
      visible,
    );
  const failed = () =>
    [...(area()?.querySelectorAll(".error-container") || [])].some(
      (node) => visible(node) && node.textContent.trim(),
    );
  // A translated button or a filename alone can appear before parsing ends.
  const inspect = () => {
    if (failed()) return resumeFailed;
    if (hasDifferentResume(input, resume?.fileName)) return resumeReview;
    const link = area()?.querySelector("a[ng-if='candidate.resume.file_name']");
    return (
      !busy() &&
      link &&
      visible(link) &&
      link.textContent.trim() &&
      [...root.querySelectorAll(".resume [ng-if]")].some(
        (node) =>
          node.getAttribute("ng-if").replace(/\s+/g, "") ===
            "!uploadingResume&&candidate.resume.file_name" && visible(node),
      )
    );
  };
  return confirmResume(input, inspect, () => root.isConnected && canProceed(), {
    pending: busy(),
    timeout: 45000,
    start: () => jobsUploadResume(resume, () => input),
  });
}
function breezyFormatAddress(address) {
  let text = address.line1;
  if (address.line2) text += `, ${address.line2}`;
  text += `, ${address.city}`;
  if (address.state) text += `, ${address.state}`;
  return `${text}, ${address.postalCode}, ${address.country}`;
}
async function breezyFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  return breezyFillHistory(
    employmentEntries,
    "candidatePosition in candidate.work_history",
    "addPosition()",
    "candidatePosition",
    [
      ["company_name", "company"],
      ["title", "jobTitle"],
      ["summary", "description"],
    ],
    canProceed,
  );
}
async function breezyFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  return breezyFillHistory(
    educationEntries,
    "candidateSchool in candidate.education",
    "addEducation()",
    "candidateSchool",
    [
      ["school_name", "school"],
      ["field_of_study", "fieldOfStudy"],
    ],
    canProceed,
  );
}
async function breezyFillHistory(
  entries,
  repeat,
  add,
  model,
  fields,
  canProceed = () => true,
) {
  const reader = JobsControlFields.create(document);
  const button = [...document.querySelectorAll("a[ng-click]")].find(
    (node) =>
      node.getAttribute("ng-click").includes(add) && reader.visible(node),
  );
  if (!button) return;
  const rows = () => [
    ...document.querySelectorAll(`li[ng-repeat="${repeat}"]`),
  ];
  const selector = (key) => `[ng-model="${model}.${key}"]`;
  const read = (row, key) => row.querySelector(selector(key))?.value;
  return fillHistoryRows({
    entries,
    rows,
    canProceed,
    root: document,
    identity: (row) =>
      Object.fromEntries(
        fields
          .filter(([, key]) => key !== "description")
          .map(([control, key]) => [key, read(row, control)]),
      ),
    occupied: (row) =>
      JobsControlFields.create(document, () => row)
        .scan()
        .some((field) => field.public.filled),
    add: () => JobsPageActions.click(button),
    bindings: (entry, row) =>
      fields.map(([key, field]) => ({
        name: `${model}.${key}`,
        find: () => row.querySelector(selector(key)),
        answer: entry[field],
      })),
  });
}
async function breezyFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  await JobsFormPipeline.bind([
    disclose("race", `input[id^='race_']`),
    disclose("gender", `input[id^='gender_']`),
    disclose("disability", `input[id^='disability_']`),
  ]);
}
async function breezyTrackApplication(record = true) {
  const jobTitle =
      document.querySelector(`#heroBackgroundColor h1`)?.textContent || ``,
    url = window.location.href,
    jobLink =
      url.match(/^(https:\/\/[^\s]+\.breezy\.hr\/p\/[a-z0-9]+-[^/]+)/)?.[1] ||
      ``,
    companyLink = url.match(/^(https:\/\/[^\s]+\.breezy\.hr)/)?.[1] || ``;
  jobsTrackSubmitAttempt(JobsPlatformConfig.structure.breezy.submit, {
    jobTitle,
    jobLink,
    companyLink,
    record,
  });
}

export {
  breezyRunApplication,
  breezyFillApplication,
  breezyUploadResume,
  breezyFormatAddress,
  breezyFillEmploymentHistory,
  breezyFillEducationHistory,
  breezyFillHistory,
  breezyFillDisclosures,
  breezyTrackApplication,
};
