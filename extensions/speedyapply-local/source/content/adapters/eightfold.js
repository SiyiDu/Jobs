import { accountCredentials, accountFields } from "../shared/account-fields.js";
import {
  profileFields,
  addressFields,
  disclosureFields,
  consentField,
  signatureField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { navigationStep } from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { controlVisibility } from "../../../src/custom/control-visibility.js";
import {
  eightfoldAuthEmail,
  eightfoldVisibleAuth,
} from "../../../src/custom/eightfold-site.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsIgnoredKeywordXPathPredicate,
  jobsKeywordXPathPredicate,
  jobsLowercaseXPath,
} from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFillAccount,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitAndClick,
  jobsWaitForXPathNodes,
  jobsWaitForXPathRemoval,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
import { jobsAccountStep } from "../shared/application-steps.js";
// A question's text box, found by its label's keywords.
function eightfoldTextByLabel(keywords, ignore = []) {
  const label = `//div[(contains(@class, 'body-question-label') or contains(@class, 'apply-question-label-container')) and ${jobsKeywordXPathPredicate({ keywords, appearances: 1 })} ${jobsIgnoredKeywordXPathPredicate({ ignore })}]`;
  return `${label}/following-sibling::div//*[self::textarea or (self::input and not(@type="file") and not(@role="combobox")) and not(ancestor::*[contains(@class, 'select-module') or contains(@class, 'checkBoxGroup') or @role='radiogroup'])]`;
}
async function eightfoldFillAlternateApplication(profile) {
  const person = profileFields(profile);
  const disclose = disclosureFields(profile.employmentData);
  const lower = jobsLowercaseXPath(`@data-test-id`),
    name = profile.nameData,
    geo = addressFields(profile.addressData);
  const combobox = (test) => `//div[${test}]//input[@role='combobox']`,
    input = (id) => `//input[contains(@data-test-id, '${id}')]`;
  const eeo = (field) =>
    combobox(
      `contains(${lower}, '${field}') and not(contains(${lower}, 'transgender'))`,
    );
  await JobsFormPipeline.bind([
    person.firstName(input(`firstname`)),
    person.lastName(input(`lastname`)),
    person.email(input(`email`)),
    person.phoneCountry(combobox(`contains(${lower}, 'phone-country')`)),
    person.phone(input(`phone`)),
    // The state list is loaded for the chosen country.
    geo.country(
      combobox(
        `contains(${lower}, 'country') and not(contains(${lower}, 'phone'))`,
      ),
      {
        after: (node, canProceed) =>
          JobsFormPipeline.settled(node.closest(`form`) || document.body, {
            canProceed,
          }),
      },
    ),
    geo.state(combobox(`contains(${lower}, 'state')`)),
    geo.city(input(`city`)),
    {
      name: "preferred-name",
      find: input(`preferredName`),
      answer: name.preferredName && name.preferredFirstName,
    },
    geo.address1(input(`address`), { name: "address" }),
    geo.address2(input(`address2`)),
    geo.postalCode(input(`zip`), { name: "zip" }),
    person.website(input(`portfolio`), { name: "portfolio" }),
    disclose("disability", eeo(`disability`)),
    disclose("gender", eeo(`gender`)),
    disclose("ethnicity", eeo(`ethnicity`)),
    consentField(
      "consent",
      `//input[@type='checkbox' and contains(${jobsLowercaseXPath(`@id`)}, 'consent')]`,
    ),
    consentField(
      "agree",
      `//input[@type='checkbox' and contains(${jobsLowercaseXPath(`@id`)}, 'agree') and not(contains(${jobsLowercaseXPath(`@id`)}, 'consent'))]`,
    ),
    signatureField(
      "signature",
      `//input[contains(${lower}, 'signature') and not(@type='checkbox')]`,
      name,
    ),
  ]);
}
async function eightfoldTrackAlternateApplication(record = true) {
  const jobTitle =
    jobsFindXPath(`//div[contains(@class, 'jobCartPositionName')]`)
      ?.textContent || ``;
  const description = /** @type {HTMLMetaElement} */ (
    document.querySelector(`meta[name="description"]`)
  )?.content;
  const companyName =
    description && /^careers at /i.test(description)
      ? description.replace(/^careers at /i, ``)
      : ``;
  const jobLink =
    /** @type {HTMLAnchorElement} */ (
      document.querySelector(`link[rel="canonical"]`)
    )?.href || window.location.href;
  const careers = jobLink.match(/^(https?:\/\/[^/]+\/careers)/);
  const companyLink = careers
    ? careers[1]
    : jobLink.match(/^https?:\/\/[^/]+/)?.[0] || ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("eightfold", {
    jobTitle,
    jobLink,
    companyLink,
    companyName,
  });
}
async function eightfoldFillApplication(profile) {
  const person = profileFields(profile);
  const geo = addressFields(profile.addressData),
    testid = (id) => `input[data-testid='${id}']`;
  const labelled = (keyword) =>
    `//div[contains(@class, 'apply-question-label-container') and contains(${jobsLowercaseXPath(`.`)}, '${keyword}')]/following-sibling::div`;
  await JobsFormPipeline.bind([
    person.firstName(testid(`common-text-input-first-name-input`)),
    person.lastName(testid(`common-text-input-last-name-input`)),
    person.email(testid(`common-text-input-postion-apply-input-email`)),
    person.phone(testid(`common-text-input-phone-input`)),
    // The state list is loaded for the chosen country.
    geo.country(`${labelled(`country`)}//input[@role='combobox']`, {
      after: (node, canProceed) =>
        JobsFormPipeline.settled(node.closest(`form`) || document.body, {
          canProceed,
        }),
    }),
    geo.state(`${labelled(`state`)}//input[not(@type='hidden')]`),
    geo.street(eightfoldTextByLabel([`address`, `street`], [`email`])),
    geo.city(eightfoldTextByLabel([`city`])),
    geo.postalCode(eightfoldTextByLabel([`post`, `zip`])),
  ]);
}
async function eightfoldTrackApplication(record = true) {
  const jobTitle =
    document.querySelector(`.apply-position-title`)?.textContent || ``;
  const page = new URL(window.location.href),
    companyLink = `${page.protocol}//${page.hostname}${page.pathname}`,
    jobLink = page.searchParams.has(`pid`)
      ? `${companyLink}?pid=${page.searchParams.get(`pid`)}`
      : ``;
  void jobsReportJobTitle(jobTitle);
  if (!record) return;
  jobsWatchConfirmation("eightfold", {
    jobTitle,
    jobLink,
    companyLink,
  });
}
// The privacy and resume dialogs reuse the same confirm button identifier.
const privacyDialog = "//*[contains(@class,'privacyAgreementDialog-')]";
function watchApplicationPrivacy(profile) {
  if (!profile.applicationData?.defaultAnswers?.includes("terms")) return;
  const confirm =
    '[class*="privacyAgreementDialog-"] button[data-test-id="confirm-upload-resume"]:not(:disabled)';
  jobsWatchCssPresence(confirm, ([button]) => {
    if (!button.form && button.getClientRects().length) jobsClick(confirm);
  });
}

