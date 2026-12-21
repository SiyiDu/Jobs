import {
  profileFields,
  consentField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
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
async function breezyRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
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
        const done = await JobsAutomatic.advance({
          root,
          profile,
          ...jobsFormNavigation("breezy", root, autofillSettings),
          setMessage,
          canProceed: () => !context?.isInvalid,
          fill,
        });
        fill = undefined;
        if (!done || JobsAutomatic.state(root)?.navigation !== "next") return;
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
  const person = profileFields(profile);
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
    consentField("gdpr-agreement", `input[name='gdprAgreement']`),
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
        result === `failed`
          ? `resume-upload-failed`
          : `resume-save-unconfirmed`,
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
