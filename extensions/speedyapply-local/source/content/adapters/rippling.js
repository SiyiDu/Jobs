import { runSinglePage } from "../shared/single-page.js";
import {
  profileFields,
  addressFields,
  disclosureFields,
  consentField,
} from "../shared/profile-fields.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { confirmResume } from "../../../src/custom/upload-completion.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsUploadResume } from "../shared/dom-controls.js";
import {
  jobsTrackSubmitAttempt,
  jobsWatchReceiptRoute,
} from "../shared/response-capture.js";
// Both Rippling forms run as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the other questions), AI
// for remaining required answers, review and navigation.
function ripplingRunApplication(options) {
  const modern = (form) =>
    form.matches(JobsPlatformConfig.structure.rippling.modernRoot);
  return runSinglePage(options, {
    manualControls: [
      [
        "//form[@id='job-application-form']//textarea",
        "preceding-sibling::label",
      ],
      [
        "//form//div[@data-testid='field']//textarea",
        "../../../preceding-sibling::div",
      ],
    ],
    track: (record, form) => {
      if (!modern(form)) return ripplingLegacyTrackApplication(record);
      const application = ripplingReadApplication();
      void jobsReportJobTitle(application.jobTitle);
      if (record)
        jobsWatchReceiptRoute(options.ctx, (url) =>
          url.searchParams.get("step") === "confirmation" &&
          application.jobLink &&
          ripplingReadApplication().jobLink === application.jobLink
            ? application
            : null,
        );
    },
    fill: (profile, current, form) =>
      modern(form)
        ? ripplingFillApplication(profile, current, form)
        : ripplingLegacyFillApplication(profile, current),
  });
}
async function ripplingFillApplication(
  profile,
  canProceed = () => true,
  form = document,
) {
  const person = profileFields(profile);
  const locales = [
    document.documentElement.lang,
    ...navigator.languages,
    globalThis.chrome?.i18n?.getUILanguage?.() || "",
  ];

  return JobsFormPipeline.sections(
    {
      resume: async () => {
        const input = /** @type {HTMLInputElement|null} */ (
          form.querySelector('input[data-testid="input-resume"]')
        );
        const file = profile.resumeData;
        if (!input || !file?.resumeBase64) return false;
        const parsing = () => form.querySelector('[role="alert"]');
        if (!input.files?.length && !parsing()) {
          const result = await jobsUploadResume(file, () => input);
          if (result?.hold) return result;
          await JobsDOMWait.until(() => !canProceed() || parsing(), {
            timeout: 10000,
          });
        }
        return confirmResume(
          input,
          () => !parsing() && input.files?.[0]?.name === file.fileName,
          canProceed,
          { root: form },
        );
      },
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`input[data-input='first_name']`),
          person.lastName(`input[data-input='last_name']`),
          person.email(`input[data-input='email']`),
          person.phone(`input[data-input='phone_number']`),
          addressFields(profile.addressData, locales).location(
            `[data-testid='location'] input`,
          ),
          person.linkedin(`input[data-input='linkedin_link']`),
          person.website(`input[data-input='website_link']`),
        ]),
      disclosures: () => ripplingFillDisclosures(profile.employmentData),
    },
    canProceed,
  );
}
async function ripplingFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const box = (name) => `[data-testid='eeoc.${name}'] [role='combobox']`;
  await JobsFormPipeline.bind([
    disclose("gender", box(`gender`)),
    disclose("race", box(`race`)),
    disclose("hispanic", box(`hispanicOrLatino`)),
    disclose("disability", box(`disabilityStatus`)),
  ]);
}
function ripplingReadApplication() {
  const url = window.location.href;
  return {
    jobTitle:
      document.querySelector(`title`)?.textContent?.replace(`Apply - `, ``) ??
      ``,
    jobLink:
      url.match(
        /^(https:\/\/ats\.rippling\.com\/[^/]+\/jobs\/[^/?#]+)(?:[/?#]|$)/,
      )?.[1] || ``,
    companyLink:
      url.match(/^(https:\/\/ats\.rippling\.com\/[^/]+\/jobs)\/.*/)?.[1] || ``,
  };
}
async function ripplingLegacyFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  const geo = addressFields(profile.addressData);
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#user\\.first_name`),
          person.lastName(`#user\\.last_name`),
          person.email(`#user\\.email`),
          {
            name: "phone",
            find: `#user\\.phone`,
            answer:
              profile.contactData.phoneNumber &&
              `1` + profile.contactData.phoneNumber,
          },
          geo.address1(`input#user\\.address1`),
          geo.address2(`#user\\.address2`),
          geo.city(`#user\\.city`),
          geo.postalCode(`#user\\.zip`, { name: "zip" }),
          // The state list is loaded for the chosen country.
          geo.country(() => document.getElementById(`user.country`), {
            after: () =>
              JobsFormPipeline.settled(
                document.querySelector(
                  JobsPlatformConfig.structure.rippling.root,
                ) || document.body,
                { canProceed },
              ),
          }),
          geo.state(() => document.getElementById(`user.state`)),
          person.linkedin(`#user\\.linkedin_url`),
        ]),
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        jobsUploadResume(
          profile.resumeData,
          `input.dz-hidden-input:nth-of-type(2)`,
        ),
      consent: () =>
        JobsFormPipeline.bind([
          consentField(
            "disclosure-agree",
            `#gdpr_disclosure_agree,#disclosure_agree`,
          ),
        ]),
    },
    canProceed,
  );
}
async function ripplingLegacyTrackApplication(record = true) {
  const jobLink = window.location.href,
    logo = /** @type {HTMLAnchorElement} */ (
      document.querySelector(`.company-logo a`)
    );
  jobsTrackSubmitAttempt(JobsPlatformConfig.structure.rippling.submit, {
    jobTitle:
      document.querySelector(`.job-title-container h2`)?.textContent || ``,
    jobLink,
    companyLink:
      logo?.href ||
      jobLink.match(/(https:\/\/[^/]*\.rippling-ats\.com)/)?.[1] ||
      ``,
    record,
  });
}

export {
  ripplingRunApplication,
  ripplingFillApplication,
  ripplingFillDisclosures,
  ripplingLegacyFillApplication,
  ripplingLegacyTrackApplication,
};
