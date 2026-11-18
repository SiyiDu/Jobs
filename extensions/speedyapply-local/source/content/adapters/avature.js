import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsFillAccount,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
import {
  jobsFormatHistoryDate,
  jobsFormatProfileDate,
  jobsFormatToday,
} from "../shared/profile-format.js";

// Tenant schema IDs are not portable. Labels identify fields inside one dataset
// row; the shared pipeline still owns their answers, options and writes.
function avatureField(root, label) {
  const normalize = (value) =>
    String(value || "")
      .replace(/\s*\*\s*$/, "")
      .trim()
      .toLowerCase();
  const fields = [...root.querySelectorAll(".fieldSpec")].filter(
    (field) =>
      !field.closest(".datasetField__row--sample") &&
      normalize(field.querySelector(".WizardFieldLabel")?.textContent) ===
        normalize(label),
  );
  if (fields.length !== 1) return null;
  return (
    fields[0].querySelector(
      ".tox-edit-area iframe,.select2-selection[role=combobox]",
    ) || fields[0].querySelector("input,select,textarea")
  );
}
async function avatureFillRecords(
  root,
  entries,
  labels,
  identityLabels,
  bindings,
  canProceed,
  removeEmpty = false,
) {
  const config = JobsPlatformConfig.structure.avature;
  const reader = JobsControlFields.create(root.ownerDocument, () => root);
  for (const dataset of root.querySelectorAll(config.records)) {
    if (!reader.visible(dataset)) continue;
    const rows = () => [...dataset.querySelectorAll(config.row)];
    const first = rows()[0];
    if (!first || !labels.every((label) => avatureField(first, label)))
      continue;
    if (!entries.length && removeEmpty) {
      for (const row of rows()) {
        if (!JobsPageActions.live(canProceed)) return;
        const fields = JobsControlFields.create(
          root.ownerDocument,
          () => row,
        ).scan();
        const remove = row.querySelector(config.remove);
        if (
          remove &&
          fields.length &&
          fields.every((field) => !field.public.filled)
        ) {
          JobsPageActions.click(remove);
          await JobsDOMWait.until(
            () => !JobsPageActions.live(canProceed) || !row.isConnected,
            { root: dataset, timeout: 2000 },
          );
        }
      }
    }
    const result = await fillHistoryRows({
      entries,
      rows,
      root: dataset,
      canProceed,
      bindings,
      identity: (row) =>
        Object.fromEntries(
          Object.entries(identityLabels).map(([key, label]) => [
            key,
            avatureField(row, label)?.value,
          ]),
        ),
      occupied: (row) =>
        JobsControlFields.create(root.ownerDocument, () => row)
          .scan()
          .some(
            (field) =>
              field.public.filled &&
              field.node !== avatureField(row, "Is current position?"),
          ),
      add: () => JobsPageActions.click(dataset.querySelector(config.add)),
    });
    if (result?.hold) return result;
  }
}
async function avatureFillApplication(profile, root, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const employment = await section("employment", () =>
    avatureFillRecords(
      root,
      profile.jobData || [],
      ["Company", "Position title"],
      { company: "Company", jobTitle: "Position title" },
      (entry, row) => {
        const field = (name, label, answer) => ({
          name,
          find: () => avatureField(row, label),
          answer,
        });
        return [
          field("company", "Company", entry.company),
          field("title", "Position title", entry.jobTitle),
          {
            ...field(
              "current",
              "Is current position?",
              typeof entry.currentlyWorkHere === "boolean"
                ? {
                    ...JobsProfileAnswers.knownSpec(
                      "Is current position?",
                      entry.currentlyWorkHere ? "Yes" : "No",
                    ),
                    replaceDefault: () => true,
                  }
                : null,
            ),
            after: () => JobsFormPipeline.settled(row, { canProceed }),
          },
          field(
            "start",
            "Start date",
            jobsFormatHistoryDate(entry.startDate, "yyyy-MM"),
          ),
          field(
            "end",
            "End date",
            entry.currentlyWorkHere
              ? undefined
              : jobsFormatHistoryDate(entry.endDate, "yyyy-MM"),
          ),
          field("responsibilities", "Responsibilities", entry.description),
        ];
      },
      canProceed,
    ),
  );
  const today = jobsFormatToday("yyyy-MM-dd");
  const education = await section("education", () =>
    avatureFillRecords(
      root,
      // A Year Received record asks for awarded qualifications, not an expected date.
      (profile.educationData || []).filter((entry) => {
        const awarded = jobsFormatProfileDate(
          entry.graduationDate,
          "yyyy-MM-dd",
        );
        return !entry.currentlyAttending && awarded && awarded <= today;
      }),
      ["Type of degree", "University", "Year Received"],
      { school: "University", fieldOfStudy: "Field of Study" },
      (entry, row) => [
        {
          name: "degree",
          find: () => avatureField(row, "Type of degree"),
          answer: JobsProfileAnswers.degreeSpec(
            entry.degree,
            entry.fieldOfStudy,
          ),
        },
        {
          name: "field-of-study",
          find: () => avatureField(row, "Field of Study"),
          answer: entry.fieldOfStudy,
        },
        {
          name: "school",
          find: () => avatureField(row, "University"),
          answer: entry.school,
        },
        {
          name: "year",
          find: () => avatureField(row, "Year Received"),
          answer: jobsFormatHistoryDate(entry.graduationDate, "yyyy"),
        },
      ],
      canProceed,
      !!profile.educationData?.length &&
        profile.educationData.every((entry) => {
          const end = entry.graduationDate || entry.endDate;
          return (
            entry.currentlyAttending ||
            (end?.length === 7
              ? end > today.slice(0, 7)
              : jobsFormatProfileDate(end, "yyyy-MM-dd") > today)
          );
        }),
    ),
  );
  return employment || education;
}
async function avatureRunApplication({
  getProfile,
  setMessage,
  accountSettings = { accountPassword: "" },
  autofillSettings = { autoClickNextPage: false },
}) {
  const [root] = await jobsWaitForCssNodes(
    JobsPlatformConfig.structure.avature.root,
  );
  if (!root) return;
  void jobsReportJobTitle(
    document.querySelector(".banner__text__title")?.textContent || "",
  );
  const profile = await getProfile();
  const registering = !!root.querySelector(
    'input[type="password"][autocomplete="new-password"]',
  );
  const next = JobsPlatformConfig.navigation(document, "avature", "next");
  await JobsAutomatic.advance({
    root,
    profile,
    setMessage,
    action:
      !registering && next && autofillSettings.autoClickNextPage
        ? "next"
        : "fill",
    stopBefore: "next",
    target: next,
    fill: async (canProceed) => {
      if (registering)
        await jobsFillAccount(
          [
            ...root.querySelectorAll(
              'input[type="password"][autocomplete="new-password"]',
            ),
          ].map((node) => ({
            find: () => node,
            value: accountSettings.accountPassword,
          })),
          { canProceed },
        );
      return avatureFillApplication(profile, root, canProceed);
    },
  });
}
export {
  avatureRunApplication,
  avatureFillApplication,
  avatureFillRecords,
  avatureField,
};
