import {
  profileFields,
  addressFields,
  disclosureFields,
  consentField,
  signatureField,
} from "../shared/profile-fields.js";
import { jobsWatchConfirmation } from "../shared/response-capture.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { pageFacts } from "../../../src/custom/page-state.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsFindXPath,
  jobsFormNavigation,
  jobsUploadResume,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
// Each ADP step runs as one page pipeline: declared Profile facts and
// disclosures, then the rules (veteran status and the questions step), AI
// for remaining required answers, review and navigation. The guest sign-in
// step is filled only; the attestation step submits.
async function adpRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  accountSettings,
  ctx: context,
}) {
  const step = (selector, fill, navigation = `next`) =>
    jobsWaitForCssNodes(selector).then(async () => {
      const profile = await getProfile();
      await JobsFormPipeline.settled(pageFacts.root() || document.body);
      await JobsAutomatic.advance({
        profile,
        setMessage,
        ...(navigation
          ? jobsFormNavigation(
              "adp",
              pageFacts.root(),
              autofillSettings,
              navigation,
            )
          : { action: "fill" }),
        fill: fill && ((canProceed) => fill(profile, canProceed)),
      });
    });
  step(
    `[name='loginView']`,
    (profile) => adpFillGuestAccount(profile, accountSettings),
    null,
  );
  step(`.personal-step-container`, adpFillPersonalInformation);
  step(
    `#resumeUploadContainer`,
    async ({ resumeData }) =>
      resumeData?.resumeBase64 &&
      jobsUploadResume(resumeData, `#resumeUploadContainer input`),
  );
  jobsWaitForCssNodes(`.questions-main-container`).then(() =>
    jobsMountManualAnswerControls(context, [
      [
        `//div[contains(@class, 'questions-main-container')]//textarea`,
        `../preceding-sibling::div`,
      ],
    ]),
  );
  step(`.questions-main-container`, null);
  step(`.self-review-container.personal-step-container`, null);
  step(`.applicationvsid-main-container`, (profile) =>
    adpFillDisclosures(profile.employmentData),
  );
  step(`.self-attestation-container`, adpFillAttestation, `submit`);
  autofillSettings.saveApplications &&
    jobsWatchConfirmation("adp", adpReadApplication);
}
function adpFormatPhoneNumber(phoneNumber, country) {
  return country === `United States of America` && !phoneNumber.startsWith(`1`)
    ? `1${phoneNumber}`
    : phoneNumber;
}
async function adpFillGuestAccount(profile, accountSettings) {
  const person = profileFields(profile);
  await JobsFormPipeline.bind([
    person.firstName(`#guestFirstName`),
    person.lastName(`#guestLastName`),
    {
      name: "email",
      find: `#guestEmail`,
      answer: accountSettings?.accountEmail,
    },
    {
      name: "phone",
      find: `#login_view_phone`,
      answer:
        profile.contactData.phoneNumber &&
        adpFormatPhoneNumber(
          profile.contactData.phoneNumber,
          profile.addressData.country,
        ),
    },
  ]);
}
async function adpFillPersonalInformation(profile) {
  const person = profileFields(profile);
  const name = profile.nameData,
    geo = addressFields(profile.addressData);
  const input = (caption) => `//label[${caption}]/../following-sibling::input`,
    menu = (caption) =>
      `//label[${caption}]/../following-sibling::div//div[contains(@class,'input-container')]`;
  const state = `contains(text(),'State') or contains(text(),'Province')`;
  await JobsFormPipeline.bind([
    person.firstName(`#personalInfomationFirstName`),
    person.lastName(`#personalInfomationLastName`),
    {
      name: "use-preferred-name",
      find: `#usePreferredName input[type='checkbox']:not([disabled])`,
      checked: name.preferredName ? true : undefined,
    },
    {
      name: "preferred-first-name",
      find: `#preferredName`,
      answer: name.preferredName && name.preferredFirstName,
    },
    {
      name: "preferred-last-name",
      find: `#preferredFamilyName`,
      answer: name.preferredName && name.preferredLastName,
    },
    person.email(`#personalInfomationEmail`),
    geo.country(menu(`contains(text(),'Country')`)),
    geo.address1(input(`contains(text(),'Line 1')`), { name: "line1" }),
    geo.address2(input(`contains(text(),'Line 2')`), { name: "line2" }),
    geo.city(input(`contains(text(),'City')`)),
    // The state is a text box or, for countries with regions, a menu.
    geo.stateText(input(state)),
    geo.state(menu(state)),
    geo.postalCode(
      input(`contains(text(),'Postal Code') or contains(text(), 'Zip Code')`),
    ),
  ]);
}
// A declined ethnicity declines race with the page's own checkbox.
async function adpFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  const menu = (caption) =>
    `//label[${caption}]/following-sibling::div//div[contains(@class,'input-container')]`;
  const hispanic = disclose("hispanic", menu(`contains(text(),'Ethnicity')`), {
      name: "ethnicity",
    }),
    race = () => jobsFindXPath(menu(`contains(text(),'Race')`));
  const [, ethnicity] = await JobsFormPipeline.bind([
    disclose(
      "gender",
      `//label[text[contains(text(),'Gender')]]/following-sibling::div//div[contains(@class,'input-container')]`,
    ),
    hispanic,
  ]);
  await JobsFormPipeline.bind([
    {
      name: "decline-race",
      find: `#enthinicityAndRaceId input[type='checkbox']:not([disabled])`,
      checked: hispanic.answer?.declined && !ethnicity ? true : undefined,
      whenEmpty: [
        menu(`contains(text(),'Ethnicity')`),
        menu(`contains(text(),'Race')`),
      ],
    },
    disclose("race", () =>
      !hispanic.answer?.declined &&
      race() &&
      JobsControlFields.create(document).visible(race())
        ? race()
        : null,
    ),
    consentField(
      "disability-check",
      `#disabilityStatusCheck input[type='checkbox']:not([disabled])`,
    ),
    disclose(
      "disability",
      `#disabilityStatusIdYes, #disabilityStatusIdNo, #disabilityStatusIdDecline`,
    ),
  ]);
}
async function adpFillAttestation(profile) {
  await JobsDOMWait.until(
    () =>
      document.querySelector(
        `#self_att_agree_chk input[type='checkbox']:not([disabled])`,
      ),
    { timeout: 5000 },
  );
  await JobsFormPipeline.bind([
    consentField(
      "agree",
      `#self_att_agree_chk input[type='checkbox']:not([disabled])`,
    ),
    signatureField("signature", `#electronicSignature`, profile.nameData),
  ]);
}
function adpReadApplication() {
  const params = new URL(window.location.href).searchParams,
    companyId = params.get(`cid`),
    jobId = params.get(`jobId`),
    board = `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html`;
  return {
    jobTitle: ``,
    jobLink: `${board}?cid=${companyId}&jobId=${jobId}`,
    companyLink: `${board}?cid=${companyId}`,
  };
}

export {
  adpRunApplication,
  adpFormatPhoneNumber,
  adpFillGuestAccount,
  adpFillPersonalInformation,
  adpFillDisclosures,
  adpFillAttestation,
};
