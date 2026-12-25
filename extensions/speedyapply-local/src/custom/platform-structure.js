import { workdayReceiptPath } from "./receipt-sites.js";
import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
} from "./greenhouse-hosted-form.js";

const formButtons =
  'button,input[type="submit"],input[type="button"],[role="button"]';
const applicationSteps = {
  controls: formButtons,
  next: /^(?:next(?: step)?|continue|save and continue|review(?: application)?)$/i,
  submit:
    /^(?:submit(?: (?:my |your )?application)?|send (?:my |your )?application|apply(?: now)?)$/i,
};

const workdayQuestionnairePages = [
  ["primaryQuestionnairePage", "applyFlowPrimaryQuestionsPage"],
  ["secondaryQuestionnairePage", "applyFlowSecondaryQuestionsPage"],
  ["applyFlowSupplementaryQuestionsPage"],
];
const questionsXPath = (ids) =>
  `//*[${ids.map((id) => `@data-automation-id='${id}'`).join(" or ")}]`;

const workdaySignInProviders = {
  apple: 'button[data-automation-id="AppleSignInButton"]',
  email: 'button[data-automation-id="SignInWithEmailButton"]',
  google: 'button[data-automation-id="GoogleSignInButton"]',
  linkedin: 'button[data-automation-id="LinkedInSignInButton"]',
};

const ripplingModernRoot =
  'form:has(div[data-testid="field"]):has(input[data-input="first_name"])';

