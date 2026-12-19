import {
  avatureFolderPage,
  avaturePipelinePage,
  avaturePipelineRegisterLink,
  avatureLoginForm,
} from "../../src/custom/avature-site.js";
import { JobsPageSession } from "../../src/custom/control-content.js";
import { jobsBindLifecycle } from "./shared/dom-controls.js";
import {
  jobsEntryStage,
  jobsOpenApplication,
  jobsStepControl,
} from "./shared/application-steps.js";
import {
  greenhouseEpicPosting,
  greenhouseStandaloneRoot,
  greenhouseHostedRoot,
} from "../../src/custom/greenhouse-hosted-form.js";
import {
  avatureCareerApplyLink,
  avatureCareerPosting,
} from "../../src/custom/receipt-sites.js";
import { icimsCareerApplyLink } from "../../src/custom/icims-entry.js";
import {
  successFactorsApply,
  successFactorsEmail,
  successFactorsMenu,
  successFactorsPosting,
} from "../../src/custom/successfactors-entry.js";
import { ultiproPosting } from "../../src/custom/ultipro-account.js";
import { avatureRunApplication } from "./adapters/avature.js";
import { adpRunApplication } from "./adapters/adp.js";
import { ashbyRunApplication } from "./adapters/ashby.js";
import { bamboohrRunApplication } from "./adapters/bamboohr.js";
import { breezyRunApplication } from "./adapters/breezy.js";
import { comeetRunApplication } from "./adapters/comeet.js";
import { dayforceRunApplication } from "./adapters/dayforce.js";
import { doverRunApplication } from "./adapters/dover.js";
import { eightfoldRunApplication } from "./adapters/eightfold.js";
import { freshteamRunApplication } from "./adapters/freshteam.js";
import {
  greenhouseRunApplication,
  greenhouseConfirmationJobUrl,
  greenhouseObserveConfirmation,
} from "./adapters/greenhouse.js";
import { gustoRunApplication } from "./adapters/gusto.js";
import { icimsRunApplication } from "./adapters/icims.js";
import { indeedRunApplication } from "./adapters/indeed.js";
import { jazzhrRunApplication } from "./adapters/jazzhr.js";
import { jobviteRunApplication } from "./adapters/jobvite.js";
import { leverRunApplication } from "./adapters/lever.js";
import { oracleRunApplication } from "./adapters/oracle.js";
import { oracleJobRoute } from "../../src/custom/oracle-site.js";
import { paylocityRunApplication } from "./adapters/paylocity.js";
import {
  radancyPosting,
  phenomApplication,
} from "../../src/custom/phenom-entry.js";
import { phenomRunApplication } from "./adapters/phenom.js";
import { pinpointRunApplication } from "./adapters/pinpoint.js";
import {
  pinpointApplyLink,
  pinpointFormSelector,
  pinpointPosting,
} from "../../src/custom/pinpoint-site.js";
import { polymerRunApplication } from "./adapters/polymer.js";
import { ripplingRunApplication } from "./adapters/rippling.js";
import { seekRunApplication } from "./adapters/seek.js";
import { smartrecruitersRunApplication } from "./adapters/smartrecruiters.js";
import { successfactorsRunApplication } from "./adapters/successfactors.js";
import { teslaRunApplication } from "./adapters/tesla.js";
import { tiktokRunApplication } from "./adapters/tiktok.js";
import { ultiproRunApplication } from "./adapters/ultipro.js";
import { workableRunApplication } from "./adapters/workable.js";
import { workdayRunApplication } from "./adapters/workday.js";

const avaturePipelineChooser = {
  test: (url) =>
    avaturePipelinePage(url)?.step === "jobapplication" &&
    !!document.querySelector(avatureLoginForm),
};

const icimsCareerApply = {
  find: "a#link-apply[href]",
  match: (anchor) => icimsCareerApplyLink(location.href, anchor.href),
};
const icimsCareerPage = {
  test: (url) =>
    Array.from(document.querySelectorAll(icimsCareerApply.find)).some(
      (anchor) =>
        icimsCareerApplyLink(
          url,
          /** @type {HTMLAnchorElement} */ (anchor).href,
        ),
    ),
};