function watchCandidateAuthentication(context, account, settings, report) {
  const { visible } = controlVisibility(document);
  let lastModal, lastEmail;
  const inspect = () => {
    const modal = eightfoldVisibleAuth(document);
    const field = modal?.querySelector(eightfoldAuthEmail);
    const email = field && visible(field) && !field.disabled ? field : null;
    if (modal === lastModal && email === lastEmail) return;
    const wasOpen = !!lastModal;
    lastModal = modal;
    lastEmail = email;
    if (!modal) {
      if (wasOpen) report(null);
      return;
    }
    report("application-sign-in");
    if (!email || !account?.accountEmail) return;
    // Fill the current email control. Continue can lead to a password, a code
    // or registration, so the visitor decides whether to press the button.
    void jobsAccountStep({
      ...accountCredentials(account),
      credentialFields: eightfoldAuthEmail,
      kind: "identify",
      fill: (canProceed, onFields, writeOptions) =>
        jobsFillAccount([accountFields(account).email(() => email)], {
          canProceed,
          onFields,
          ...writeOptions,
        }),
      canProceed: () =>
        eightfoldVisibleAuth(document) === modal &&
        modal.querySelector(eightfoldAuthEmail) === email &&
        visible(email) &&
        !email.disabled,
      settings,
      report,
      ctx: context,
    });
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "hidden",
      "inert",
      "aria-hidden",
      "class",
      "style",
      "disabled",
    ],
  });
  context.onInvalidated(() => observer.disconnect());
  inspect();
}

