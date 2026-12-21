import { ns2CareerPage } from "./successfactors-entry.js";
import { avatureAccountPage } from "./avature-site.js";
import { JobsJobMatch } from "./job-match.js";
import { ultiproHostedOrigin, ultiproTenant } from "./ultipro-account.js";

export const icimsPasswordPage =
  /^https:\/\/login\.icims\.com\/u\/login\/password\/?(?:[?#].*)?$/;

export function signInPlatform(url) {
  if (avatureAccountPage(url)) return "avature";
  const page = new URL(url);
  const host = page.hostname;
  if (/(^|\.)myworkday(?:jobs|site)\.com$/.test(host)) return "workday";
  if (ns2CareerPage(page) || /(^|\.)(?:successfactors|sapsf)\.(?:com|eu)$/.test(host))
    return "successfactors";
  if (/^(?:careers\.tiktok\.com|lifeattiktok\.com)$/.test(host))
    return "tiktok";
  if (/(^|\.)dayforcehcm\.com$/.test(host)) return "dayforce";
  if (/(^|\.)ultipro\.(?:com|ca)$/.test(host)) return "ultipro";
  if (/(^|\.)icims\.com$/.test(host)) return "icims";
  if (/(^|\.)eightfold\.ai$/.test(host)) return "eightfold";
  return "";
}

export function signInScope(url) {
  const page = new URL(url),
    platform = signInPlatform(url);
  if (!platform) return null;
  if (["dayforce", "tiktok"].includes(platform)) return platform;
  if (platform === "workday") {
    // Workdaysite shares hosts: /[locale/]recruiting/<tenant>/<site>/...
    const tenant = page.hostname.endsWith(".myworkdaysite.com")
      ? page.pathname.match(
          /^\/(?:[a-z]{2}-[a-z]{2}\/)?recruiting\/([^/]+)\//i,
        )?.[1]
      : page.hostname.match(/^([^.]+)\.wd\d+\.myworkdayjobs\.com$/)?.[1];
    return tenant ? "workday:" + tenant.toLowerCase() : null;
  }
  if (platform === "successfactors") {
    const company = page.searchParams.get("company");
    return company ? "successfactors:" + company : null;
  }
  if (platform === "ultipro") {
    if (ultiproHostedOrigin(url)) return null;
    const tenant = ultiproTenant(url);
    if (tenant) return JSON.stringify([page.host, "ultipro", tenant]);
  }
  const key = JobsJobMatch?.key(url);
  return (key && JobsJobMatch.companyFromKey(key)) || page.hostname;
}
