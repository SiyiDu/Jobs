import {
  historyFields,
  profileFields,
  consentField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsShadowControls } from "../../../src/custom/shadow-controls.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import { jobsWatchSteps } from "../shared/step-watcher.js";
import { fillHistoryEditors } from "../shared/history-editor.js";
import {
  jobsUploadResume,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import { jobsFormatProfileMonth } from "../shared/profile-format.js";
// The SmartRecruiters widgets live in open shadow roots; each is one field
// written through its registered component.
async function smartrecruitersFillApplication(
  profile,
  canProceed = () => true,
  root = document,
) {
  const person = profileFields(profile);
  const personal = await JobsDOMWait.until(
    () => !canProceed() || root.querySelector("oc-personal-information"),
    { root, timeout: 10000 },
  );
  if (!canProceed()) return;
  if (!personal)
    return { hold: "Personal information did not load", manualReview: true };
  const addEntries = (name, entries, bindings) =>
    smartrecruitersAddEntries(name, entries ?? [], bindings, canProceed, root);
  return JobsFormPipeline.sections(
    {
      contact: () => smartrecruitersFillContact(profile),
      experience: () =>
        addEntries(`experience`, profile.jobData, (entry) => {
          const recordFields = historyFields(entry);
          return [
            {
              name: "title",
              find: `[data-test='job-title-autocomplete']`,
              answer: JobsProfileAnswers.literalSpec(
                "known-answer",
                entry.jobTitle,
              ),
            },
            {
              name: "company",
              find: `[data-test='company-autocomplete']`,
              answer: JobsProfileAnswers.literalSpec(
                "known-answer",
                entry.company,
              ),
            },
            {
              name: "location",
              find: `[data-test='location-autocomplete']`,
              answer: JobsProfileAnswers.locationSpec(entry.location),
            },
            recordFields.description(
              `[data-test='experience-description'] spl-textarea`,
            ),
            {
              name: "from",
              find: `[data-test='experience-date-from'] spl-date-field`,
              answer:
                entry.startDate &&
                jobsFormatProfileMonth(entry.startDate, `yyyy-MM-dd`),
            },
            {
              name: "to",
              find: `[data-test='experience-date-to'] spl-date-field`,
              answer: entry.currentlyWorkHere
                ? undefined
                : jobsFormatProfileMonth(entry.endDate, `yyyy-MM-dd`),
            },
            recordFields.current(
              `[data-test='experience-current'] spl-checkbox`,
            ),
          ];
        }),
      education: () =>
        addEntries(`education`, profile.educationData, (entry) => {
          const recordFields = historyFields(entry);
          return [
            recordFields.schoolOption(
              `[data-test='institution-autocomplete']`,
              {
                name: "institution",
              },
            ),
            recordFields.major(`[data-test='education-major'] spl-input`),
            recordFields.degree(`[data-test='education-degree'] spl-input`),
            {
              name: "from",
              find: `[data-test='education-date-from'] spl-date-field`,
              answer:
                entry.startDate &&
                jobsFormatProfileMonth(entry.startDate, `yyyy-MM-dd`),
            },
            {
              name: "to",
              find: `[data-test='education-date-to'] spl-date-field`,
              answer: jobsFormatProfileMonth(
                educationHistory(entry).attendanceEnd,
                `yyyy-MM-dd`,
              ),
            },
            {
              name: "current",
              find: `[data-test='education-current'] spl-checkbox`,
              checked: educationHistory(entry).attending,
            },
          ];
        }),
      websites: () =>
        JobsFormPipeline.bind([
          person.linkedin(`#linkedin-input`),
          person.twitter(`#twitter-input`),
          person.website(`#website-input`),
        ]),
      resume: async () => {
        const find = () => root.querySelector(`[data-test="resume-upload"]`);
        const host = find();
        if (
          !profile.resumeData?.resumeBase64 ||
          !host?.shadowRoot ||
          !JobsPageActions.live(canProceed)
        )
          return;
        const state = (node) =>
          JobsShadowControls.resumeState(node, profile.resumeData.fileName);
        const review = {
          hold: "Review the resume attachment",
          manualReview: true,
        };
        const existing = state(host);
        if (existing === "mismatch") return review;
        if (existing === "saved") return;
        if (!existing)
          jobsUploadResume(
            profile.resumeData,
            `input[type="file"]`,
            false,
            host.shadowRoot,
          );
        const result = await JobsDOMWait.until(
          () => {
            if (!JobsPageActions.live(canProceed)) return "stopped";
            const current = find();
            const field = current && JobsShadowControls.describe(current);
            if (field?.invalid) return "failed";
            return field?.value ? state(current) : null;
          },
          { timeout: 15000 },
        );
        if (result === "mismatch") return review;
        if (result === "failed") return { hold: "Resume upload failed" };
        if (result !== "saved") return { hold: "Resume upload not confirmed" };
      },
    },
    canProceed,
  );
}
async function smartrecruitersFillContact(profile) {
  const person = profileFields(profile);
  await JobsFormPipeline.bind([
    person.firstName(`#first-name-input`),
    person.lastName(`#last-name-input`),
    person.email(`#email-input`),
    person.email(`#confirm-email-input`, { name: "confirm-email" }),
    {
      name: "location",
      find: `[data-test='personal-info-location'] spl-autocomplete`,
      // Companies configure this one control as a city or a postal-code
      // search; its label names which the catalog searches.
      answer: (node) =>
        /\b(?:postal|zip)\b/i.test(node.getAttribute("label") || "")
          ? JobsProfileAnswers.postalPlaceSpec(profile.addressData)
          : JobsProfileAnswers.locationSpec(profile.addressData),
    },
    person.phone(`spl-phone-field`),
  ]);
}
// The end date or the "current" switch can reset an earlier date. Read
// both back from the same editor immediately before saving the entry.
async function smartrecruitersAddEntries(
  name,
  entries,
  bindings,
  canProceed = () => true,
  root = document,
) {
  const form = `oc-${name}-entry [data-test='${name}-edit-form']`;
  return fillHistoryEditors({
    name,
    entries,
    bindings,
    root,
    canProceed,
    cards: () => root.querySelectorAll(`oc-${name}-entry`),
    add: () =>
      root.querySelector(`[data-test='${name}'] [data-test='add-${name}']`),
    editor: () => root.querySelector(form),
    save: (open) => open.querySelector(`[data-test='${name}-save']`),
    validate(field, node) {
      if (["from", "to"].includes(field.name) && field.answer)
        return !!node && JobsShadowControls.dateMatches(node, field.answer);
    },
  });
}
// Each SmartRecruiters step runs as one page pipeline: declared Profile
// facts and history on the first, then the rules (the screening questions),
// AI for remaining required answers, review and navigation.
async function smartrecruitersRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const structure = JobsPlatformConfig.structure.smartrecruiters;
  const entryUrl = performance.getEntriesByType?.("navigation")[0]?.name;
  const enteredScreening =
    !!entryUrl &&
    JobsJobMatch.same(entryUrl, location.href) &&
    /\/screening\/?$/.test(new URL(entryUrl).pathname);
  let initialSeen = false,
    recoveryAttempted = false;
  jobsWatchSteps(
    "smartrecruiters",
    async (root, current) => {
      const initial = root.matches(structure.root);
      // A document loaded directly on screening loses Oneclick's first-page
      // model. Attaching after an in-document Next is not that failure: the
      // navigation entry still names the page the document actually loaded.
      if (!initial && !initialSeen && enteredScreening) {
        if (
          navigationAction(autofillSettings, "next") !== "next" ||
          recoveryAttempted
        ) {
          setMessage("restore-previous");
          return;
        }
        setMessage("restoring-previous");
        const back = await JobsDOMWait.until(
          () => {
            if (!current()) return true;
            const nodes = [...root.querySelectorAll(structure.back)];
            return nodes.length === 1 && nodes[0];
          },
          { root, signal: context?.signal, timeout: 10000 },
        );
        if (!current()) return;
        recoveryAttempted = true;
        if (!(back instanceof HTMLElement) || !JobsPageActions.click(back))
          setMessage("restore-previous");
        return;
      }
      initialSeen ||= initial;
      void jobsReportJobTitle(smartrecruitersReadApplication().jobTitle);
      const profile = await getProfile();
      if (!current()) return;
      await jobsMountManualAnswerControls(context, [
        [
          `//div[contains(@class, 'application--questions')]//textarea`,
          `preceding-sibling::label`,
        ],
      ]);
      await JobsAutomatic.advance({
        root,
        profile,
        setMessage,
        canProceed: current,
        ...jobsFormNavigation("smartrecruiters", root, autofillSettings),
        fill: (canProceed) =>
          initial
            ? smartrecruitersFillApplication(profile, canProceed, root)
            : JobsFormPipeline.bind([
                consentField(
                  "consent",
                  `[data-test='consent-box'] spl-checkbox`,
                ),
              ]),
      });
    },
    context,
    (error) => reportFailure(setMessage, error),
  );
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("smartrecruiters", smartrecruitersReadApplication);
}
function smartrecruitersReadApplication() {
  const logo = /** @type {HTMLImageElement} */ (
      document.querySelector(`img[data-test='topbar-logo']`)
    ),
    url = window.location.href,
    posting = url.match(
      /^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\/company\/([^/]+)\/(?:job|publication)\/([^/]+)/,
    ),
    company = url.match(
      /^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\/company\/([^/]+)/,
    );
  return {
    jobTitle:
      document.querySelector(`p[data-test='topbar-job-title']`)?.textContent ||
      ``,
    jobLink: posting
      ? `https://jobs.smartrecruiters.com/${posting[1]}/${posting[2]}`
      : ``,
    companyLink: company
      ? `https://careers.smartrecruiters.com/${company[1]}`
      : ``,
    companyName: logo?.alt
      ? logo.alt.replace(/\s*Logo\s*$/i, ``).trim()
      : document.title.split(` - `).pop()?.trim() || ``,
  };
}
export {
  smartrecruitersFillApplication,
  smartrecruitersFillContact,
  smartrecruitersAddEntries,
  smartrecruitersRunApplication,
};
