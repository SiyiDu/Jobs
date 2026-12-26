import { confirmResume } from "../../../src/custom/upload-completion.js";
import { jobsAccountStep, accountForm } from "../shared/account-fields.js";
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
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { bindApplication } from "../shared/step-watcher.js";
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
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForXPathNodes,
  jobsWatchCssPresence,
} from "../shared/dom-controls.js";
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
function watchApplicationPrivacy(profile, current) {
  if (!profile.applicationData?.defaultAnswers?.includes("terms")) return;
  const confirm =
    '[class*="privacyAgreementDialog-"] button[data-test-id="confirm-upload-resume"]:not(:disabled)';
  jobsWatchCssPresence(confirm, ([button]) => {
    if (current() && !button.form && button.getClientRects().length)
      JobsPageActions.click(button);
  });
}

function watchCandidateAuthentication(options) {
  const {
    ctx: context,
    accountSettings: account,
    setMessage: report,
  } = options;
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
    void jobsAccountStep(options, {
      credentialFields: eightfoldAuthEmail,
      kind: "identify",
      fill: accountForm((fields) => [fields.email(() => email)]),
      canProceed: () =>
        eightfoldVisibleAuth(document) === modal &&
        modal.querySelector(eightfoldAuthEmail) === email &&
        visible(email) &&
        !email.disabled,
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
function eightfoldAttachment(form, file, canProceed) {
  const input = form.querySelector(
    'span[class*="upload-resume-dropzone"] input[type="file"]',
  );
  if (!input || !file?.resumeBase64) return;
  const widget =
    input.closest(".upload-resume-focus-target") || input.parentElement;
  const progress = () =>
    widget.querySelector('[class*="upload-module_upload-list-item-progress"]');
  const attached = () =>
    widget.querySelector('[class*="upload-module_upload-list-item-name__"]');
  return confirmResume(input, () => !progress() && attached(), canProceed, {
    root: widget,
    timeout: 60000,
    pending: !!progress(),
    start: () => jobsUploadResume(file, () => input),
  });
}

// A dialog opened by the main form must never start a second Profile read.
// It can also be the first thing visible when resuming an interrupted upload.
async function saveResumeDialog(zone, file, current, signal) {
  const input = zone.querySelector('input[type="file"]');
  const live = () => current() && zone.isConnected;
  if (
    !live() ||
    !input?.isConnected ||
    input.files?.length ||
    zone.hasAttribute("data-jobs-upload-started")
  )
    return false;
  zone.setAttribute("data-jobs-upload-started", "");
  const result = await jobsUploadResume(file, () => live() && input);
  if (!live() || !result || result.hold) return false;
  const button = await JobsDOMWait.until(
    () =>
      !live() ||
      zone
        .closest('[class*="upload-resume-modal"]')
        ?.querySelector(
          'button[data-test-id="confirm-upload-resume"]:not(:disabled)',
        ),
    { timeout: 15000, signal },
  );
  return (
    live() &&
    button &&
    (!input.files?.length || input.files[0].name === file.fileName) &&
    JobsPageActions.click(button)
  );
}

function eightfoldRunApplication(options) {
  const runForm = bindApplication(options);
  const { setMessage, autofillSettings, ctx } = options;
  const structure = JobsPlatformConfig.structure.eightfold;
  watchCandidateAuthentication(options);
  const dropzone = `//div[contains(@class,'upload-resume-modal')]//div[@data-test-id='upload-resume-component-dropzone']`;
  const formXPath = structure.rootXPath + " | " + structure.formXPath;
  jobsWaitForXPathNodes(formXPath + " | " + dropzone).then(() => {
    const findForm = () =>
      /** @type {Element | null} */ (jobsFindXPath(formXPath));
    let root = findForm();
    const initialZone = jobsFindXPath(dropzone);
    if (!root && !initialZone) return;
    return runForm(root, async ({ profile, current, advance }) => {
      const live = () => current() && (!root || root.isConnected);
      const waitFor = (read, timeout = null) =>
        JobsDOMWait.until(() => !live() || read(), {
          timeout,
          signal: ctx?.signal,
        });
      const file = profile.resumeData;
      const attached = () =>
        document.querySelector("button#resume-upload p.resume-name");
      const open = () =>
        root?.id === "apply-form-main-content" &&
        !attached() &&
        jobsClick("#resume-upload");
      if (
        file?.resumeBase64 &&
        (initialZone || jobsFindXPath(dropzone) || open())
      ) {
        const zone =
          initialZone ||
          (await waitFor(() => jobsFindXPath(dropzone) || attached(), 60000));
        if (!live()) return;
        if (zone && !attached()) {
          const saved = await saveResumeDialog(zone, file, live, ctx?.signal);
          if (!live()) return;
          if (!saved) return setMessage("resume-save-unconfirmed");
        }
        if (!zone) return setMessage("resume-save-unconfirmed");
        const done = await waitFor(
          () =>
            !jobsFindXPath(dropzone) &&
            (attached() || jobsFindXPath(structure.formXPath)),
          60000,
        );
        if (!live()) return;
        if (!done) return setMessage("resume-save-unconfirmed");
      }
      if (!root) root = await waitFor(findForm);
      if (!live() || !root?.isConnected) return;
      const alternate = root.matches("form");
      const waitForPrivacy = () => waitFor(() => !jobsFindXPath(privacyDialog));
      if (alternate) {
        watchApplicationPrivacy(profile, live);
        await waitForPrivacy();
        if (!live()) return;
      }
      await JobsFormPipeline.settled(root.closest("form") || root, {
        canProceed: live,
      });
      if (alternate) await waitForPrivacy();
      if (!live()) return;
      const track = alternate
        ? eightfoldTrackAlternateApplication
        : eightfoldTrackApplication;
      await track(Boolean(autofillSettings.saveApplications));
      return advance({
        root,
        ...navigationStep(autofillSettings, "submit"),
        selector: alternate ? structure.formSubmit : structure.submit,
        manualControls: alternate
          ? undefined
          : [
              [
                `//textarea`,
                `ancestor::div[contains(@class, 'apply-item-scroll')][1]`,
              ],
            ],
        fill: alternate
          ? (profile, canProceed, form) =>
              JobsFormPipeline.sections(
                {
                  resume: () =>
                    eightfoldAttachment(form, profile.resumeData, canProceed),
                  personal: () => eightfoldFillAlternateApplication(profile),
                },
                canProceed,
              )
          : eightfoldFillApplication,
      });
    });
  });
}

export {
  eightfoldTextByLabel,
  eightfoldFillAlternateApplication,
  eightfoldTrackAlternateApplication,
  eightfoldFillApplication,
  eightfoldTrackApplication,
  eightfoldRunApplication,
};
