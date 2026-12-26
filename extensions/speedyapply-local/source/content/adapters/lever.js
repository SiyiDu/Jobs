import { runSinglePage } from "../shared/single-page.js";
import {
  profileFields,
  addressFields,
  disclosureFields,
  signatureField,
  consentField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { leverReceiptJobUrl } from "../../../src/custom/receipt-sites.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsUploadResume } from "../shared/dom-controls.js";
import { jobsFormatToday } from "../shared/profile-format.js";
// The Lever form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the additional
// questions), AI for remaining required answers, review and navigation.
function leverRunApplication(options) {
  if (options.autofillSettings.saveApplications)
    jobsWatchConfirmation("lever", leverReadApplication);
  return runSinglePage(options, {
    prepare: () => {
      void jobsReportJobTitle(leverReadApplication().jobTitle);
    },
    fill: leverFillApplication,
    manualControls: [
      [
        `//div[@data-qa='additional-cards']//div[contains(@class,'application-field')]//textarea`,
        `../preceding-sibling::div//div[@class='text']`,
      ],
      [
        `//textarea[@id='additional-information']`,
        `../preceding-sibling::label//h4`,
      ],
    ],
  });
}
async function leverFillApplication(
  profile,
  canProceed = () => true,
  root = document,
  captureResumePrefill = (upload) => upload(),
) {
  return JobsFormPipeline.sections(
    {
      resume: () =>
        profile.resumeData?.resumeBase64 &&
        captureResumePrefill(() =>
          jobsUploadResume(
            profile.resumeData,
            `#resume-upload-input`,
            false,
            root,
          ),
        ),
      contact: () => leverFillContact(profile),
      disclosures: () =>
        leverFillStandardDisclosures(profile, canProceed, root),
      additional: () => leverFillAdditionalDisclosures(profile),
    },
    canProceed,
  );
}
async function leverFillContact(profile) {
  const person = profileFields(profile);
  const websites = profile.websiteData;
  // The resume parser can supply a different spelling of a profile URL.
  // Leave those answers in place without claiming a failed write.
  const link = (name, label, url) => ({
    name,
    find: `[name='urls[${label}]']`,
    answer: (node) => (node.value?.trim() ? undefined : url),
  });
  await JobsFormPipeline.bind([
    person.fullName(`[name='name']`),
    person.email(`[name='email']`),
    person.phone(`[name='phone']`),
    addressFields(profile.addressData).location(`[name='location']`),
    link("linkedin", "LinkedIn", websites.linkedin),
    link("twitter", "Twitter", websites.twitter),
    link("github", "GitHub", websites.github),
    link("portfolio", "Portfolio", websites.personal),
    link("other-website", "Other", websites.websites?.[0]),
  ]);
}
// A disability answer reveals its signature and date.
async function leverFillStandardDisclosures(
  profile,
  canProceed = () => true,
  root = document,
) {
  const disclose = disclosureFields(profile.employmentData);
  await JobsFormPipeline.bind([
    disclose("gender", `select[name='eeo[gender]']`),
    disclose(
      "race",
      () =>
        root.querySelector(`select[name='eeo[race]']`) ||
        root.querySelector(`input[name='eeo[race]']`),
    ),
    disclose("disability", `select[name='eeo[disability]']`, {
      after: () =>
        JobsDOMWait.until(
          () =>
            !JobsPageActions.live(canProceed) ||
            root.querySelector(`[name='eeo[disabilitySignature]']`),
          { timeout: 2000 },
        ),
    }),
    signatureField(
      "disability-signature",
      `[name='eeo[disabilitySignature]']`,
      profile.nameData,
    ),
    {
      name: "disability-signature-date",
      find: `[name='eeo[disabilitySignatureDate]']`,
      answer: jobsFormatToday(),
    },
  ]);
}
function leverAgeRange(age) {
  return age >= 60
    ? `60 or older`
    : age >= 50
      ? `50-59`
      : age >= 40
        ? `40-49`
        : age >= 30
          ? `30-39`
          : age >= 21
            ? `21-29`
            : age >= 18
              ? `18-20`
              : `Under 18`;
}
async function leverFillAdditionalDisclosures(profile) {
  const employment = profile.employmentData,
    lower = jobsLowercaseXPath(`text()`);
  const disclose = disclosureFields(employment);
  const group = (caption) =>
    `//div[${caption}]/../following-sibling::div//input[@type='radio' or @type='checkbox']`;
  await JobsFormPipeline.bind([
    addressFields(profile.addressData).country(
      `[data-qa='candidate-location-select']`,
      { name: "candidate-location" },
    ),
    {
      name: "age-range",
      find: `//input[@value='${leverAgeRange(employment.age)}']`,
      checked: typeof employment.age === `number` ? true : undefined,
    },
    disclose(
      "race",
      group(`contains(${lower}, 'race') or contains(${lower}, 'ethnic')`),
    ),
    disclose("gender", group(`contains(${lower}, 'gender')`)),
    disclose(
      "disability",
      group(
        `contains(${lower}, 'disability') or contains(${lower}, 'disabled')`,
      ),
    ),
    consentField(
      "privacy-policy",
      `//div[contains(@class,'text') and contains(text(), 'Privacy Policy')]/../..//input`,
    ),
  ]);
}
function leverReadApplication() {
  const url = window.location.href,
    footer = /** @type {HTMLAnchorElement} */ (
      document.querySelector(`.main-footer-text p:first-child a`)
    );
  return {
    jobTitle: document.querySelector(`h2`)?.textContent || ``,
    jobLink: leverReceiptJobUrl(url),
    companyLink:
      footer?.href ||
      url.match(/(https:\/\/jobs(?:\.[a-z]+)?\.lever\.co\/[^/]+)\//)?.[1] ||
      ``,
    companyName: document.title.split(` - `)[0].trim(),
  };
}

export {
  leverRunApplication,
  leverFillApplication,
  leverFillContact,
  leverFillStandardDisclosures,
  leverAgeRange,
  leverFillAdditionalDisclosures,
};
