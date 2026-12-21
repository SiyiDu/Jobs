import { profileFields, disclosureFields } from "../shared/profile-fields.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsPageSession } from "../../../src/custom/control-content.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsAshbyControls } from "../../../src/custom/ashby-controls.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { rememberAshbyForm } from "../../../src/custom/receipt-evidence.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import { jobsFindXPath, jobsUploadResume } from "../shared/dom-controls.js";
async function ashbyRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  JobsPageSession?.setAutofill(async () => {
    const root = document.querySelector(
        JobsPlatformConfig.structure.ashby.root,
      ),
      profile = await getProfile();
    return JobsAutomatic.advance({
      root,
      profile,
      action: "fill",
      retry: true,
      setMessage,
      fill: (current) => ashbyFillApplication(profile, current),
    });
  });
  // Each Ashby form runs as one page pipeline: declared Profile facts and
  // the questions by rule, then AI for remaining required answers, review
  // and navigation. Filling starts once the form's fields stop changing.
  JobsAshbyControls.watch(
    `//*[@aria-labelledby='job-application-form']//*[contains(@class, 'ashby-application-form-section-container')]`,
    async (jobsLife) => {
      await JobsFormPipeline.settled(jobsLife.root, {
        canProceed: () => jobsLife.current(),
      });
      const profile = await getProfile();
      jobsLife.assertCurrent();
      await jobsMountManualAnswerControls(context, [
        [
          `//div[@aria-labelledby='job-application-form']//div[contains(@class, 'ashby-application-form-section-container')]//textarea`,
          `preceding-sibling::label`,
        ],
      ]);
      ashbyTrackApplication();
      await JobsAutomatic.advance({
        root: jobsLife.root,
        profile,
        canProceed: () => jobsLife.current(),
        setMessage,
        ...navigationStep(autofillSettings, "submit"),
        selector: JobsPlatformConfig.structure.ashby.submit,
        fill: (current) => ashbyFillApplication(profile, current),
      });
    },
    () => setMessage(null),
    context,
    (error) => reportFailure(setMessage, error),
  );
}
async function ashbyFillApplication(profile, canProceed = () => true) {
  const { nameData, contactData, websiteData } = profile;
  const person = profileFields({
    nameData,
    contactData,
    websiteData: websiteData ?? {},
  });
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const label = (keyword) =>
    `//label[contains(${jobsLowercaseXPath(`text()`)},'${keyword}')]`;
  const link = (keyword) =>
    jobsFindXPath(
      `${label(keyword)}/following-sibling::input | ${label(keyword)}/following-sibling::*//input`,
    );
  await section(`contact`, () =>
    JobsFormPipeline.bind(
      [
        person.fullName(() =>
          document.querySelector(`#_systemfield_name:not([disabled])`),
        ),
        person.email(() => document.querySelector(`#_systemfield_email`)),
        person.phone(() => document.querySelector(`[type='tel']`)),
        person.linkedin(() => link(`linkedin`)),
        person.github(() => link(`github`)),
      ],
      { canProceed },
    ),
  );
  // Location captions can ask for a country or a preferred workplace. The
  // shared answer stage reads the complete question and description.
  await section(`disclosures`, () => ashbyFillDisclosures(profile, canProceed));
  return section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      jobsUploadResume(profile.resumeData, `#_systemfield_resume`),
  );
}
// Veteran status goes through the shared question entrance, which tells
// ordinary from protected veteran status by the question's own options.
async function ashbyFillDisclosures(profile, canProceed = () => true) {
  const disclose = disclosureFields(profile.employmentData);
  const control = (field) =>
    jobsFindXPath(
      `//label[contains(@for,'_systemfield_eeoc_${field}')]/preceding-sibling::span//input`,
    );
  await JobsFormPipeline.bind(
    [
      disclose("gender", () => control(`gender`)),
      disclose("race", () => control(`race`)),
      disclose("disability", () => control(`disability_status`)),
    ],
    { canProceed },
  );
}
function ashbyTrackApplication() {
  void jobsReportJobTitle(rememberAshbyForm(document));
}

export {
  ashbyRunApplication,
  ashbyFillApplication,
  ashbyFillDisclosures,
  ashbyTrackApplication,
};