// Each Eightfold form runs as one page pipeline: the resume first, declared
// Profile facts, then the rules (the questions, disclosures and source), AI
// for remaining required answers, review and navigation.
async function eightfoldRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  watchCandidateAuthentication(
    context,
    accountSettings,
    autofillSettings,
    setMessage,
  );
  const dropzone = `//div[contains(@class,'upload-resume-modal')]//div[@data-test-id='upload-resume-component-dropzone']`;
  jobsWaitForXPathNodes(dropzone).then(async () => {
    const profile = await getProfile();
    if (!profile.resumeData?.resumeBase64) return;
    jobsUploadResume(
      profile.resumeData,
      `//div[@data-test-id='upload-resume-component-dropzone']//input`,
      true,
    );
    await jobsWaitAndClick(
      `[class*='upload-resume-modal'] button[data-test-id='confirm-upload-resume']`,
    );
  });
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.eightfold.rootXPath).then(
    async ([main]) => {
      const profile = await getProfile();
      // Without an attached resume the upload dialog is opened first.
      if (
        !jobsFindXPath(
          `//button[@id='resume-upload']//p[@class='resume-name']`,
        ) &&
        jobsClick(`//button[@id='resume-upload']`, true)
      ) {
        await jobsWaitForXPathNodes(dropzone);
        await JobsDOMWait.until(
          () =>
            !jobsFindXPath(dropzone) &&
            document.getElementById(`apply-form-main-content`),
          { timeout: 60000 },
        );
      }
      await JobsFormPipeline.settled(main.closest(`form`) || main);
      await jobsMountManualAnswerControls(context, [
        [
          `//textarea`,
          `ancestor::div[contains(@class, 'apply-item-scroll')][1]`,
        ],
      ]);
      await eightfoldTrackApplication(
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        profile,
        setMessage,
        ...navigationStep(autofillSettings, "submit"),
        selector: JobsPlatformConfig.structure.eightfold.submit,
        fill: () => eightfoldFillApplication(profile),
      });
    },
  );
  jobsWaitForXPathNodes(JobsPlatformConfig.structure.eightfold.formXPath).then(
    async ([form]) => {
      const profile = await getProfile();
      watchApplicationPrivacy(profile);
      await jobsWaitForXPathRemoval(privacyDialog);
      if (!form.isConnected) return;
      const resume = form.querySelector(
        'span[class*="upload-resume-dropzone"] input[type="file"]',
      );
      const upload =
        resume?.closest(".upload-resume-focus-target") || resume?.parentElement;
      const attached = () =>
        upload?.querySelector(
          '[class*="upload-module_upload-list-item-name__"]',
        );
      const progress = () =>
        upload?.querySelector(
          '[class*="upload-module_upload-list-item-progress"]',
        );
      if (
        resume &&
        profile.resumeData?.resumeBase64 &&
        !attached() &&
        !progress()
      ) {
        jobsUploadResume(profile.resumeData, () => resume);
        await JobsDOMWait.until(() => progress() || attached(), {
          timeout: 10000,
        });
      }
      if (progress())
        await JobsDOMWait.until(() => !progress(), { timeout: 60000 });
      await JobsFormPipeline.settled(form);
      await jobsWaitForXPathRemoval(privacyDialog);
      if (!form.isConnected) return;
      await eightfoldTrackAlternateApplication(
        Boolean(autofillSettings.saveApplications),
      );
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage,
        ...navigationStep(autofillSettings, "submit"),
        selector: JobsPlatformConfig.structure.eightfold.formSubmit,
        fill: () => eightfoldFillAlternateApplication(profile),
      });
    },
  );
}

export {
  eightfoldTextByLabel,
  eightfoldFillAlternateApplication,
  eightfoldTrackAlternateApplication,
  eightfoldFillApplication,
  eightfoldTrackApplication,
  eightfoldRunApplication,
};
