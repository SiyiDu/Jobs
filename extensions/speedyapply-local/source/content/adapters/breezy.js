import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsUploadResume,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
import { jobsFormatFullName } from "../shared/profile-format.js";
import { jobsTrackApplicationOnUnload } from "../shared/response-capture.js";
// Each Breezy section runs as one page pipeline: the first declares Profile
// facts, history and disclosures; every section then gets the rules (veteran
// status and the questionnaire), AI for remaining required answers, review
// and navigation to the next section.
async function breezyRunApplication({
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  ctx: context,
}) {
  return jobsWaitForCssNodes(JobsPlatformConfig.structure.breezy.root).then(
    async ([root]) => {
      const profile = await getProfile();
      setMessage(`uploading-resume`);
      if (!(await breezyUploadResume(profile.resumeData, setMessage, context)))
        return;
      await jobsMountManualAnswerControls(context, [
        [
          `//textarea[@name='cSummary' or @name='cCoverLetter']`,
          `preceding-sibling::div[contains(@class, 'section-header')][1]`,
        ],
        [`//div[contains(@class, 'questionnaire-section')]//textarea`, `..`],
      ]);
      await breezyTrackApplication(Boolean(autofillSettings.saveApplications));
      const reader = JobsControlFields.create(document, () => root);
      const shape = () =>
        reader
          .scan()
          .map((row) => row.public.id + ":" + row.public.question)
          .join("|");
      let fill = (current) => breezyFillApplication(profile, current);
      while (root.isConnected && !context?.isInvalid) {
        const before = shape();
        const next = [
          ...root.querySelectorAll(JobsPlatformConfig.structure.breezy.next),
        ].filter(reader.visible);
        const submit = [
          ...root.querySelectorAll(JobsPlatformConfig.structure.breezy.submit),
        ].filter(reader.visible);
        const action =
          next.length === 1
            ? navigationAction(autofillSettings, "next")
            : navigationAction(
                autofillSettings,
                submit.length === 1 ? "submit" : undefined,
              );
        const target =
          action === "next"
            ? next[0]
            : action === "submit"
              ? submit[0]
              : undefined;
        const done = await JobsAutomatic.advance({
          root,
          profile,
          action,
          stopBefore:
            next.length === 1
              ? "next"
              : submit.length === 1
                ? "submit"
                : undefined,
          target,
          setMessage,
          canProceed: () => !context?.isInvalid,
          fill,
        });
        fill = undefined;
        if (!done || action !== "next") return;
        const changed = await JobsDOMWait.until(
          () => !root.isConnected || context?.isInvalid || shape() !== before,
          { root, timeout: 5000 },
        );
        if (!changed) {
          setMessage("plugin-error", { reason: "next_unanswered" });
          return;
        }
      }
    },
  );
}
async function breezyFillApplication(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  // A required summary takes the Profile's work history.
  const summary = () =>
    /** @type {HTMLTextAreaElement} */ (
      document.querySelector(`textarea[name='cSummary']`)
    )?.required
      ? document.querySelector(`textarea[name='cSummary']`)
      : null;
  await section(`contact`, () =>
    JobsFormPipeline.bind([
      {
        name: "name",
        find: `input[name='cName']`,
        answer: jobsFormatFullName(profile.nameData),
      },
      {
        name: "email",
        find: `input[name='cEmail']`,
        answer: profile.contactData.email,
      },
      {
        name: "phone",
        find: `input[name='cPhoneNumber']`,
        answer: profile.contactData.phoneNumber,
      },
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
  );
  const employment = await section(`employment`, () =>
    breezyFillEmploymentHistory(profile.jobData, canProceed),
  );
  const education = await section(`education`, () =>
    breezyFillEducationHistory(profile.educationData, canProceed),
  );
  await section(`disclosures`, () =>
    breezyFillDisclosures(profile.employmentData),
  );
  await JobsFormPipeline.bind([
    {
      name: "gdpr-agreement",
      find: `input[name='gdprAgreement']`,
      topic: "consent",
    },
  ]);
  return employment || education;
}
async function breezyUploadResume(
  resume,
  setMessage,
  context,
  timeout = 45000,
) {
  const root = document.querySelector(JobsPlatformConfig.structure.breezy.root);
  const reader = JobsControlFields.create(document);
  const visible = (node) => reader.visible(node) && !node.closest(`.ng-hide`);
  const read = () => {
    if (!root?.isConnected || context?.isInvalid) return `stopped`;
    const input = root.querySelector(`input[name='cResume']`);
    const area = input?.closest(`.file-input-container`);
    if (!area) return null;
    if (
      Array.from(area.querySelectorAll(`.error-container`)).some(
        (node) => visible(node) && node.textContent.trim(),
      )
    )
      return `failed`;
    if (
      Array.from(
        root.querySelectorAll(`.resume [ng-if='uploadingResume']`),
      ).some(visible)
    )
      return null;
    // Breezy renders this link only after accepting the attachment. Its
    // structure survives localization, including a skipped "uploading" frame.
    const attached = area.querySelector(
      `a[ng-if='candidate.resume.file_name']`,
    );
    const ready = Array.from(root.querySelectorAll(`.resume [ng-if]`)).find(
      (node) =>
        node.getAttribute(`ng-if`).replace(/\s+/g, ``) ===
          `!uploadingResume&&candidate.resume.file_name` && visible(node),
    );
    return attached &&
      visible(attached) &&
      attached.textContent.trim() &&
      ready &&
      visible(ready)
      ? `attached`
      : null;
  };
  try {
    const initial = read();
    if (initial === `attached`) return true;
    if (initial === `stopped`) return false;
    const uploading = Array.from(
      root.querySelectorAll(`.resume [ng-if='uploadingResume']`),
    ).some(visible);
    if (!uploading) await jobsUploadResume(resume, `input[name='cResume']`);
    const result = await JobsDOMWait.until(read, { root: document, timeout });
    if (result === `attached`) return true;
    if (result !== `stopped`)
      setMessage(
        result === `failed` ? `resume-upload-failed` : `resume-upload-timeout`,
      );
  } catch {
    if (!context?.isInvalid) setMessage(`resume-upload-failed`);
  }
  return false;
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
// One EEO rule for every ATS; this form's own options decide the wording.
async function breezyFillDisclosures(employment) {
  const eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    {
      name: "race",
      find: `input[id^='race_']`,
      answer: eeo(`race`, employment),
    },
    {
      name: "gender",
      find: `input[id^='gender_']`,
      answer: eeo(`gender`, employment),
    },
    {
      name: "disability",
      find: `input[id^='disability_']`,
      answer: eeo(`disability`, employment),
    },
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
  jobsTrackApplicationOnUnload(
    JobsPlatformConfig.structure.breezy.submit,
    jobTitle,
    jobLink,
    companyLink,
    ``,
    false,
    undefined,
    undefined,
    record,
  );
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
