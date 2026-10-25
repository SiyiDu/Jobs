import { JobsPageSession } from "../../src/custom/control-content.js";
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
import { paylocityRunApplication } from "./adapters/paylocity.js";
import { phenomRunApplication } from "./adapters/phenom.js";
import { pinpointRunApplication } from "./adapters/pinpoint.js";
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
function jobsRunAdapter({ id, script }, options) {
  // The route owns its protocol identity; JavaScript names are only for debugging.
  return JobsPageSession.run(script, { ...options, jobsAdapterId: id });
}
var jobsAdapterRoutes = [
  {
    id: "workday",
    script: workdayRunApplication,
    pattern: RegExp(`^https?://[^/?#]*\\.(myworkdayjobs|myworkdaysite)\\.com/`),
  },
  {
    id: "greenhouse",
    script: greenhouseRunApplication,
    receipt: greenhouseConfirmationJobUrl,
    observeReceipt: greenhouseObserveConfirmation,
    pattern: RegExp(
      `^https?://(job-boards|boards)\\.(eu\\.)?greenhouse\\.io/.*`,
    ),
  },
  {
    id: "lever",
    script: leverRunApplication,
    pattern: RegExp(`^https?://jobs(?:\\.[a-z]+)?\\.lever\\.co/[^/]+/[^/]+/.*`),
  },
  {
    id: "successfactors",
    script: successfactorsRunApplication,
    pattern: RegExp(
      `^https?://(?:[^/?#]*\\.)?(?:successfactors|sapsf)\\.(?:com|eu)/.*`,
    ),
  },
  {
    id: "icims",
    script: icimsRunApplication,
    pattern: RegExp(`^https?://[^/?#]+\\.icims\\.(com|eu)/.*`),
  },
  {
    id: "workable",
    script: workableRunApplication,
    pattern: RegExp(`^https://apply\\.workable\\.com/`),
  },
  {
    id: "rippling",
    script: ripplingRunApplication,
    pattern: RegExp(
      `^https?://(?:ats\\.rippling\\.com/[^/]+/jobs(?:/.*|\\?.*|$)|[^/]*\\.rippling-ats\\.com/job/[^/]+(?:/.*)?)`,
    ),
  },
  {
    id: "breezy",
    script: breezyRunApplication,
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
    pattern: RegExp(`^https://jobs\\.ashbyhq\\.com/.*`),
  },
  {
    id: "smartrecruiters",
    script: smartrecruitersRunApplication,
    pattern: RegExp(
      `^https://jobs\\.smartrecruiters\\.com/oneclick-ui/company/[^/]+/(publication|job)/.*`,
    ),
  },
  {
    id: "paylocity",
    script: paylocityRunApplication,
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
    pattern: RegExp(`^https://app\\.dover\\.(io|com)/apply/.+`),
  },
  {
    id: "pinpoint",
    script: pinpointRunApplication,
    pattern: RegExp(`^https://[^/]+\\.pinpointhq\\.com/.*`),
  },
  {
    id: "comeet",
    script: comeetRunApplication,
    pattern: RegExp(`^https://www\\.comeet\\.co/jobs/.*/apply.*`),
  },
  {
    id: "gusto",
    script: gustoRunApplication,
    pattern: RegExp(
      `^https://jobs\\.gusto\\.com/postings/[^/]+/applicants(/new)?$`,
    ),
  },
  {
    id: "polymer",
    script: polymerRunApplication,
    pattern: RegExp(`^https://jobs\\.polymer\\.co/[^/]+/\\d+(#apply)?$`),
  },
  {
    id: "adp",
    script: adpRunApplication,
    pattern: RegExp(
      `^https://workforcenow\\.adp\\.com/mascsr/.*(\\?.*jobId=\\d+)?`,
    ),
  },
  {
    id: "jobvite",
    script: jobviteRunApplication,
    pattern: RegExp(
      `^https://jobs\\.jobvite\\.com/[^/]+(?:/[^/]+)?/job/[^/]+/(apply|applyConfirmation)(\\?.*)?$`,
    ),
  },
  {
    id: "ultipro",
    script: ultiproRunApplication,
    pattern: RegExp(`^https://[^/]+\\.ultipro\\.(com|ca)(/.*)?$`),
  },
  {
    id: "tesla",
    script: teslaRunApplication,
    pattern: RegExp(
      `^https://www\\.tesla\\.com/careers/search/job/apply/\\d+$`,
    ),
  },
  {
    id: "tiktok",
    script: tiktokRunApplication,
    pattern: RegExp(
      `^https://(careers\\.tiktok\\.com|lifeattiktok\\.com)(/.*)?$`,
    ),
  },
  {
    id: "eightfold",
    script: eightfoldRunApplication,
    pattern: RegExp(
      `^https://[a-zA-Z0-9-]+\\.eightfold\\.ai/careers(\\?.*)?(#.*)?$`,
    ),
    selector: `#EFSmartApplyContainer`,
  },
  {
    id: "seek",
    script: seekRunApplication,
    pattern: RegExp(`^https?://(?:www\\.)?seek\\.com\\.au/job/\\d+(?:/apply)?`),
  },
  {
    id: "bamboohr",
    script: bamboohrRunApplication,
    pattern: RegExp(`^https?://[^/]*\\.bamboohr\\.com/careers(/.*)?$`),
  },
  { id: "phenom", script: phenomRunApplication, selector: `head[data-ph-id]` },
  {
    id: "dayforce",
    script: dayforceRunApplication,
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
    pattern: RegExp(
      `^https://[^/]+\\.oraclecloud\\.com/hcmUI/CandidateExperience/[^/]+/sites/[^/]+/job/[^/]+/apply(?:/|$)`,
      "i",
    ),
  },
];

export { jobsRunAdapter, jobsAdapterRoutes };
