import { fillBoundHistoryRows } from "../shared/history-rows.js";
import { profileFields, historyFields } from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { awaitUpload } from "../../../src/custom/upload-completion.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsFindAllXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import {
  jobsFormatHistoryDate,
  jobsProfileWebsiteEntries,
} from "../shared/profile-format.js";
// The Freshteam form runs as one page pipeline: the resume first (its
// parser prefills the form), declared Profile facts and history, then the
// rules, AI for remaining required answers and review.
async function freshteamRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.freshteam.rootXPath).then(
    async ([form]) => {
      const profile = await getProfile();
      await jobsMountManualAnswerControls(context, [
        [
          `//div[contains(@class, 'form-group')]//textarea`,
          `preceding-sibling::label`,
        ],
      ]);
      await freshteamTrackApplication(
        Boolean(autofillSettings.saveApplications),
      );
      const root =
        form.querySelector(JobsPlatformConfig.structure.freshteam.form) || form;
      await JobsAutomatic.advance({
        root,
        profile,
        setMessage,
        ...jobsFormNavigation("freshteam", root, autofillSettings),
        fill: async (canProceed, captureResumePrefill) => {
          const file = profile.resumeData;
          if (file?.resumeBase64) {
            const input = form.querySelector("input#uploadFile");
            const success = () =>
              form.querySelector("label#uploadValue")?.textContent.trim() ===
              file.fileName;
            const uploaded =
              success() ||
              (input &&
                (await captureResumePrefill(() =>
                  awaitUpload(
                    input,
                    () => jobsUploadResume(file, () => input),
                    { success },
                    { canProceed },
                  ),
                )));
            if (!uploaded || uploaded.hold)
              return {
                hold: "resume_upload_unconfirmed",
                waitForAttachment: true,
              };
          }
          return freshteamFillApplication(profile, canProceed);
        },
      });
    },
  );
}
async function freshteamFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);

  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#applicant_lead_attributes\\[first_name\\]`),
          person.lastName(`#applicant_lead_attributes\\[last_name\\]`),
          person.email(`#applicant_lead_attributes\\[email\\]`),
          person.phone(`#applicant_lead_attributes\\[mobile\\]`, {
            name: "mobile",
          }),
          person.phone(`#applicant_lead_attributes\\[phone\\]`),
        ]),
      websites: () => freshteamFillWebsites(profile.websiteData, canProceed),
      employment: () =>
        freshteamAddEntries(
          `Add Employer`,
          `employer-group`,
          profile.jobData,
          (entry, group) => {
            const recordFields = historyFields(entry);
            const field = (tag, name) =>
              `${group}//${tag}[@name='applicant[lead_attributes][positions_attributes][][${name}]']`;
            return [
              recordFields.title(field(`input`, `title`)),
              recordFields.company(field(`input`, `company`)),
              {
                name: "summary",
                find: field(`textarea`, `summary`),
                answer: entry.description?.substring(0, 255),
              },
              {
                name: "start-date",
                find: field(`input`, `start_date`),
                answer:
                  entry.startDate &&
                  jobsFormatHistoryDate(entry.startDate, `MMMM dd, yyyy`),
              },
              {
                name: "end-date",
                find: field(`input`, `end_date`),
                answer: entry.currentlyWorkHere
                  ? undefined
                  : jobsFormatHistoryDate(entry.endDate, `MMMM dd, yyyy`),
              },
              recordFields.current(field(`input`, `is_current`)),
            ];
          },
          canProceed,
        ),
      education: () =>
        freshteamAddEntries(
          `Add Education`,
          `education-group`,
          profile.educationData,
          (entry, group) => {
            const recordFields = historyFields(entry);
            const { attending, attendanceEnd } = educationHistory(entry);
            const field = (name) =>
              `${group}//input[@name='applicant[lead_attributes][qualifications_attributes][][${name}]']`;
            return [
              recordFields.degree(field(`degree`)),
              recordFields.major(field(`field_of_study`), {
                name: "field-of-study",
              }),
              recordFields.school(field(`school_name`)),
              {
                name: "start-date",
                find: field(`start_date`),
                answer:
                  entry.startDate &&
                  jobsFormatHistoryDate(entry.startDate, `MMMM dd, yyyy`),
              },
              {
                name: "end-date",
                find: field(`end_date`),
                answer: jobsFormatHistoryDate(attendanceEnd, `MMMM dd, yyyy`),
              },
              {
                name: "current",
                find: field(`is_current`),
                checked: attending,
              },
              recordFields.gpa(field(`grade`), { name: "grade" }),
            ];
          },
          canProceed,
        ),
    },
    canProceed,
  );
}
// Structure: one link row per website; the first exists, the others are added.
async function freshteamFillWebsites(websites, canProceed = () => true) {
  if (document.querySelector(`.link-group`) === null) return;
  const links = jobsProfileWebsiteEntries(websites),
    input = (index) =>
      `(//input[@name='applicant[lead_attributes][profile_links][][url]'])[${index + 1}]`;
  for (
    let index = 0;
    index < links.length && JobsPageActions.live(canProceed);
    index++
  ) {
    if (!jobsFindXPath(input(index))) {
      jobsClick(`.link-group button.add`);
      if (
        !(await JobsDOMWait.until(() => jobsFindXPath(input(index)), {
          timeout: 5000,
        }))
      )
        break;
    }
    await JobsFormPipeline.bind([
      {
        name: `website-${index}`,
        find: input(index),
        answer: links[index].url,
      },
    ]);
  }
}
// Structure: one history group per Profile entry, added with the page's button.
async function freshteamAddEntries(
  button,
  group,
  entries,
  bindings,
  canProceed = () => true,
) {
  const add = `//button[contains(text(), '${button}')]`;
  const path = `//div[contains(@class, '${group}')]`;
  const rows = () => jobsFindAllXPath(path);
  if (!jobsFindXPath(add) && !rows().length) return;
  return fillBoundHistoryRows({
    entries,
    rows,
    canProceed,
    add: () => JobsPageActions.click(jobsFindXPath(add)),
    bindings: (entry, index) =>
      bindings(entry, `(${path})[${index + 1}]`, index),
  });
}
async function freshteamTrackApplication(record = true) {
  const jobTitle = document.querySelector(`h1.brand-color`)?.textContent || ``,
    jobLink = window.location.href,
    companyLink =
      jobLink.match(/(https:\/\/[^.]+\.freshteam\.com\/jobs)/)?.[1] || ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("freshteam", {
    jobTitle,
    jobLink,
    companyLink,
  });
}
export {
  freshteamRunApplication,
  freshteamFillApplication,
  freshteamFillWebsites,
  freshteamAddEntries,
  freshteamTrackApplication,
};
