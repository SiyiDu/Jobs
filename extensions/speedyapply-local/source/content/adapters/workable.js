import { profileFields, historyFields } from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { jobsWatchSteps } from "../shared/step-watcher.js";
import { fillHistoryEditors } from "../shared/history-editor.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsTextDateControls } from "../../../src/custom/text-date-controls.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsEnsureResume,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
// Each Workable form runs as one page pipeline: declared Profile facts and
// history sections, then the rules, AI for remaining required answers,
// review and navigation.
async function workableRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const posting = location.pathname;
  let tracking = false;
  jobsWatchSteps(
    "workable",
    async (form, live) => {
      const current = () => live() && location.pathname === posting;
      if (!current()) return;
      const profile = await getProfile();
      if (!current()) return;
      await jobsMountManualAnswerControls(context, [
        [`//form[@data-ui='application-form']//textarea`, `ancestor::label[1]`],
      ]);
      if (!current()) return;
      if (!tracking) {
        tracking = true;
        await workableTrackApplication(
          Boolean(autofillSettings.saveApplications),
        );
      }
      if (!current()) return;
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        canProceed: current,
        ...jobsFormNavigation("workable", form, autofillSettings, "submit"),
        fill: (go) => workableFillApplication(profile, go, form),
      });
    },
    context,
    (error) => reportFailure(setMessage, error),
  );
}
async function workableFillApplication(
  profile,
  canProceed = () => true,
  root = document,
) {
  const person = profileFields(profile);
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const address = profile.addressData;
  await section(`contact`, () =>
    JobsFormPipeline.bind([
      person.firstName(`#firstname`),
      person.lastName(`#lastname`),
      person.email(`#email`),
      person.phone(`[name='phone']`),
      {
        name: "address",
        find: `#address`,
        answer: `${address.line1}${address.line2 ? ` ` + address.line2 : ``} ${address.postalCode} ${address.city}, ${address.state || address.country}`,
      },
    ]),
  );
  // An unsaved optional history editor blocks navigation, not the independent
  // resume picker. Keep the editor hold even when the upload succeeds.
  const history = await workableFillHistory(profile, canProceed, root, section);
  if (profile.resumeData?.resumeBase64 && JobsPageActions.live(canProceed)) {
    const findPicker = () => root.querySelector(`input[data-ui='resume']`);
    const picker = findPicker();
    const pickerScope = picker?.parentElement;
    const attachment = await jobsEnsureResume(
      profile.resumeData,
      picker,
      canProceed,
      (visible) =>
        workableResumeName(findPicker()?.parentElement ?? pickerScope, visible),
    );
    return history || attachment;
  }
  return history;
}
function workableResumeName(scope, visible) {
  // Workable splits the displayed name for truncation. Its preview and delete
  // controls expose the full filename in the same attachment group.
  if (!scope) return null;
  for (const preview of scope.querySelectorAll(
    'a[href][aria-label^="view "]',
  )) {
    if (!visible(preview)) continue;
    const name = preview
      .getAttribute("aria-label")
      .slice("view ".length)
      .trim();
    const group = preview.closest('[role="group"]');
    if (!name || !group || !scope.contains(group)) continue;
    const remove = [
      ...group.querySelectorAll('button[aria-label^="delete "]'),
    ].find(
      (button) =>
        button.getAttribute("aria-label").slice("delete ".length).trim() ===
          name && visible(button),
    );
    if (remove) return name;
  }
  return null;
}
async function workableFillHistory(profile, canProceed, root, section) {
  const education = await section(`education`, () =>
    workableAddEntries(
      `education`,
      profile.educationData,
      (entry) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.school(`#school`),
          recordFields.major(`#field_of_study`, { name: "field-of-study" }),
          recordFields.degree(`#degree`),
          {
            name: "start-date",
            find: `input[name='start_date']`,
            answer: entry.startDate && workableFormatMonth(entry.startDate),
          },
          {
            name: "end-date",
            find: `input[name='end_date']`,
            // Workable caps attendance at this month. A projected graduation
            // is not the end of an ongoing enrollment.
            answer: educationHistory(entry).attendanceEnd?.slice(0, 7),
          },
        ];
      },
      canProceed,
      root,
    ),
  );
  if (education === null || education?.hold)
    return (
      education || { hold: "education entry was not saved", manualReview: true }
    );
  const experience = await section(`experience`, () =>
    workableAddEntries(
      `experience`,
      profile.jobData,
      (entry) => {
        const recordFields = historyFields(entry);
        return [
          recordFields.title(`#title`),
          recordFields.company(`#company`),
          recordFields.location(`#location`),
          recordFields.description(`#summary`, { name: "summary" }),
          {
            name: "start-date",
            find: `input[name='start_date']`,
            answer: entry.startDate && workableFormatMonth(entry.startDate),
          },
          {
            name: "end-date",
            find: `input[name='end_date']`,
            answer: entry.endDate && workableFormatMonth(entry.endDate),
          },
          recordFields.current(`input[name='current']`),
        ];
      },
      canProceed,
      root,
    ),
  );
  if (experience === null || experience?.hold)
    return (
      experience || {
        hold: "experience entry was not saved",
        manualReview: true,
      }
    );
}
// Structure: one inline section per Profile entry, opened with the page's
// add button and closed with its save button.
async function workableAddEntries(
  name,
  entries,
  bindings,
  canProceed = () => true,
  root = document,
) {
  const scope = root.querySelector(`[data-ui='${name}']`);
  if (!scope) return;
  const button = (kind) => scope.querySelector(`button[data-ui='${kind}']`);
  const summaries = () => {
    const cards = scope.querySelectorAll("article,li,[role=listitem]");
    const rows = cards.length
      ? [...cards].filter(
          (row) =>
            ![...cards].some((other) => other !== row && other.contains(row)),
        )
      : [...scope.children].filter(
          (row) =>
            !row.matches("button") &&
            !row.querySelector("button[data-ui=add-section]"),
        );
    return rows;
  };
  return fillHistoryEditors({
    name,
    entries,
    bindings,
    root: scope,
    cards: summaries,
    canProceed: () => canProceed() && root.contains(scope),
    add: () => button("add-section"),
    editor: () => button("save-section"),
    scope: () => scope,
    save: (button) => button,
    validate(field, node) {
      if (!["start-date", "end-date"].includes(field.name) || !field.answer)
        return;
      if (
        field.name === "end-date" &&
        scope.querySelector("input[name=current]:checked")
      )
        return true;
      return (
        !!node &&
        node.getAttribute("aria-invalid") !== "true" &&
        (JobsTextDateControls.facts(node)?.value ?? node.value) === field.answer
      );
    },
    // The last editor's dirty-state notification can outlive its DOM.
    afterSave: () => JobsFormPipeline.quiet(scope, { interval: 300 }),
  });
}
function workableFormatMonth(monthValue) {
  // Keep semantic precision; the native/month widget owns its display format.
  return monthValue;
}
async function workableTrackApplication(record = true) {
  const url = window.location.href,
    jobTitle =
      document.querySelector(`h1[data-ui='job-title']`)?.textContent || ``,
    companyLink =
      /** @type {HTMLAnchorElement} */ (
        document.querySelector(`[data-ui='company-url']`)
      )?.href ||
      url.match(/(https:\/\/apply\.workable\.com\/[^/]+)/)?.[1] ||
      ``,
    companyName =
      /** @type {HTMLImageElement} */ (
        document.querySelector(`[data-ui='header-logo'] img`)
      )?.alt ||
      document.title.split(` - `).pop()?.trim() ||
      ``,
    jobLink =
      url.match(/(https:\/\/apply\.workable\.com\/[^/]+\/j\/[^/]+\/)/)?.[1] ||
      ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("workable", {
    jobTitle,
    jobLink,
    companyLink,
    companyName,
  });
}
export {
  workableRunApplication,
  workableFillApplication,
  workableAddEntries,
  workableFormatMonth,
  workableTrackApplication,
};
