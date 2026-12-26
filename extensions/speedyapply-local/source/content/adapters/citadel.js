import { runSinglePage } from "../shared/single-page.js";
import { historyFields, profileFields } from "../shared/profile-fields.js";
import { fillBoundHistoryRows } from "../shared/history-rows.js";
import { jobsEnsureResume } from "../shared/dom-controls.js";
import { jobsStepControl } from "../shared/step-control.js";
import { manualSubmitSettings } from "../../../src/custom/autofill-settings.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { calendarDate } from "../../../src/custom/calendar-date.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { platformStructure } from "../../../src/custom/platform-structure.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsSubmissionGuard } from "../../../src/custom/submission-guard.js";

const { root: formSelector } = platformStructure.citadel;

// The button contains a second, animated copy of its label.
export function isCitadelStartButton(button) {
  return (
    button
      .querySelector("[data-btn-site-label-default]")
      ?.textContent.trim() === "Start Application"
  );
}

export function citadelRunApplication(options) {
  return runSinglePage(
    {
      ...options,
      // The form has a site-managed Turnstile step. Leave the final press
      // with the user and observe it through the usual submission guard.
      autofillSettings: manualSubmitSettings(options.autofillSettings),
    },
    {
      manualControls: [],
      track: () => {
        JobsSubmissionGuard?.trackManualSubmit(
          document.querySelector(formSelector),
          /^(?:Submit Application\s*)+$/,
        );
      },
      fill: citadelFillApplication,
    },
  );
}

export async function citadelFillApplication(profile, canProceed) {
  const form = document.querySelector(formSelector);
  if (!form || !canProceed()) return;
  const find = (selector) => () => form.querySelector(selector);
  const person = profileFields(profile);
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind(
          [
            person.firstName(find('input[name="firstName"]')),
            person.lastName(find('input[name="lastName"]')),
            person.preferredName(find('input[name="preferredName"]')),
            person.email(find('input[name="email"]')),
            person.phone(find('input[name="phones"]')),
          ],
          { canProceed },
        ),
      resume: () => {
        const resumePickers = [
          ...form.querySelectorAll(
            '[data-form-field]:has([data-form-field-attachment-trigger]) > input[type="file"]',
          ),
        ].filter(
          (input) =>
            input instanceof HTMLInputElement &&
            [...input.labels].some((label) =>
              /\bresume\b|résumé/i.test(label.textContent),
            ),
        );
        return jobsEnsureResume(
          profile.resumeData,
          resumePickers.length === 1 ? resumePickers[0] : null,
          canProceed,
        );
      },
      education: () =>
        citadelEducation(form, profile.educationData, canProceed),
    },
    canProceed,
  );
}

function citadelEducation(form, entries, canProceed) {
  const rows = () =>
    [...form.querySelectorAll('input[name^="education."][name$=".school"]')]
      .map((school) => {
        const match = school
          .getAttribute("name")
          .match(/^education\.(\d+)\.school$/);
        return (
          match &&
          school.closest(`div:has(input[name="education.${match[1]}.to"])`)
        );
      })
      .filter((row) => row && form.contains(row));
  return fillBoundHistoryRows({
    entries,
    rows,
    root: form,
    canProceed,
    add: () => {
      const button = jobsStepControl(
        {
          find: 'button[type="button"][data-button]',
          match: (node) =>
            node
              .querySelector("[data-btn-site-label-default]")
              ?.textContent.trim() === "Add Education",
        },
        form,
        true,
      );
      return button && JobsPageActions.click(button);
    },
    bindings(entry, index, row) {
      const education = historyFields(entry);
      const input = (field) => () =>
        row.querySelector(`input[name="education.${index}.${field}"]`);
      const menu = (field) => () =>
        row.querySelector(`button#${field}-${index}`);
      const facts = { educationData: [entry] };
      const gpa = JobsProfileAnswers.resolve("GPA", facts, {
        questionType: "gpa",
      });
      const scale = JobsProfileAnswers.resolve("GPA Scale", facts, {
        questionType: "gpa_scale",
      });
      return [
        education.schoolOption(input("school")),
        education.degreeOption(menu("degreeType"), { historyKey: undefined }),
        education.majorOption(menu("degreeMajor")),
        { name: "gpa", find: input("gpaValue"), answer: gpa?.answer },
        {
          name: "gpa-scale",
          find: menu("gpaScale"),
          answer: JobsProfileAnswers.answerSpec(scale),
        },
        education.startDate(input("from"), {
          answer: calendarDate(entry.startDate)?.iso,
        }),
        education.endDate(input("to"), {
          answer:
            calendarDate(entry.graduationDate)?.iso ||
            calendarDate(entry.endDate)?.iso,
        }),
      ];
    },
  });
}
