import { fillHistoryEditors } from "../shared/history-editor.js";
import {
  profileFields,
  addressFields,
  historyFields,
  skillsField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsClick,
  jobsFormNavigation,
  jobsUploadResume,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
// Each Seek step runs as one page pipeline: declared Profile facts, history
// drawers and skills, then the rules, AI for remaining required answers,
// review and navigation. The last step submits from the review page.
async function seekRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
}) {
  const current = (name) =>
    `//ol//li//button[@tabindex='0' and @aria-current='step' and contains(., '${name}')]`;
  const step = (name, fill, last = false) =>
    jobsWaitForXPathNodes(current(name)).then(async () => {
      // The step's form is the page's application root.
      const profile = await getProfile();
      await JobsFormPipeline.settled(pageFacts.root() || document.body);
      await JobsAutomatic.advance({
        profile,
        setMessage,
        ...jobsFormNavigation(
          "seek",
          pageFacts.root(),
          autofillSettings,
          last ? "submit" : "next",
        ),
        review: last,
        fill: fill && ((canProceed) => fill(profile, canProceed)),
      });
    });
  step(`document`, seekFillDocumentsPage);
  step(`question`, null);
  step(`SEEK`, seekFillProfilePage);
  step(`submit`, null, true);
  jobsWaitForXPathNodes(current(`submit`)).then(() =>
    seekTrackApplication(Boolean(autofillSettings.saveApplications)),
  );
}
async function seekFillDocumentsPage(profile) {
  const person = profileFields(profile);
  const answers = JobsProfileAnswers;
  // Personal details open as an editable panel only when Seek lacks them.
  const save = document.querySelector(
    `button[data-testid='save-personal-details']`,
  );
  if (save) {
    await JobsFormPipeline.bind([
      person.firstName(`input#firstName`),
      person.lastName(`input#lastName`),
      addressFields(profile.addressData).location(
        `input[data-automation="current-location2"]`,
      ),
      person.phoneCountry(`select#countryCallingCode`, {
        name: "calling-code",
      }),
      person.phone(`input#phoneNumber`),
    ]);
    jobsClick(`button[data-testid='save-personal-details']`);
  }
  // A resume Seek already stores is chosen by its file name; otherwise upload it.
  const documents = /** @type {HTMLSelectElement} */ (
      document.querySelector(`select[data-testid="select-input"]`)
    ),
    fileName = profile.resumeData?.fileName;
  if (
    documents &&
    [...documents.options].some((option) => option.text.trim() === fileName)
  )
    await JobsFormPipeline.bind([
      {
        name: "resume",
        find: () => documents,
        answer: answers.literalSpec("known-answer", fileName),
      },
    ]);
  else if (profile.resumeData?.resumeBase64)
    jobsUploadResume(profile.resumeData, `input#resume-fileFile`);
  await JobsFormPipeline.bind([
    {
      name: "cover-letter-none",
      find: `input[data-testid='coverLetter-method-none']`,
      checked: true,
    },
  ]);
}
async function seekFillProfilePage(profile, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  await section(`employment`, () =>
    seekFillEmploymentHistory(profile.jobData, canProceed),
  );
  await section(`education`, () =>
    seekFillEducationHistory(profile.educationData, canProceed),
  );
  await section(`skills`, () => seekFillSkills(profile.skillsData));
}
// Never open an existing drawer by position. Reserve matching cards and
// leave incomplete/ambiguous summaries for the applicant.
async function seekEditInDrawer(name, entries, canProceed, bindings) {
  if (!entries?.length) return;
  const work = name === "experience";
  const section = work ? "career-history" : "education";
  const find = (key) => document.querySelector(`[data-automation='${key}']`);
  const list = await JobsDOMWait.until(
    () => !canProceed() || find(section + "-section"),
    { timeout: 5000 },
  );
  if (!list || !canProceed()) return;
  return fillHistoryEditors({
    name,
    entries,
    bindings,
    root: document,
    canProceed: () => canProceed() && list.isConnected,
    cards: () =>
      list.querySelectorAll(
        `[data-automation='${work ? "read-role" : "read-qualification"}']`,
      ),
    add: () => find(work ? "add-role" : "add-education"),
    editor: () => find(section + "-form-drawer"),
    save: (panel) =>
      panel.querySelector(`[data-automation='${section}-save-button']`),
  });
}
async function seekFillEmploymentHistory(
  employmentEntries,
  canProceed = () => true,
) {
  const date = JobsProfileAnswers.datePartSpec;
  return seekEditInDrawer(
    "experience",
    employmentEntries,
    canProceed,
    (entry) => {
      const recordFields = historyFields(entry);
      return [
        recordFields.title(`input[data-automation='role-title']`),
        recordFields.company(`input[data-automation='company-name']`),
        {
          name: "start-month",
          find: `select#from-month`,
          answer: date(entry.startDate, "month"),
        },
        {
          name: "start-year",
          find: `select#from-year`,
          answer: date(entry.startDate, "year"),
        },
        {
          name: "end-month",
          find: `select#to-month`,
          answer: entry.endDate && date(entry.endDate, "month"),
        },
        {
          name: "end-year",
          find: `select#to-year`,
          answer: entry.endDate && date(entry.endDate, "year"),
        },
        {
          name: "still-in-role",
          find: `input#stillInRole`,
          checked:
            !entry.endDate && entry.currentlyWorkHere === true
              ? true
              : undefined,
        },
        recordFields.description(
          `textarea[data-automation='career-history-achievements']`,
          { name: "achievements" },
        ),
      ];
    },
  );
}
async function seekFillEducationHistory(
  educationEntries,
  canProceed = () => true,
) {
  const date = JobsProfileAnswers.datePartSpec;
  return seekEditInDrawer(
    "education",
    educationEntries,
    canProceed,
    (entry) => {
      const recordFields = historyFields(entry);
      const { graduated, end } = educationHistory(entry);
      return [
        recordFields.major(`input[data-automation='qualification']`, {
          name: "qualification",
        }),
        recordFields.school(`input[data-automation='institute']`, {
          name: "institute",
        }),
        {
          name: "completed",
          find: `input#completed`,
          checked: graduated,
        },
        {
          name: "completion-month",
          find: `select#completionDate-month`,
          answer: graduated === false && end ? date(end, "month") : undefined,
        },
        {
          name: "completion-year",
          find:
            graduated === false
              ? `select#completionDate-year`
              : `select#completionDate`,
          answer:
            graduated !== undefined && end ? date(end, "year") : undefined,
        },
      ];
    },
  );
}
// Skills are free-text tags added in their own drawer.
async function seekFillSkills(skills) {
  if (!skills?.length) return;
  await JobsDOMWait.until(
    () => document.querySelector(`[data-automation="skill-section"]`),
    { timeout: 5000 },
  );
  jobsClick(`[data-testid="add-skills"]`);
  const drawer = await JobsDOMWait.until(
    () => document.querySelector(`[data-automation="skills-form-drawer"]`),
    { timeout: 5000 },
  );
  if (!drawer) return;
  const [added] = await JobsFormPipeline.bind([
    skillsField(() => drawer, skills),
  ]);
  jobsClick(
    added
      ? `[data-automation="skills-save-button"]`
      : `button[aria-label="Close"]`,
  );
  await JobsDOMWait.until(() => !drawer.isConnected, { timeout: 5000 });
}
async function seekTrackApplication(record = true) {
  const jobTitle = document.querySelector(`h1`)?.textContent || ``,
    jobLink =
      window.location.href.match(
        /^(https:\/\/www\.seek\.com\.au\/job\/\d+)(?:\/apply.*)?$/,
      )?.[1] || ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("seek", {
    jobTitle,
    jobLink,
  });
}

export {
  seekRunApplication,
  seekFillDocumentsPage,
  seekFillProfilePage,
  seekEditInDrawer,
  seekFillEmploymentHistory,
  seekFillEducationHistory,
  seekFillSkills,
  seekTrackApplication,
};
