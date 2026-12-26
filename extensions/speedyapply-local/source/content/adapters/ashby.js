import { profileFields, disclosureFields } from "../shared/profile-fields.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsPageSession } from "../../../src/custom/control-content.js";
import { jobsWatchSteps, bindApplication } from "../shared/step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { rememberAshbyForm } from "../../../src/custom/receipt-evidence.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsFindXPath, jobsUploadResume } from "../shared/dom-controls.js";
function ashbyRunApplication(options) {
  const runForm = bindApplication(options);
  const { setMessage, autofillSettings, ctx } = options;
  const page = JobsPlatformConfig.structure.ashby;
  JobsPageSession?.setAutofill(() => {
    const root = document.querySelector(page.root);
    if (root)
      return runForm(root, ({ advance }) =>
        advance({
          action: "fill",
          retry: true,
          fill: ashbyFillApplication,
        }),
      );
  });
  jobsWatchSteps(
    "ashby",
    (root, live) =>
      runForm(
        root,
        ({ advance }) => {
          ashbyTrackApplication();
          return advance({
            ...navigationStep(autofillSettings, "submit"),
            selector: page.submit,
            fill: ashbyFillApplication,
            manualControls: [
              [
                `//div[@aria-labelledby='job-application-form']//div[contains(@class, 'ashby-application-form-section-container')]//textarea`,
                `preceding-sibling::label`,
              ],
            ],
          });
        },
        { live, settle: true },
      ),
    ctx,
    (error) => reportFailure(setMessage, error),
    {
      onAbsent: () => setMessage(null),
      findRoot: () =>
        document
          .querySelector(
            page.root + ' [class*="ashby-application-form-section-container"]',
          )
          ?.closest(page.root) || null,
    },
  );
}
async function ashbyFillApplication(profile, canProceed = () => true) {
  const { nameData, contactData, websiteData } = profile;
  const person = profileFields({
    nameData,
    contactData,
    websiteData: websiteData ?? {},
  });

  const label = (keyword) =>
    `//label[contains(${jobsLowercaseXPath(`text()`)},'${keyword}')]`;
  const link = (keyword) =>
    jobsFindXPath(
      `${label(keyword)}/following-sibling::input | ${label(keyword)}/following-sibling::*//input`,
    );

  return JobsFormPipeline.sections(
    {
      contact: () =>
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
      // Location captions can ask for a country or a preferred workplace. The
      // shared answer stage reads the complete question and description.
      disclosures: () => ashbyFillDisclosures(profile, canProceed),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(profile.resumeData, `#_systemfield_resume`),
    },
    canProceed,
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