// Pure page selectors shared by routing and navigation. Entry can detect a
// different surface (an iframe, login or earlier step) than the live form.
const structure = {
  avature: {
    steps: {
      controls: formButtons,
      submit: /^(?:submit|send) (?:my |your )?application$/i,
      submitPage: /\/(?:application\w*|jobapplication)\/?$/i,
    },
    root: "form.tpt_wizard",
    notice: ".fieldSpec.formContainer > .formContainer.tc_formField",
    nextXPath:
      "//form[contains(concat(' ',normalize-space(@class),' '),' tpt_wizard ')]//button[(@name='next' and normalize-space(.)='Continue') or (@type='submit' and contains(concat(' ',normalize-space(@class),' '),' nextButton ') and normalize-space(.)='Next') or (@name='save' and @type='submit' and contains(concat(' ',normalize-space(@class),' '),' saveButton ') and normalize-space(.)='Continue >')]",
    records: ".datasetField",
    row: ".datasetField__row:not(.datasetField__row--sample)",
    add: ".action--add",
    remove: ".action--remove",
  },
  adp: {
    confirmation: "#vdlContainerFluid .success-message-container",
    root: "#vdlContainerFluid",
    next: "#ja_sv_cw_next_footer_btn",
    submit: "#submitApplication",
  },
  ashby: {
    root: '[aria-labelledby="job-application-form"]',
    submit: "button.ashby-application-form-submit-button",
  },
  bamboohr: {
    root: "form",
    submitXPath:
      "//button[contains(., 'Submit Application') or normalize-space(.)='提交申请']",
  },
  breezy: {
    root: ".application-container",
    next: 'button[ng-click="nextSection()"]',
    submit:
      'button[ng-click="apply()"], form[ng-submit="apply()"] .apply-button button[type="submit"]',
  },
  citadel: {
    root: 'article[data-career-details-header] > form[data-job-application-form]:has(input[name="firstName"]):has(input[name="email"])',
    start: 'article[data-career-details-header] button[type="button"][data-button]',
    submit: 'form[data-job-application-form] button[type="submit"][data-button]',
  },
  comeet: {
    confirmation:
      '#jobFormDiv [role="alert"] > p[ng-show="!state.currentError.displayMessage"]:not(.ng-hide)',
    root: "form#applyForm",
    submitXPath: "//button[contains(text(),'Submit')]",
  },
  dayforce: {
    confirmation: 'div[test-id="success-dayforce-jobs"]',
    // Candidate Info has sibling forms; its footer is also outside #jobPostingApplication.
    root: '[test-id="manual-application-dayforce-jobs"]',
    applicationDialog:
      '[role="dialog"][aria-modal="true"]:has([test-id="client-privacy-policy-modal-save-button"])',
    next: "button[test-id='application-next-step']",
    submit: "button[test-id='application-submit']",
    reviewXPath: "//button[@test-id='application-submit']",
    acknowledgement:
      'input[type="checkbox"][test-id="user-acknowledged-checkbox"]',
  },
  dover: {
    confirmation: "//div[contains(text(),'Thanks for applying!')]",
    rootXPath: "//div[contains(text(),'Apply')]/following-sibling::form",
    submit: "button[type='submit']",
  },
  eightfold: {
    confirmation:
      "#form-submission-success-message,[data-test-id='success-form']",
    rootXPath: "//div[@id='apply-form-main-content']",
    formXPath: "//div[contains(@class, 'applyFormContainer')]//form",
    submit: "button[data-test-id='position-apply-button']",
    formSubmit: "[data-test-id='submitApplicationButton']:not([disabled])",
  },
  freshteam: {
    steps: applicationSteps,
    confirmation: "#applicant-success:not(.hide)",
    rootXPath:
      "//div[@id='applicant-form' and contains(@style, 'display: block;')]",
    form: "form",
  },
  greenhouse: {
    confirmationUrl:
      /^(https:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/[^/]+\/jobs\/\d+)\/confirmation\/?$/,
    embeddedConfirmationUrl:
      /^https:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/embed\/job_app\/confirmation\/?$/,
    root: "#application-form",
    olderForm: "#application_form",
    olderRoot: "#application",
    hostedRoot: greenhouseHostedRoot,
    formSubmit: greenhouseHostedSubmit,
    submit: ".application--submit button[type='submit']",
    olderSubmit: "#submit_app:not([disabled])",
    olderSubmitAny: "#submit_app",
  },
  gusto: {
    confirmation: "//li[3]//span[contains(text(), 'Thank you')]",
    root: "form#job-applicant-form",
    submit: "input[type='submit']:not([disabled])",
  },
  icims: {
    confirmation:
      "//div[contains(@class, 'iCIMS_SuccessMessage') and (contains(., 'application has been submitted') or contains(., 'application was submitted') or contains(., 'Thank you') or contains(., 'thank you'))]",
    root: "form",
    iformXPath:
      "//form[.//*[contains(@class,'iCIMS_Forms_') or contains(concat(' ',normalize-space(@class),' '),' customFieldContainer ')]]",
    // A packet can repeat the primary control at the top and bottom.
    iformContinue: "form input[type='submit'][name='icims_submit']",
    iformSubmitXPath:
      "(.//input[(@type='button' or @type='submit') and normalize-space(@value)='Submit'] | .//button[normalize-space(.)='Submit'])[last()]",
    nextXPath: "//input[@type='submit' and contains(@class,'Primary')]",
    questionsNext: "#quesp_form_submit_i",
    identifyCountry:
      'form#enterEmailForm .country-phone-group a#dropdown[role="combobox"][aria-required="true"]',
    identifyPhone:
      'form#enterEmailForm .country-phone-group input#phoneNumber[autocomplete="tel-national"]',
    identifyError: "#iCIMS_ErrorMessage_login",
  },
  indeed: {
    root: "form",
    main: "main",
    steps: {
      ...applicationSteps,
      submit: /^(?:submit|send) (?:my |your )?application$/i,
      nextPage: /\/form\/(?:questions|demographic-questions)\//,
      submitPage: /\/form\/review\/?$/,
    },
  },
  jazzhr: {
    submit: "#resumator-submit-resume",
    root: "#resumator-application-form, #resumator_form_wrapper",
  },
  jobvite: {
    confirmation: ".jv-page-applyconfirm",
    root: "form",
    consentRoot: "form[name='consentForm']",
    firstRootXPath:
      "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step1')]",
    secondRootXPath:
      "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step2')]",
    thirdRootXPath:
      "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step3')]",
    next: "div[ng-if='showAcceptReject'] button,button[aria-label='Next']",
    submit: "button[aria-label='Send Application']",
  },
  lever: {
    confirmation: "div.thanks",
    root: "#application-form",
    submit: "#btn-submit",
  },
  oracle: {
    steps: {
      controls: ".apply-flow-pagination__buttons > button",
      submit: /^(?:submit|submit application)$/i,
      submitPage:
        /\/(?:job|jobs\/preview)\/\d+\/(?:easy-)?apply(?:\/|$)(?!email(?:\/|$))/i,
    },
    root: "#main",
    ready: "#main .input-row",
    verify: { find: "button", name: "Verify" },
    standardFlow:
      '.quick-apply-flow__content a.quick-apply-flow__manually--link[href="#"]',
    emailNext:
      '.apply-flow__content form:has(input[type="email"][name="primary-email"]) > footer.apply-flow-pagination__buttons > button.apply-flow-pagination__button,' +
      '.quick-apply-flow__content form:has(input[type="email"][name="primary-email"]) > .quick-email-verification > footer.quick-apply-flow-pagination__buttons > button.apply-flow-pagination__button[aria-label="Next" i]',
    sectionNext:
      '.apply-flow-pagination__buttons > button[type="button"][data-qa="applyFlowPaginationNextButton"]',
    manualSubmitText: /^(?:submit|submit application)$/i,
  },
  paylocity: {
    confirmation: "#appSubmitResponseDiv",
    confirmationText:
      /\b(?:application (?:has been |was )?(?:successfully (?:submitted|received)|(?:submitted|received) successfully)|thank you for (?:applying|your application))\b/i,
    root: "form",
    // The current application page has no form; one content area holds
    // every step's sections and the footer navigation.
    container: "div.pcty-wr-container",
    infoRoot: "#pcty-wr-apply-info",
    eeoRoot: "#pcty-wr-eeopage",
    reviewRoot: "#pcty-wr-preview-jobapplication",
    next: "button[data-automation-id='btnNext']",
    submit: "button[data-automation-id='btnSubmit']",
  },
  phenom: {
    root: "form",
    next: "button.btn-next",
    submit: "button.btn-submit",
  },
  pinpoint: {
    steps: applicationSteps,
    confirmation: "#application-thanks",
    rootXPath: "//form[@id='application-form']",
  },
  polymer: {
    confirmation: "//h2[contains(text(),'Your application has been sent!')]",
    root: "#apply form",
    submit: "#apply form button[type='button']",
  },
  rippling: {
    root: "form#job-application-form",
    modernRoot: ripplingModernRoot,
    submit: "form#job-application-form button[type='submit']",
    formSubmit: ripplingModernRoot + " button[type='submit']",
  },
  seek: {
    confirmation: "#applicationSent",
    root: "form",
    next: "[data-testid='continue-button']",
    submit: "button[data-testid='review-submit-application']",
  },
  smartrecruiters: {
    confirmation: "oc-success-page-content",
    root: "oc-oneclick-form",
    questionsRoot: "oc-screening-questions",
    back: "[data-test='footer-back']:not([disabled])",
    next: "[data-test='footer-next']",
    // The legacy SPL fallback may be inside the named footer action.
    // Match that one action once, while retaining distinct-button ambiguity.
    submit:
      "[data-test='footer-submit'],oc-nav-screening-questions spl-button[type='primary']:not([data-test='footer-submit'] *)",
  },
  successfactors: {
    confirmation: "#applyConfirmMsg",
    root: "form",
    // The application footer may be rendered outside the form.
    detachedSubmit: true,
    submitXPath: "//span[@role='button' and contains(@id, 'submitBtn')]",
  },
  tesla: {
    confirmation: "//div[contains(@class, 'Confirmation_')]",
    root: "form",
    personalRoot: "#step--personal",
    jobRoot: "#step--job",
    legalRoot: "#step--legal",
    eeoRoot: "#step--eeo",
    next: "button[name='next']",
    submit: "button[type='submit']:not([name='previous'],[name='next'])",
  },
  tiktok: {
    rootXPath:
      "//div[contains(@class, 'resumeFormPage')]//form[not(ancestor::form)]",
    submit: "button[data-test='applyResumeBtn']",
  },
  ultipro: {
    confirmation: "#ApplicationSubmitted",
    root: "div#OpportunityApply, form#registrationDetailsForm",
    privacy: '[data-automation="registrationDetails-privacy-checkbox"]',
    submitHost: '[data-automation="btn-submit"]',
    submitInner: "button",
  },
  workable: {
    confirmation: '[data-ui="successful-submit"]',
    root: 'form[data-ui="application-form"]',
    submit: "[data-ui='apply-button']:not([disabled])",
  },
  workday: {
    // Workday's provider chooser precedes the email account form. These
    // controls are observed entry points, never application questions.
    signInProviders: workdaySignInProviders,
    signInChoices: Object.values(workdaySignInProviders).join(","),
    // Observed public account forms: the visible click_filter precedes an
    // aria-hidden button. Keep the button as a fallback, not a visibility exception.
    signInControl:
      '[data-automation-id="click_filter"]:has(~ [data-automation-id="signInSubmitButton"]),button[data-automation-id="signInSubmitButton"]',
    createAccountControl:
      '[data-automation-id="click_filter"]:has(~ [data-automation-id="createAccountSubmitButton"]),button[data-automation-id="createAccountSubmitButton"]',
    signInLink: 'button[data-automation-id="signInLink"]',
    createAccountLink: 'button[data-automation-id="createAccountLink"]',
    // The official receipt after Submit: an "Application Submitted" dialog
    // over Candidate Home, whose URL no longer names the posting. The
    // worker attributes it only to this tab's own recent submit attempt.
    submittedNotice: {
      url: workdayReceiptPath,
      marker: /submitted|applying|successfully applied|received/i,
      candidates:
        '[role="dialog"] :is(h1,h2,h3,h4,[role="heading"],[data-automation-id]),[aria-modal="true"] :is(h1,h2,h3,h4,[role="heading"],[data-automation-id])',
      exclude:
        '[data-jobs-ui],[data-jobs-owner],script,style,textarea,[contenteditable],[data-automation-id="jobPostingDescription"]',
      text: /^(?:application submitted|thank you for applying|thanks for applying|your application (?:has been|was) (?:submitted|received)|you(?: have|'ve) successfully applied|application received)[.!]?$/i,
    },
    appliedStatus: {
      url: /\/job\/(?:[^/]+\/)?[^/]*_[A-Za-z0-9-]+(?:\/.*)?$/,
      candidates:
        'button,[role="button"],[role="alert"],[role="status"],p,span,div,li,[data-automation-id]',
      exclude:
        '[data-jobs-ui],[data-jobs-owner],script,style,textarea,[contenteditable],nav,[data-automation-id="jobPostingDescription"],[data-automation-id*="similarJob"],[data-automation-id*="SimilarJob"],[data-automation-id*="jobResult"],[data-automation-id="candidateHomePage"]',
      marker: /applied/i,
      text: /^(?:you(?: have|'ve)? already applied (?:to|for) (?:this|the) (?:job|position)|you applied for this job on (?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12]\d|3[01]), \d{4})[.!]?$/i,
      badge: /^applied[.!]?$/i,
      badgeControl:
        'button,[role="button"],[data-automation-id="alreadyApplied"],[data-automation-id="appliedLabel"]',
      postingHeading:
        '[data-automation-id="jobPostingHeader"],[data-automation-id="jobTitleHeading"]',
    },
    root: '[data-automation-id="ApplyFlowPage"],[data-automation-id="applyFlowPage"]',
    reviewRoot:
      "[data-automation-id='reviewJobApplicationPage'],[data-automation-id='applyFlowReviewPage']",
    next: "button[data-automation-id='bottom-navigation-next-button'],button[data-automation-id='pageFooterNextButton']",
    nextEnabled:
      "button[data-automation-id='bottom-navigation-next-button']:not([disabled]),button[data-automation-id='pageFooterNextButton']:not([disabled])",
    resumeRootXPath:
      "//*[@data-automation-id='quickApplyPage' or @data-automation-id='applyFlowAutoFillPage']",
    infoRootXPath:
      "//*[@data-automation-id='contactInformationPage' or @data-automation-id='applyFlowMyInfoPage']",
    experienceRootXPath:
      "//*[@data-automation-id='myExperiencePage' or @data-automation-id='applyFlowMyExpPage']",
    questionnaireRootXPaths: workdayQuestionnairePages.map(questionsXPath),
    questionnaireRoot: workdayQuestionnairePages
      .flat()
      .map((id) => `[data-automation-id="${id}"]`)
      .join(","),
    disclosuresRootXPath:
      "//*[@data-automation-id='voluntaryDisclosuresPage' or @data-automation-id='applyFlowVoluntaryDisclosuresPage']",
    identityRootXPath:
      "//*[@data-automation-id='selfIdentificationPage' or @data-automation-id='applyFlowSelfIdentifyPage']",
    reviewRootXPath:
      "//*[@data-automation-id='reviewJobApplicationPage' or @data-automation-id='applyFlowReviewPage']",
  },
};
for (const entry of Object.values(structure)) Object.freeze(entry);
Object.freeze(structure);
export const avatureWizardField = [
  structure.avature.root + " .WizardFieldInput",
  structure.avature.root +
    ':has(button.nextButton[name="next"]) ' +
    structure.avature.notice,
].join(",");
export { structure as platformStructure };