function jobsRunAdapter({ id, script, entry = undefined }, options) {
  // Waits and watchers the adapter starts end with its page session, so a
  // paused or restarted application leaves nothing behind that writes later.
  jobsBindLifecycle(options.ctx?.signal);
  if (options.entering) {
    const stage = options.entryStage || jobsEntryStage(entry);
    if (stage)
      return jobsOpenApplication(stage, { ...options, jobsAdapterId: id });
    return;
  }
  // The route owns its protocol identity; JavaScript names are only for debugging.
  return JobsPageSession.run(script, { ...options, jobsAdapterId: id });
}
var jobsAdapterRoutes = [
  {
    id: "avature",
    script: avatureRunApplication,
    selector: "form.tpt_wizard .WizardFieldInput",
    inlineReceipt: true,
    entry: {
      page: { test: avatureCareerPosting },
      followLink: true,
      steps: [
        {
          find: 'a.job-apply[href],a[href*="/ApplicationMethods?" i]',
          // Hosted jobId portals publish an ordinary same-site chooser URL.
          navigate: (anchor) =>
            new URL(anchor.href).searchParams.has("jobId") &&
            anchor.origin === location.origin,
          match: (anchor) => avatureCareerApplyLink(location.href, anchor.href),
        },
      ],
      continuation: {
        page: avaturePipelineChooser,
        form: "form.tpt_wizard",
        action: "continue-entry",
        manualPhase: "choose-application-method",
        steps: [
          {
            find: "a#methodButton--later.uploadResumeTriggerLater[href]",
            match: (link) => {
              const login = document.querySelector(avatureLoginForm);
              return (
                !!login &&
                !Array.from(login.querySelectorAll("input")).some(
                  (input) =>
                    ["text", "email", "password"].includes(input.type) &&
                    input.value,
                ) &&
                !jobsStepControl(
                  "#manualRegisterMethodsForm #uploadFileResume,#manualRegisterMethodsForm #uploadPasteResume",
                ) &&
                avaturePipelineRegisterLink(location.href, link.href)
              );
            },
          },
        ],
      },
    },
    pattern: {
      test: (url) =>
        avatureCareerPosting(url) ||
        avaturePipelineChooser.test(url) ||
        avatureFolderPage(url)?.step === "applicationmethods",
    },
  },
  {
    id: "workday",
    script: workdayRunApplication,
    entry: {
      page: /^https?:\/\/[^/?#]+\.(?:myworkdayjobs|myworkdaysite)\.com\/(?![^?#]*\/apply(?:[/?#]|$))[^?#]*\/job\/[^?#]+(?:[?#].*)?$/,
      form: '[data-automation-id="applyFlowPage"],[data-automation-id="ApplyFlowPage"]',
      steps: [
        'a[data-automation-id="adventureButton"]',
        'a[data-automation-id="applyManually"]',
      ],
    },
    pattern: RegExp(`^https?://[^/?#]*\\.(myworkdayjobs|myworkdaysite)\\.com/`),
  },
  {
    id: "greenhouse",
    script: greenhouseRunApplication,
    selector: greenhouseStandaloneRoot,
    receipt: greenhouseConfirmationJobUrl,
    observeReceipt: greenhouseObserveConfirmation,
    entry: {
      page: { test: greenhouseEpicPosting },
      form: greenhouseHostedRoot,
      frame: 'iframe[src*=".greenhouse.io/embed/job_app"]',
      steps: [
        'span.ue-onclick-wrap[role="button"] > button.applyNowButton[type="button"]',
      ],
    },
    pattern: {
      test: (url) =>
        /^https?:\/\/(job-boards|boards)\.(eu\.)?greenhouse\.io\//.test(url) ||
        greenhouseEpicPosting(url),
    },
  },
  {
    id: "lever",
    script: leverRunApplication,
    entry: {
      page: /^https?:\/\/jobs(?:\.[a-z]+)?\.lever\.co\/[^/?#]+\/[^/?#]+\/?(?:[?#].*)?$/,
      form: "#application-form",
      steps: ['a[data-qa="show-page-apply"]'],
    },
    pattern:
      /^https?:\/\/jobs(?:\.[a-z]+)?\.lever\.co\/[^/?#]+\/[^/?#]+(?:[/?#].*)?$/,
  },
  {
    id: "successfactors",
    script: successfactorsRunApplication,
    // Career Site Builder can use an employer domain. Click the site's
    // Apply control so its JavaScript can start the candidate workflow.
    selector:
      'html:has(.jobDisplayShell #job-title, .jobDisplayShell [data-careersite-propertyid="title"]) script[src*="/platform/js/j2w/min/j2w.apply.min.js"]',
    entry: {
      page: successFactorsPosting,
      waitForLoad: true,
      steps: [
        {
          find: successFactorsMenu.find,
          // Skip expansion when either copy already offers ordinary Apply.
          match: (button) =>
            successFactorsMenu.match(button) &&
            !jobsStepControl(successFactorsApply),
        },
        successFactorsApply,
      ],
      // Some sites ask to join the talent community before redirecting.
      // Keep that decision on the posting, outside the account/form pipeline.
      continuation: {
        page: {
          test: (url) =>
            successFactorsPosting.test(url) &&
            !!jobsStepControl(successFactorsEmail),
        },
        manualPhase: "application-email",
      },
    },
    pattern: RegExp(
      `^https?://(?:[^/?#]*\\.)?(?:successfactors|sapsf)\\.(?:com|eu)/.*`,
    ),
  },
  {
    id: "icims",
    script: icimsRunApplication,
    entry: {
      page: /^https?:\/\/[^/?#]+\.icims\.(?:com|eu)\/jobs\/\d+\/(?:[^/?#]+\/)?job\/?(?:[?#].*)?$/,
      form: ".iCIMS_LoginPage,.iCIMS_CandidatePage",
      frame: "iframe#icims_content_iframe",
      // Current portals shorten the caption to Apply; the action query is stable.
      steps: [
        "//a[contains(concat(@href,'&'),'?mode=apply&') or contains(concat(@href,'&'),'&mode=apply&') or normalize-space(.)='Apply for this job online']",
      ],
      alternate: {
        page: icimsCareerPage,
        steps: [icimsCareerApply],
        followLink: true,
      },
      continuation: {
        page: /^https:\/\/login\.icims\.com\/u\/mfa-webauthn-platform-enrollment\/?(?:[?#].*)?$/,
        action: "continue-entry",
        manualPhase: "device-enrollment",
        steps: [
          'main form button[type="submit"][name="action"][value="snooze-enrollment"]',
        ],
      },
    },
    pattern: {
      test: (url) =>
        /^https?:\/\/[^/?#]+\.icims\.(?:com|eu)\//.test(url) ||
        icimsCareerPage.test(url),
    },
  },
  {
    id: "workable",
    script: workableRunApplication,
    entry: {
      page: /^https:\/\/apply\.workable\.com\/[^/?#]+\/j\/[^/?#]+\/?(?:[?#].*)?$/,
      form: 'form[data-ui="application-form"]',
      steps: ['a[data-ui="apply-button"]'],
    },
    pattern: RegExp(`^https://apply\\.workable\\.com/`),
  },
  {
    id: "rippling",
    script: ripplingRunApplication,
    entry: {
      page: /^https:\/\/ats\.rippling\.com\/[^/?#]+\/jobs\/[^/?#]+\/?(?:[?#].*)?$/,
      form: "main#main-content form,form#job-application-form",
      steps: ['button[data-testid="Apply now"]'],
    },
    pattern: RegExp(
      `^https?://(?:ats\\.rippling\\.com/[^/]+/jobs(?:/.*|\\?.*|$)|[^/]*\\.rippling-ats\\.com/job/[^/]+(?:/.*)?)`,
    ),
  },
  {
    id: "breezy",
    script: breezyRunApplication,
    entry: {
      page: /^https:\/\/[^/?#]+\.breezy\.hr\/p\/[^/?#]+\/?(?:[?#].*)?$/,
      form: ".application-container",
      steps: ['a[href$="/apply"]'],
    },
    pattern: RegExp(`^https://[^/]*\\.breezy\\.hr/p/[a-z0-9-]+`),
  },
  {
    id: "jazzhr",
    script: jazzhrRunApplication,
    pattern: RegExp(
      `^https?://[^/]+\\.(applytojob|theresumator)\\.com/apply/[^/]+(/[^/]+)?`,
    ),
  },
  {
    id: "ashby",
    script: ashbyRunApplication,
    entry: {
      page: /^https:\/\/jobs\.ashbyhq\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#].*)?$/,
      form: '[aria-labelledby="job-application-form"]',
      steps: [{ find: 'button,[role="button"]', name: "Apply for this Job" }],
    },
    pattern: RegExp(`^https://jobs\\.ashbyhq\\.com/.*`),
  },
  {
    id: "smartrecruiters",
    script: smartrecruitersRunApplication,
    entry: {
      page: /^https:\/\/jobs\.smartrecruiters\.com\/[^/?#]+\/\d{6,}(?:-[^/?#]*)?\/?(?:[?#].*)?$/,
      followLink: true,
      steps: [
        'a.js-oneclick[data-sr-track="apply"]:is([href^="/oneclick-ui/company/"],[href^="https://jobs.smartrecruiters.com/oneclick-ui/company/"])',
      ],
    },
    pattern:
      /^https:\/\/jobs\.smartrecruiters\.com\/(?:oneclick-ui\/company\/[^/]+\/(?:publication|job)\/.*|[^/?#]+\/\d{6,}(?:-[^/?#]*)?\/?(?:[?#].*)?)$/,
  },
  {
    id: "paylocity",
    script: paylocityRunApplication,
    entry: {
      page: /^https:\/\/recruiting\.paylocity\.com\/Recruiting\/Jobs\/Details\/\d+\/?(?:[?#].*)?$/i,
      form: "#pcty-wr-apply-info",
      steps: ['a[href*="/Recruiting/Jobs/Apply/"]'],
    },
    pattern: RegExp(
      `^https://recruiting\\.paylocity\\.com/Recruiting/Jobs/.*`,
      `i`,
    ),
  },
  {
    id: "freshteam",
    script: freshteamRunApplication,
    pattern: RegExp(`^https://[^/]+\\.freshteam\\.com/jobs/[^/]+/[^/]+`),
  },
  {
    id: "dover",
    script: doverRunApplication,
    pattern:
      /^https:\/\/(?:app\.dover\.(?:io|com)\/apply\/.+|jobs\.dover\.com\/[^/?#]+\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/?(?:[?#].*)?)$/,
  },
  {
    id: "pinpoint",
    script: pinpointRunApplication,
    inlineReceipt: true,
    entry: {
      page: { test: (url) => pinpointPosting(url)?.applying === false },
      form: "form#application-form",
      steps: [
        {
          find: 'a[href*="/applications/new"]',
          match: (anchor) => pinpointApplyLink(location.href, anchor.href),
        },
      ],
    },
    selector:
      pinpointFormSelector +
      "," +
      'a[href*="/postings/"][href$="/applications/new"],a[href^="https://app.pinpointhq.com/auth/"]',
    pattern: {
      test: (url) => {
        if (/^https:\/\/[^/]+\.pinpointhq\.com\//.test(url)) return true;
        const posting = pinpointPosting(url);
        return !!posting?.branded && !posting.thanks;
      },
    },
  },
  {
    id: "comeet",
    script: comeetRunApplication,
    auxiliary:
      /^https:\/\/(?:www\.)?comeet\.co(?:m)?\/jobs\/[^?#]+\/social\/?(?:[?#].*)?$/,
    entry: {
      page: /^https:\/\/(?:www\.)?comeet\.co(?:m)?\/jobs\/[^/?#]+\/[^/?#]+\/[^/?#]+\/[^/?#]+\/?(?:[?#].*)?$/,
      form: 'form#applyForm,iframe[title="Job Application form"]',
      steps: ['button#showApplyForm[data-qa="applyButton"]'],
    },
    // Only a hosted posting or its embedded application owns a form flow.
    // Auxiliary endpoints (such as the social widget) cannot publish progress.
    pattern:
      /^https:\/\/(?:www\.)?comeet\.co(?:m)?\/jobs\/(?:[^/?#]+\/[^/?#]+\/apply|[^/?#]+\/[^/?#]+\/[^/?#]+\/[^/?#]+)\/?(?:[?#].*)?$/,
  },
  {
    id: "gusto",
    script: gustoRunApplication,
    entry: {
      page: /^https:\/\/jobs\.gusto\.com\/postings\/[^/?#]+\/?(?:[?#].*)?$/,
      form: "form#job-applicant-form",
      steps: ['a[href$="/applicants/new"]'],
    },
    pattern:
      /^https:\/\/jobs\.gusto\.com\/postings\/[^/?#]+(?:\/applicants(?:\/new)?)?\/?(?:[?#].*)?$/,
  },
  {
    id: "polymer",
    script: polymerRunApplication,
    pattern: RegExp(`^https://jobs\\.polymer\\.co/[^/]+/\\d+(#apply)?$`),
  },
  {
    id: "adp",
    script: adpRunApplication,
    entry: {
      page: /^https:\/\/workforcenow\.adp\.com\/mascsr\//,
      form: '#guestFirstName,[name="loginView"],.personal-step-container,#resumeUploadContainer,.questions-main-container,.applicationvsid-main-container,.self-attestation-container',
      steps: ["button#recruitment_jobDescription_candidateApply"],
    },
    pattern: RegExp(
      `^https://workforcenow\\.adp\\.com/mascsr/.*(\\?.*jobId=\\d+)?`,
    ),
  },
  {
    id: "jobvite",
    script: jobviteRunApplication,
    entry: {
      page: /^https:\/\/jobs\.jobvite\.com\/[^/?#]+\/(?:[^/?#]+\/)?job\/[^/?#]+\/?(?:[?#].*)?$/,
      form: 'form[name="scopeData.applyForm"]',
      steps: ['a[href$="/apply"]'],
    },
    pattern: RegExp(
      `^https://jobs\\.jobvite\\.com/[^/]+(?:/[^/]+)?/job/[^/?#]+(?:/(apply|applyConfirmation))?/?(?:[?#].*)?$`,
    ),
  },
  {
    id: "ultipro",
    script: ultiproRunApplication,
    entry: {
      page: { test: ultiproPosting },
      form: "#OpportunityApply",
      steps: [
        {
          find: 'ukg-button[data-automation="apply-now-button"]',
          shadow: 'button[part="native"]',
        },
      ],
    },
    pattern: RegExp(`^https://[^/]+\\.ultipro\\.(com|ca)(/.*)?$`),
  },
  {
    id: "tesla",
    script: teslaRunApplication,
    entry: {
      page: /^https:\/\/www\.tesla\.com\/careers\/search\/job\/(?!apply\/)[^/?#]+\/?(?:[?#].*)?$/,
      steps: [
        {
          find: 'a[href*="/careers/search/job/apply/"]',
          match(anchor) {
            const id = location.pathname.match(/(?:\/|-)(\d+)\/?$/)?.[1];
            return (
              !!id &&
              anchor.origin === location.origin &&
              !anchor.username &&
              !anchor.password &&
              anchor.pathname.replace(/\/$/, "") ===
                "/careers/search/job/apply/" + id
            );
          },
        },
      ],
    },
    pattern:
      /^https:\/\/www\.tesla\.com\/careers\/search\/job\/(?:apply\/\d+|(?!apply\/)[^/?#]+)\/?(?:[?#].*)?$/,
  },
  {
    id: "tiktok",
    script: tiktokRunApplication,
    entry: {
      page: /^https:\/\/(?:careers\.tiktok\.com|lifeattiktok\.com)\/search\/\d+\/?(?:[?#].*)?$/,
      form: ".emailLogin-formWrap form,.signUp-formWrap form",
      steps: ['button[data-tracking="job-apply-button"]'],
    },
    pattern: RegExp(
      `^https://(careers\\.tiktok\\.com|lifeattiktok\\.com)(/.*)?$`,
    ),
  },
  {
    id: "eightfold",
    script: eightfoldRunApplication,
    // The current career site serves /careers/job/<id> and /careers/apply on
    // eightfold.ai and on a company's own domain; the page structure is the
    // same, so a company domain is recognized by it.
    entry: {
      page: /^https:\/\/[^/?#]+\/careers\/job\/\d+\/?(?:[?#].*)?$/,
      form: "#apply-form-container form",
      steps: [
        'a[href*="/careers/apply?pid="],#EFSmartApplyContainer button[data-test-id="apply-button"]',
      ],
    },
    pattern: RegExp(
      `^https://[a-zA-Z0-9-]+\\.eightfold\\.ai/careers(?:/(?:job/\\d+|apply))?/?(\\?.*)?(#.*)?$`,
    ),
    selector: `#EFSmartApplyContainer,#pcsx a[href*="/careers/apply?pid="],#pcsx #apply-form-container,#pcsx #candidate-auth-v2-modal`,
  },
  {
    id: "seek",
    script: seekRunApplication,
    pattern: RegExp(`^https?://(?:www\\.)?seek\\.com\\.au/job/\\d+(?:/apply)?`),
  },
  {
    id: "bamboohr",
    script: bamboohrRunApplication,
    entry: {
      page: /^https?:\/\/[^/?#]+\.bamboohr\.com\/careers\/\d+\/?(?:[?#].*)?$/,
      form: "form#job-application-form",
      steps: ['button[data-bi-id="careers-site-apply-button"]'],
    },
    pattern: RegExp(`^https?://[^/]*\\.bamboohr\\.com/careers(/.*)?$`),
  },
  {
    id: "phenom",
    script: phenomRunApplication,
    selector: `head[data-ph-id]`,
    pattern: {
      test: (url) =>
        !!radancyPosting(url) || phenomApplication(url)?.step === "hvhapply",
    },
    entry: {
      page: /^https:\/\/[^/?#]+\/[^?#]*\/job\/[^?#]+(?:[?#].*)?$/,
      steps: ['a[data-ph-at-id="apply-link"]'],
      continuation: {
        page: { test: (url) => !!radancyPosting(url) },
        followLink: true,
        steps: [
          {
            find: 'a.job-apply[data-selector-name="job-apply-link"][href]',
            match(anchor) {
              const posting = radancyPosting(location.href);
              return (
                !!posting &&
                anchor.dataset.jobId === posting.job &&
                anchor.dataset.jobOrganizationId === posting.org &&
                anchor.href ===
                  document
                    .querySelector('meta[name="search-job-apply-url"]')
                    ?.getAttribute("content") &&
                phenomApplication(anchor.href)?.step === "apply"
              );
            },
          },
        ],
      },
      // The redirected PHFF wizard does not expose the standard Phenom fields.
      alternate: {
        page: { test: (url) => phenomApplication(url)?.step === "hvhapply" },
        manualPhase: "unsupported-fields",
        steps: [],
      },
    },
  },
  {
    id: "dayforce",
    script: dayforceRunApplication,
    entry: {
      page: /^https?:\/\/[^/?#]+\.dayforcehcm\.com\/[^?#]*\/jobs\/\d+\/?(?:[?#].*)?$/,
      form: '[test-id="manual-application-dayforce-jobs"],#loginForm',
      steps: ['button[test-id="apply-button"]'],
      continuation: {
        page: {
          test(value) {
            const url = new URL(value);
            return (
              /(^|\.)dayforcehcm\.com$/.test(url.hostname) &&
              /\/jobs\/\d+\/apply\/?$/i.test(url.pathname) &&
              url.searchParams.get("flowSelection") === "true"
            );
          },
        },
        form: '[test-id="manual-application-dayforce-jobs"],#loginForm,#registrationForm',
        steps: ['button[type="button"][test-id="apply-without-account"]'],
        action: "continue-entry",
        manualPhase: "choose-application-method",
      },
    },
    pattern: RegExp(`^https?://[^/]*\\.dayforcehcm\\.com(/.*)?$`),
  },
  {
    id: "indeed",
    script: indeedRunApplication,
    pattern: RegExp(`^https://(?:[a-z]{2}\\.)?smartapply\\.indeed\\.com/.*`),
  },
  {
    id: "oracle",
    script: oracleRunApplication,
    inlineReceipt: true,
    entry: {
      page: { test: (url) => oracleJobRoute(url)?.applying === false },
      form: 'input[name="primary-email"]',
      steps: [{ find: 'button,[role="button"]', name: "APPLY NOW" }],
    },
    pattern: { test: (url) => !!oracleJobRoute(url) },
  },
];

export { jobsRunAdapter, jobsAdapterRoutes };
