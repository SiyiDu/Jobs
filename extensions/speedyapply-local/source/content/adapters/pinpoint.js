import {
  confirmResume,
  resumePending,
} from "../../../src/custom/upload-completion.js";
import {
  profileFields,
  addressFields,
  consentField,
  disclosureFields,
} from "../shared/profile-fields.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  pinpointPosting,
  pinpointCvSelector,
  pinpointAttached,
} from "../../../src/custom/pinpoint-site.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodesWithRetry,
  jobsWatchXPathPresence,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
// The Pinpoint form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the other questions), AI
// for remaining required answers and review.
async function pinpointRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  if (autofillSettings.saveApplications)
    jobsTrackSubmitAttempt(
      JobsPlatformConfig.structure.pinpoint.steps.controls,
      (button) => {
        if (
          context.isInvalid ||
          JobsPlatformConfig.navigation(document, "pinpoint", "submit") !==
            button
        )
          return null;
        const application = pinpointReadApplication();
        return application.jobLink ? application : null;
      },
      context.signal,
    );
  jobsWatchXPathPresence(
    JobsPlatformConfig.structure.pinpoint.rootXPath,
    async (form) => {
      void jobsReportJobTitle(pinpointReadApplication().jobTitle);
      const profile = await getProfile();
      // The questions block mounts behind a suspense fallback.
      await jobsWaitForXPathNodesWithRetry(
        `//fieldset[@id='application-fieldset-questions'][not(.//div[contains(@class, 'react-suspense-fallback')])]`,
      );
      await jobsMountManualAnswerControls(context, [
        [`//textarea[@id='personal-summary']`, `preceding-sibling::label`],
        [
          `//fieldset[@id='application-fieldset-questions']//textarea`,
          `../../../../label`,
        ],
      ]);
      await JobsFormPipeline.settled(form);
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        ...jobsFormNavigation("pinpoint", form, autofillSettings),
        fill: (current) => pinpointFillApplication(profile, current, form),
      });
    },
    () => setMessage(null),
  );
}
async function pinpointResume(profile, canProceed, form) {
  const find = () => form.querySelector(pinpointCvSelector);

  const loading = () =>
    form.querySelector(
      "#application-fieldset-profile .react-suspense-fallback",
    );
  if (!find() && loading() && profile.resumeData?.resumeBase64) {
    await JobsDOMWait.until(() => !canProceed() || find() || !loading(), {
      root: form,
      timeout: 5000,
    });
    if (loading() && !find()) return resumePending;
  }
  const input = find();
  if (!input || (!input.files?.length && !profile.resumeData?.resumeBase64))
    return;
  return confirmResume(
    input,
    () => {
      const current = find();
      return current && pinpointAttached(current);
    },
    canProceed,
    {
      root: form,
      timeout: 15000,
      start: () => jobsUploadResume(profile.resumeData, find),
    },
  );
}
async function pinpointFillApplication(
  profile,
  canProceed = () => true,
  form = document,
) {
  const person = profileFields(profile);
  const pending = await JobsFormPipeline.section(
    "resume",
    () => pinpointResume(profile, canProceed, form),
    { canProceed },
  );
  if (pending || !canProceed()) return pending;

  const address = profile.addressData;
  const geo = addressFields(address);

  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#application_form_application_first_name`),
          person.lastName(`#application_form_application_last_name`),
          person.email(`#application_form_application_email`),
          person.phone(`#application_form_application_phone`),
          geo.country(
            () =>
              form
                .querySelector('[id="application_form[application][country]"]')
                ?.closest(".react-select__control") ||
              jobsFindXPath(
                "//label[contains(text(), 'Country')]/following-sibling::div",
              ),
          ),
          {
            name: "address",
            find: `#address1`,
            answer:
              address.line1 &&
              `${address.line1}${address.line2 ? ` ${address.line2}` : ``}`,
          },
          geo.city(
            `//label[contains(text(), 'City') or contains(text(), 'Town')]/following-sibling::input`,
          ),
          geo.state(
            () =>
              form
                .querySelector('[id="application_form[application][town]"]')
                ?.closest(".react-select__control") ||
              jobsFindXPath(
                "//label[contains(text(), 'State')]/following-sibling::div",
              ),
          ),
          geo.postalCode(`#postcode`),
          person.linkedin(`#application_form_application_linkedin_url`),
        ]),
      disclosures: () => pinpointFillDisclosures(profile.employmentData),
      consent: () =>
        JobsFormPipeline.bind([
          consentField(
            "process-information",
            `#application_process_information`,
          ),
        ]),
    },
    canProceed,
  );
}
async function pinpointFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const select = (name) => () => {
    const open = jobsFindXPath(
      `//div[contains(@id, 'application_form_equality_monitoring_${name}')]//div[contains(@class, 'react-select__placeholder') or contains(@class, 'react-select__single-value')]`,
    );
    return (
      /** @type {Element} */ (open)?.closest(".react-select__control") || open
    );
  };
  await JobsFormPipeline.bind([
    disclose("gender", select(`Gender`)),
    disclose("disability", select(`Disability`)),
  ]);
}
function pinpointReadApplication() {
  const url = window.location.href;
  const posting = pinpointPosting(url);
  return {
    jobTitle: jobsFindXPath(`//a/span`)?.textContent || ``,
    jobLink: posting?.hosted || posting?.branded ? posting.jobUrl : ``,
    companyLink: `https://${new URL(url).hostname}`,
  };
}

export {
  pinpointRunApplication,
  pinpointFillApplication,
  pinpointFillDisclosures,
};
