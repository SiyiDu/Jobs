import { avaturePage, siemensSoftwarePosting } from "./avature-site.js";
import { citadelPosting } from "./citadel-site.js";
import { JobsJobMatch } from "./job-match.js";
import {
  brandedOraclePosting,
  oracleCareersTenantPosting,
} from "./oracle-site.js";
import { radancyPosting, phenomApplication } from "./phenom-entry.js";
import { pinpointBrandedJobUrl } from "./pinpoint-site.js";
import {
  avatureCareerPosting,
  receiptJobUrl,
  sameReceiptPosting,
  leverReceiptJobUrl,
  oracleCandidateRoute,
  receiptPosting,
  receiptScope,
  paylocityPosting,
} from "./receipt-sites.js";
import { signInScope } from "./sign-in-scope.js";
import { successFactorsPostingKey } from "./successfactors-entry.js";
import {
  ultiproPosting,
  ultiproRegistrationPosting,
  ultiproTenant,
} from "./ultipro-account.js";

// Dover also serves /job/<uuid>, where the path contains no employer name.
// Its UUID identifies the posting across branded, generic and legacy links.
export function doverPosting(url) {
  const id = url?.match(
    /^https:\/\/(?:jobs\.dover\.com\/|app\.dover\.(?:com|io)\/apply\/)[^/?#]+\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:[/?#]|$)/i,
  )?.[1];
  return id ? "dover:posting:" + id.toLowerCase() : "";
}

// An employer or login scope alone cannot identify a posting. Only keep the
// public job identifier, never sign-in parameters, draft IDs or return URLs.
function formPosting(page) {
  const { hostname: host, pathname: path, searchParams } = page;
  if (page.protocol !== "https:" || page.username || page.password) return "";
  const key = (kind, ...parts) => JSON.stringify([host, kind, ...parts]);
  const id = (name) => {
    const values = searchParams.getAll(name);
    return values.length === 1 && /^[\w.-]+$/.test(values[0]) ? values[0] : "";
  };
  if (host === "recruiting.paylocity.com")
    return JobsJobMatch.key(paylocityPosting(page.href)?.jobUrl) || "";
  if (id("uid")) {
    const posting = receiptPosting(page.href);
    if (posting?.site === "comeet")
      return key("comeet", posting.id.toLowerCase());
  }
  if (host === "jobs.jobvite.com") {
    const match = path.match(/^\/([^/]+)\/(?:[^/]+\/)?job\/([^/]+)(?:\/|$)/);
    if (match) return key("jobvite", match[1], match[2]);
  }
  if (
    host === "jobs.gusto.com" ||
    host === "jobs.polymer.co" ||
    /\.rippling-ats\.com$/.test(host)
  ) {
    const base = path.match(
      /^\/(?:postings\/[^/]+|[^/]+\/\d+|job\/[^/]+)(?=\/|$)/,
    )?.[0];
    if (base) return key("path", base);
  }
  if (citadelPosting.test(page.href))
    return key("path", path.replace(/\/$/, ""));
  if (
    ultiproTenant(page.href) &&
    /\/(?:OpportunityApply|QuickApply|OpportunityDetail)\/?$/i.test(path) &&
    id("opportunityId")
  )
    return JobsJobMatch.key(
      page.origin +
        path.replace(/\/[^/]+\/?$/, "/OpportunityDetail") +
        "?opportunityId=" +
        id("opportunityId"),
    );
  if (host === "workforcenow.adp.com" && id("jobId"))
    return key("adp", id("cid"), id("jobId"));
  // Employer-hosted Phenom and Eightfold forms use the same posting
  // parameters on different steps, including on custom domains.
  if (id("jobSeqNo")) return key("phenom", id("jobSeqNo"));
  const posting = path.match(/^\/careers\/job\/(\d+)\/?$/i)?.[1];
  const pid = posting || (/^\/careers\/apply(?:\/|$)/i.test(path) && id("pid"));
  if (pid && /^\d+$/.test(pid))
    return JobsJobMatch.key(page.origin + "/careers/job/" + pid);
  return "";
}

// Only replace the generic URL fallback for a posting. The service's job
// identity and existing platform-specific keys stay unchanged.
export function runJobKey(url) {
  const key = JobsJobMatch.key(url);
  const postingKey = successFactorsPostingKey(url);
  return postingKey && key && JSON.parse(key)[1] === "exact" ? postingKey : key;
}

export function applicationScope(url) {
  const page = new URL(url);
  // Use the published tenant mapping only inside the run. The board and
  // receipt ledger keep their own public posting keys.
  const tenantPosting = oracleCareersTenantPosting(page);
  if (tenantPosting) return applicationScope(tenantPosting);
  const oracleSite = oracleCandidateRoute(url)?.site;
  if (siemensSoftwarePosting(url)) {
    const company = "https://jobs.siemens.com";
    return {
      company,
      queueScope: company,
      host: page.host,
      job: runJobKey(url),
    };
  }
  const phenom = phenomApplication(url);
  if (phenom || radancyPosting(url)) {
    const company = "disneycareers.com";
    return {
      queueScope: company,
      company,
      host: page.host,
      job: phenom
        ? JSON.stringify([page.host, "phenom", phenom.id])
        : runJobKey(url),
    };
  }
  if (avaturePage(url) || avatureCareerPosting(url)) {
    const site = receiptScope(url);
    return {
      queueScope: site,
      company: site,
      host: page.host,
      job: JobsJobMatch.key(receiptPosting(url)?.jobUrl) || "",
    };
  }
  const ukg = ultiproRegistrationPosting(page) || ultiproPosting(url);
  const lever =
    leverReceiptJobUrl(url) || leverReceiptJobUrl(url, "already-received");
  let key = runJobKey(ukg || lever || url);
  if (key && JSON.parse(key)[1] === "path") {
    const receipt = receiptJobUrl(url);
    if (receipt) key = runJobKey(receipt);
  }
  const dayforceTenant =
    /(^|\.)dayforcehcm\.com$/.test(page.hostname) &&
    page.pathname.match(/^\/[^/]+\/([^/]+)\/candidateportal(?:\/|$)/)?.[1];
  const account = signInScope(ukg || url);
  const sapReq =
    account?.startsWith("successfactors:") &&
    page.searchParams.get("career_job_req_id");
  const company = key && JobsJobMatch.companyFromKey(key);
  const kind = key && JSON.parse(key)[1];
  const hasJob =
    ukg ||
    brandedOraclePosting(page) ||
    pinpointBrandedJobUrl(url) ||
    (kind !== "exact" && (kind !== "path" || company || dayforceTenant));
  return {
    queueScope:
      account && !["dayforce"].includes(account)
        ? account
        : company ||
          (dayforceTenant ? "dayforce:" + dayforceTenant : page.host),
    ...(oracleSite ? { oracleSite } : {}),
    ...(sapReq && /^\d+$/.test(sapReq) ? { sapReq } : {}),
    job: doverPosting(url) || (key && hasJob ? key : formPosting(page)),
    company:
      (account && account !== "dayforce" ? account : "") ||
      company ||
      (dayforceTenant ? JSON.stringify(["dayforce", dayforceTenant]) : ""),
    host: page.host,
  };
}
const accountSite = (host) =>
  /(^|\.)dayforcehcm\.com$/.test(host)
    ? "dayforce"
    : /^(careers\.tiktok\.com|lifeattiktok\.com)$/.test(host)
      ? "tiktok"
      : "";
// Sign-in and account pages carry no posting identity; within one site they
// still belong to the application that led there. A tab Jobs opened belongs
// to the first employer it reaches.
export function sameApplication(record, current) {
  if (
    record.oracleSite &&
    current.oracleSite &&
    record.oracleSite !== current.oracleSite
  )
    return false;
  if (record.sapReq && current.sapReq && record.sapReq !== current.sapReq)
    return false;
  if (
    record.state === "" &&
    (!record.host || (!current.job && !current.sapReq))
  )
    return true;
  if (current.job?.startsWith("dover:posting:") && record.job === current.job)
    return true;
  // Jobs on older UKG pages can return to a tenantless URL on their own board.
  if (
    record.host === current.host &&
    /^recruiting\d*\.ultipro\.(?:com|ca)$/.test(current.host) &&
    [record.company, current.company].includes(current.host)
  )
    return true;
  if (record.company && current.company)
    return record.company === current.company;
  // The top page and its form can use different aliases of the same ATS.
  // Compare their canonical posting keys before falling back to raw hosts.
  if (record.job && record.job === current.job) return true;
  return (
    record.host === current.host ||
    (!!accountSite(record.host) &&
      accountSite(record.host) === accountSite(current.host))
  );
}

// A path key includes presentation details (title, confirmation route).
// Use the receipt resolver's posting identity before discarding the run.
// Other key types already have their own requisition or tenant semantics.
export function differentJob(record, job) {
  if (!record?.job || !job || record.entered === job) return false;
  const previous = normalizedRunJob(record);
  if (previous === job) return false;
  if (!previous.startsWith('["') || !job.startsWith('["')) return true;
  const before = JSON.parse(previous);
  const after = JSON.parse(job);
  const [host, kind, path] = before;
  const [nextHost, nextKind, nextPath] = after;
  if (
    kind === nextKind &&
    kind === "tiktok" &&
    accountSite(host) === "tiktok" &&
    accountSite(nextHost) === "tiktok"
  )
    return path !== nextPath;
  if (kind === nextKind && kind === "workday") {
    const alias = ([domain, , ...parts]) => {
      const match = domain.match(
        /^(?:([^.]+)\.)?(wd\d+)\.myworkday(jobs|site)\.com$/,
      );
      if (!match || !!match[1] !== (match[3] === "jobs")) return null;
      const tenant = match[1] || parts.shift();
      return tenant && parts.length === 1
        ? JSON.stringify([match[2], tenant.toLowerCase(), parts[0]])
        : null;
    };
    const identity = alias(before);
    if (identity && identity === alias(after)) return false;
  }
  return !(
    kind === "path" &&
    nextKind === "path" &&
    host === nextHost &&
    sameReceiptPosting("https://" + host + path, "https://" + host + nextPath)
  );
}
// Older builds stored the guest form's path as a separate Dayforce job.
export function normalizedRunJob(record) {
  if (accountSite(record.host) !== "dayforce" || !record.job) return record.job;
  const [host, kind, path] = JSON.parse(record.job);
  if (kind === "path" && path?.endsWith("/apply/manualApplication"))
    return JobsJobMatch.key(`https://${host}${path}`);
  return record.job;
}

// Decide before a site callback sees the replacement DOM. An account or
// receipt without a job ID is allowed to finish the existing handoff.
export function switchedPosting(opened, url) {
  if (opened === url) return false;
  const next = applicationScope(url);
  if (!next.job && !next.sapReq) return false;
  const before = applicationScope(opened);
  return (
    (!before.job && !before.sapReq) ||
    differentJob(before, next.job) ||
    !sameApplication(before, next)
  );
}
