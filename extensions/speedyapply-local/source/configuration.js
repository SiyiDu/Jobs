import { receiptMatches } from "../src/custom/receipt-sites.js";
// The worker also loads branded postings that advertise this iCIMS URL shape.
// The content route verifies the actual Apply link before any click.
export function icimsCareerPostingHint(url) {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  return (
    page.protocol === "https:" &&
    !page.username &&
    !page.password &&
    /^\/jobs\/\d+\/?$/.test(page.pathname) &&
    page.searchParams.get("icims") === "1"
  );
}

// Static injection is limited to known ATS and job pages.
export const applicationMatches = [
  ...receiptMatches,
  "https://careers.mantech.com/*",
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
  "*://*.seek.com.au/*",
  "*://*.bamboohr.com/*",
  "*://*.dayforcehcm.com/*",
  "*://*.indeed.com/*",
  "*://*.oraclecloud.com/*",
  "*://*.linkedin.com/jobs/*",
];
