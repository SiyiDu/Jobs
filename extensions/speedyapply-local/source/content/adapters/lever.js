import {
  profileFields,
  addressFields,
  disclosureFields,
  signatureField,
  consentField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { jobsWatchSteps } from "../shared/step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { leverReceiptJobUrl } from "../../../src/custom/receipt-sites.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsUploadResume,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
import { jobsFormatToday } from "../shared/profile-format.js";
// The Lever form runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the additional
// questions), AI for remaining required answers, review and navigation.
async function leverRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const posting = location.href;
  jobsWatchSteps(
    "lever",
    async (form, live) => {
      const current = () => live() && location.href === posting;
      if (!current()) return;
      void jobsReportJobTitle(leverReadApplication().jobTitle);
      const profile = await getProfile();
      if (!current()) return;
      await jobsMountManualAnswerControls(context, [
        [
          `//div[@data-qa='additional-cards']//div[contains(@class,'application-field')]//textarea`,
          `../preceding-sibling::div//div[@class='text']`,
        ],
        [
          `//textarea[@id='additional-information']`,
          `../preceding-sibling::label//h4`,
        ],
      ]);

      if (!current()) return;
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        canProceed: current,
        ...jobsFormNavigation("lever", form, autofillSettings, "submit"),
        fill: (canProceed, captureResumePrefill) =>
          leverFillApplication(profile, canProceed, captureResumePrefill, form),
      });
    },
    context,
    (error) => reportFailure(setMessage, error),
  );
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("lever", leverReadApplication);
}
async function leverFillApplication(
  profile,
  canProceed = () => true,
  captureResumePrefill = (upload) => upload(),
  root = document,
) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const upload = await section(
    `resume`,
    () =>
      profile.resumeData?.resumeBase64 &&
      captureResumePrefill(() =>
        jobsUploadResume(
          profile.resumeData,
          `#resume-upload-input`,
          false,
          root,
        ),
      ),
  );
  if (upload?.hold) return upload;
  await section(`contact`, () => leverFillContact(profile));
  await section(`disclosures`, () =>
    leverFillStandardDisclosures(profile, canProceed, root),
  );
  await section(`additional`, () => leverFillAdditionalDisclosures(profile));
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
