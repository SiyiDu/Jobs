import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  pinpointPosting,
  pinpointCvSelector,
  pinpointAttached,
} from "../../../src/custom/pinpoint-site.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "../shared/runtime-messages.js";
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
  setMessage: setMessage,
  getProfile: getProfile,
  autofillSettings: autofillSettings,
  ctx: context,
}) {
  if (
    autofillSettings.saveApplications &&
    JobsPlatformConfig.confirmation(document, "pinpoint") !== null
  ) {
    pinpointRecordApplication();
    return;
  }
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
        repairOnResume: (current) => pinpointResume(profile, current, form),
      });
    },
    () => setMessage(null),
  );
}
async function pinpointResume(profile, canProceed, form) {
  const find = () => form.querySelector(pinpointCvSelector);
  const failed = { hold: "resume_upload_unconfirmed", waitForAttachment: true };
  const loading = () =>
    form.querySelector(
      "#application-fieldset-profile .react-suspense-fallback",
    );
  if (!find() && loading() && profile.resumeData?.resumeBase64) {
    await JobsDOMWait.until(() => !canProceed() || find() || !loading(), {
      root: form,
      timeout: 5000,
    });
    if (loading() && !find()) return failed;
  }
  const input = find();
  if (!input || !canProceed() || pinpointAttached(input)) return;
  if (!input.files?.length) {
    if (!profile.resumeData?.resumeBase64) return;
    const started = await JobsFormPipeline.section(
      "resume",
      () => jobsUploadResume(profile.resumeData, find),
      { canProceed },
    );
    if (!started || started.hold) return failed;
  }
  const ready = await JobsDOMWait.until(
    () => {
      if (!canProceed() || !form.isConnected) return "stopped";
      const current = find();
      return current && pinpointAttached(current);
    },
    { root: form, timeout: 15000 },
  );
  if (ready !== true) return failed;
}
async function pinpointFillApplication(
  profile,
  canProceed = () => true,
  form = document,
) {
  const pending = await pinpointResume(profile, canProceed, form);
  if (pending || !canProceed()) return pending;
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const address = profile.addressData,
    answers = JobsProfileAnswers;
  await section(`contact`, () =>
    JobsFormPipeline.bind([
      {
        name: "first-name",
        find: `#application_form_application_first_name`,
        answer: profile.nameData.firstName,
      },
      {
        name: "last-name",
        find: `#application_form_application_last_name`,
        answer: profile.nameData.lastName,
      },
      {
        name: "email",
        find: `#application_form_application_email`,
        answer: profile.contactData.email,
      },
      {
        name: "phone",
        find: `#application_form_application_phone`,
        answer: profile.contactData.phoneNumber,
      },
      {
        name: "country",
        find: () =>
          form
            .querySelector('[id="application_form[application][country]"]')
            ?.closest(".react-select__control") ||
          jobsFindXPath(
            "//label[contains(text(), 'Country')]/following-sibling::div",
          ),
        answer: answers.countrySpec(address.country),
      },
      {
        name: "address",
        find: `#address1`,
        answer:
          address.line1 &&
          `${address.line1}${address.line2 ? ` ${address.line2}` : ``}`,
      },
      {
        name: "city",
        find: `//label[contains(text(), 'City') or contains(text(), 'Town')]/following-sibling::input`,
        answer: address.city,
      },
      {
        name: "state",
        find: () =>
          form
            .querySelector('[id="application_form[application][town]"]')
            ?.closest(".react-select__control") ||
          jobsFindXPath(
            "//label[contains(text(), 'State')]/following-sibling::div",
          ),
        answer: answers.regionSpec(address.state, address.country),
      },
      { name: "postal-code", find: `#postcode`, answer: address.postalCode },
      {
        name: "linkedin",
        find: `#application_form_application_linkedin_url`,
        answer: profile.websiteData.linkedin,
      },
    ]),
  );
  await section(`disclosures`, () =>
    pinpointFillDisclosures(profile.employmentData),
  );
  await JobsFormPipeline.bind([
    {
      name: "process-information",
      find: `#application_process_information`,
      topic: "consent",
    },
  ]);
}
// One EEO rule for every ATS; this form's own options decide the wording.
async function pinpointFillDisclosures(employment) {
  const select = (name) => () => {
    const open = jobsFindXPath(
      `//div[contains(@id, 'application_form_equality_monitoring_${name}')]//div[contains(@class, 'react-select__placeholder') or contains(@class, 'react-select__single-value')]`,
    );
    return (
      /** @type {Element} */ (open)?.closest(".react-select__control") || open
    );
  };
  const eeo = JobsProfileAnswers.eeoSpec;
  await JobsFormPipeline.bind([
    {
      name: "gender",
      find: select(`Gender`),
      answer: eeo(`gender`, employment),
    },
    {
      name: "disability",
      find: select(`Disability`),
      answer: eeo(`disability`, employment),
    },
  ]);
}
function pinpointReadApplication() {
  const url = window.location.href;
  const posting = pinpointPosting(url);
  return {
    jobsSyncProof: "ats_confirmation",
    jobTitle: jobsFindXPath(`//a/span`)?.textContent || ``,
    jobLink: posting?.hosted || posting?.branded ? posting.jobUrl : ``,
    companyLink: `https://${new URL(url).hostname}`,
  };
}
async function pinpointRecordApplication() {
  await jobsSaveApplicationRecord(pinpointReadApplication());
}

export {
  pinpointRunApplication,
  pinpointFillApplication,
  pinpointFillDisclosures,
  pinpointRecordApplication,
};
