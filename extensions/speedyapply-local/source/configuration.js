import { eightfoldPostingHint } from "../src/custom/availability-context.js";
import {
  avatureCustomHosts,
  siemensSoftwarePosting,
} from "../src/custom/avature-site.js";
import { receiptMatches } from "../src/custom/receipt-sites.js";
import { icimsCareerPosting } from "../src/custom/icims-entry.js";
import { qualcommApplyMatch } from "../src/custom/eightfold-site.js";
import { greenhouseCareerPostingHint } from "../src/custom/greenhouse-hosted-form.js";
import { citadelPosting } from "../src/custom/citadel-site.js";
import {
  ns2CareerHost,
  successFactorsPostingHint,
} from "../src/custom/successfactors-entry.js";

// A jobs subdomain may omit the iCIMS marker on a site-prefixed posting.
// The content route verifies the actual Apply link before any click.
function icimsCareerPostingHint(url) {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  const posting = icimsCareerPosting(page);
  if (!posting) return false;
  const marker = page.searchParams.get("icims");
  return (
    marker === "1" ||
    (marker === null &&
      !!posting.site &&
      /^(?:jobs|careers)\./.test(page.hostname))
  );
}

// Both first load and reconnect inspect the same branded top documents.
// A URL hint alone cannot start an application.
export function careerPostingHint(url) {
  return (
    eightfoldPostingHint.test(url) ||
    icimsCareerPostingHint(url) ||
    !!siemensSoftwarePosting(url) ||
    greenhouseCareerPostingHint(url) ||
    citadelPosting.test(url) ||
    successFactorsPostingHint(url)
  );
}

// Static injection is limited to known ATS and job pages.
export const applicationMatches = [
  ...receiptMatches,
  "https://app.careerpuck.com/job-board/*",
  "https://www.disneycareers.com/*/job/*",
  "https://join.disneycareers.com/global/en/hvhapply*",
  ...Object.keys(avatureCustomHosts).map((host) => `https://${host}/*`),
  "https://account.amazon.jobs/*",
  "https://amazon.jobs/*",
  "https://www.amazon.jobs/*",
  "*://*.myworkdayjobs.com/*",
  "*://*.myworkdaysite.com/*",
  "*://*.greenhouse.io/*",
  "*://*.lever.co/*",
  "*://*.successfactors.com/*",
  "*://*.successfactors.eu/*",
  "*://*.sapsf.com/*",
  "*://*.sapsf.eu/*",
  `https://${ns2CareerHost}/career*`,
  "*://*.icims.com/*",
  "*://*.icims.eu/*",
  "*://apply.workable.com/*",
  "*://*.rippling.com/*",
  "*://*.rippling-ats.com/*",
  "*://*.breezy.hr/*",
  "*://*.applytojob.com/*",
  "*://*.theresumator.com/*",
  "*://jobs.ashbyhq.com/*",
  "*://*.smartrecruiters.com/*",
  "*://*.paylocity.com/*",
  "*://*.freshteam.com/*",
  "*://app.dover.io/*",
  "*://app.dover.com/*",
  "https://jobs.dover.com/*",
  "*://*.pinpointhq.com/*",
  "*://*.comeet.co/*",
  "*://*.comeet.com/*",
  "*://jobs.gusto.com/*",
  "*://jobs.polymer.co/*",
  "*://workforcenow.adp.com/*",
  "*://jobs.jobvite.com/*",
  "*://*.ultipro.com/*",
  "*://*.ultipro.ca/*",
  "*://www.tesla.com/careers/*",
  "*://careers.tiktok.com/*",
  "*://lifeattiktok.com/*",
  "*://*.eightfold.ai/*",
  qualcommApplyMatch,
  "*://*.seek.com.au/*",
  "*://*.bamboohr.com/*",
  "*://*.dayforcehcm.com/*",
  "*://*.indeed.com/*",
  "*://*.oraclecloud.com/*",
  "*://*.linkedin.com/jobs/*",
];
