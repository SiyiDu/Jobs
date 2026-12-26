import {
  avatureCustomHosts,
  avaturePage,
  avaturePipelinePage,
} from "./avature-site.js";
import {
  brandedOraclePosting,
  oracleCareersTenantPosting,
  oracleJobRoute,
} from "./oracle-site.js";
import { pinpointBrandedHost, pinpointPosting } from "./pinpoint-site.js";

export const RECEIPT_WINDOW_MS = 30 * 60 * 1000;

// Receipt-only entry points, in current posting-volume order. No fill routes.
export const receiptMatches = [
  "https://*.avature.net/*",
  "https://jobs.ea.com/*",
  "https://jobs.intuit.com/*",
  "https://*.taleo.net/careersection/*",
  "https://www.janestreet.com/join-jane-street/*",
  "https://jobs.bytedance.com/*",
  "https://joinbytedance.com/*",
  "https://www.joinbytedance.com/*",
  "https://*.yello.co/*",
  "https://www.metacareers.com/*",
  "https://metacareers.com/*",
  "https://*.brassring.com/*",
  "https://www.google.com/about/careers/applications/*",
  "https://www.google.com/about/careers/applications/",
  "https://careers.google.com/*",
  "https://apply.careers.microsoft.com/*",
  `https://${pinpointBrandedHost}/*`,
  "https://career.innovativesystems.com/*",
  "https://www.nimbleway.com/open-position*",
  "https://careers.oracle.com/*",
];

function parsed(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export function avatureCareerPosting(value) {
  const page = avaturePage(value);
  if (page?.step === "detail" && page.key !== "pipelineId") return true;
  const url = parsed(value);
  return (
    url?.origin === "https://jobs.intuit.com" &&
    /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?job\/[^/]+\/[^/]+\/\d+\/\d+\/?$/i.test(
      url.pathname,
    )
  );
}

export function avatureCareerMethods(value) {
  const page = avaturePage(value);
  return page?.key === "jobId" && page.step === "applicationmethods"
    ? page.id
    : null;
}

// The branded posting ID and the ATS requisition are in different namespaces.
// Only an observed Apply control can link them.
export function avatureCareerApplyLink(source, target) {
  const from = avaturePage(source);
  if (from?.step === "detail" && from.key !== "pipelineId") {
    const to = avaturePage(target);
    return (
      to?.portal === from.portal &&
      to.id === from.id &&
      (to.step === "applicationmethods" || to.step === "login")
    );
  }
  return (
    avatureCareerPosting(source) &&
    parsed(target)?.origin === "https://intuit.avature.net" &&
    avaturePipelinePage(target)?.step === "jobapplication"
  );
}

export function leverReceiptJobUrl(value, outcome = "thanks") {
  const url = parsed(value);
  if (!url || !/^jobs(?:\.[a-z]+)?\.lever\.co$/.test(url.hostname)) return "";
  const match = url.pathname.match(
    /^(\/[^/]+\/[^/]+)\/(thanks|already-received)\/?$/,
  );
  return match?.[2] === outcome ? url.origin + match[1] : "";
}

export function ashbyApplicationJobUrl(value) {
  const url = parsed(value);
  const match =
    url?.origin === "https://jobs.ashbyhq.com" &&
    url.pathname.match(/^(\/[^/]+\/[^/]+)\/application\/?$/);
  return match ? url.origin + match[1] : "";
}

export function ashbyReceiptPosting(value) {
  const apply = ashbyApplicationJobUrl(value);
  if (apply) return apply;
  try {
    const url = new URL(value);
    return url.origin === "https://jobs.ashbyhq.com" &&
      /^\/[^/]+\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(
        url.pathname,
      )
      ? url.origin + url.pathname.replace(/\/$/, "")
      : "";
  } catch {
    return "";
  }
}

export function breezyReceiptJobUrl(value) {
  const url = parsed(value);
  if (!url || !/^[^.]+\.breezy\.hr$/.test(url.hostname)) return "";
  const match = url.pathname.match(/^(\/p\/[a-z0-9-]+)\/apply\/submitted\/?$/i);
  return match ? url.origin + match[1] : "";
}

export function icimsReceiptJobUrl(value) {
  const url = parsed(value);
  if (
    !url ||
    !/\.icims\.(?:com|eu)$/.test(url.hostname) ||
    url.searchParams.get("mode") !== "submit_apply" ||
    !/^\/jobs\/\d+\/(?:[^/]+\/)?job\/?$/.test(url.pathname)
  )
    return "";
  return url.origin + url.pathname.replace(/\/$/, "");
}

export function pinpointReceiptJobUrl(value) {
  const posting = pinpointPosting(value);
  return posting?.thanks && (posting.hosted || posting.branded)
    ? posting.jobUrl
    : "";
}

export function paylocityPosting(value) {
  const url = parsed(value);
  if (url?.origin !== "https://recruiting.paylocity.com") return null;
  const match = url.pathname.match(
    /^\/Recruiting\/Jobs\/(Details|Apply|Success)\/(\d+)(?:\/[^/]+)?\/?$/i,
  );
  return match
    ? {
        jobUrl: url.origin + "/Recruiting/Jobs/Details/" + match[2],
        success: match[1].toLowerCase() === "success",
      }
    : null;
}

export function paylocityReceiptJobUrl(value) {
  const posting = paylocityPosting(value);
  return posting?.success ? posting.jobUrl : "";
}

// The completion route can attest a transition from an application form.
// Candidate Home still needs a receipt in its content.
export const workdayCompletionPath = /\/jobTasks\/completed\/application\/?$/i;
export const workdayReceiptPath =
  /\/(?:userHome|jobTasks\/completed\/application)\/?$/i;
// Signed-out applicants can land on the career site root before sign-in.
// This ID belongs to an application, never to the posting being matched.
export function workdayApplicationLanding(url) {
  if (
    url.protocol !== "https:" ||
    !/(^|\.)myworkday(?:jobs|site)\.com$/.test(url.hostname) ||
    !/^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:recruiting\/[^/]+\/)?[^/]+\/?$/i.test(
      url.pathname,
    )
  )
    return false;
  const ids = url.searchParams.getAll("Job_Application_ID");
  return ids.length === 1 && !!ids[0].trim();
}
export function isWorkdayReceipt(value) {
  const url = parsed(value);
  return (
    !!url &&
    /(^|\.)myworkday(?:jobs|site)\.com$/.test(url.hostname) &&
    (workdayReceiptPath.test(url.pathname) || workdayApplicationLanding(url))
  );
}
export function workdayReceiptMatchesAttempt(value, jobUrl) {
  const page = parsed(value),
    job = parsed(jobUrl);
  if (!isWorkdayReceipt(value) || !job || page.origin !== job.origin)
    return false;
  const jobStart = job.pathname.indexOf("/job/");
  if (jobStart < 0) return false;
  // Keep recruiting tenants and career sites separate on shared hosts. Locale
  // changes within the same site do not change the application identity.
  const scope = (path) =>
    path.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/)/i, "").toLowerCase();
  return (
    scope(page.pathname.replace(workdayReceiptPath, "").replace(/\/$/, "")) ===
    scope(job.pathname.slice(0, jobStart))
  );
}

export function oracleCandidateRoute(value) {
  const url = parsed(value);
  if (!url || !/\.oraclecloud\.com$/.test(url.hostname)) return null;
  const path = url.pathname.match(
    /^\/hcmUI\/CandidateExperience\/[^/]+\/sites\/([^/]+)\/(?:(my-profile)|(?:job|jobs\/preview)\/(\d+)(?:\/(?:easy-)?apply(?:\/.*)?)?)\/?$/i,
  );
  return path
    ? {
        origin: url.origin,
        site: path[1].toLowerCase(),
        profile: !!path[2],
        id: path[3] || "",
      }
    : null;
}

export function isOracleProfileReceipt(value) {
  return oracleCandidateRoute(value)?.profile === true;
}

export function isCandidateReceiptPage(value) {
  return isWorkdayReceipt(value) || isOracleProfileReceipt(value);
}

export function receiptSite(value) {
  const url = parsed(value);
  if (!url) return "";
  const h = url.hostname,
    p = url.pathname;
  if (
    /(^|\.)avature\.net$/.test(h) ||
    Object.hasOwn(avatureCustomHosts, h) ||
    ["jobs.ea.com", "jobs.intuit.com"].includes(h)
  )
    return "avature";
  if (/(^|\.)taleo\.net$/.test(h) && p.startsWith("/careersection/"))
    return "taleo";
  if (h === "www.janestreet.com" && p.startsWith("/join-jane-street/"))
    return "janestreet";
  if (
    [
      "jobs.bytedance.com",
      "joinbytedance.com",
      "www.joinbytedance.com",
    ].includes(h)
  )
    return "bytedance";
  if (/(^|\.)yello\.co$/.test(h)) return "yello";
  if (["www.metacareers.com", "metacareers.com"].includes(h)) return "meta";
  if (/(^|\.)brassring\.com$/.test(h)) return "brassring";
  if (
    (h === "www.google.com" && p.startsWith("/about/careers/applications/")) ||
    h === "careers.google.com"
  )
    return "google";
  if (h === "apply.careers.microsoft.com") return "eightfold";
  if (h === pinpointBrandedHost) return "pinpoint";
  if (h === "career.innovativesystems.com") return "jazzhr";
  if (h === "www.nimbleway.com" && p === "/open-position") return "comeet";
  if (h === "careers.oracle.com" || oracleCandidateRoute(value))
    return "oracle";
  return "";
}

// Tenant origins remain separate even when they share an ATS product.
export function receiptScope(value) {
  const url = parsed(value),
    site = receiptSite(value);
  if (!url || !site) return "";
  if (site === "brassring") {
    const partner = url.searchParams.get("partnerid"),
      tenant = url.searchParams.get("siteid");
    return /^\d+$/.test(partner || "") && /^\d+$/.test(tenant || "")
      ? url.origin + "/" + partner + "/" + tenant
      : "";
  }
  if (["bytedance", "meta", "google"].includes(site)) return site;
  const tenantPosting = site === "oracle" && oracleCareersTenantPosting(url);
  if (tenantPosting) return new URL(tenantPosting).origin;
  if (["jobs.intuit.com", "intuit.avature.net"].includes(url.hostname))
    return "intuit-avature";
  return url.origin;
}

export function receiptPosting(value) {
  const url = parsed(value),
    site = receiptSite(value);
  if (!url || !site) return null;
  const p = url.pathname,
    q = url.searchParams;
  let id = "",
    jobUrl = "";
  if (site === "avature") {
    const page = avaturePage(value);
    if (
      page?.key === "folderId" ||
      page?.step === "login" ||
      avatureCustomHosts[url.hostname] === "externaljobs"
    ) {
      return page
        ? {
            site,
            id: page.id,
            jobUrl: page.jobUrl,
            scope: receiptScope(value),
          }
        : null;
    }
    const detail = p.match(/^(.*\/)(?:JobDetail)\/(?:[^/]+\/)?(\d+)\/?$/i);
    const application = p.match(
      /^(.*\/)(?:Application\w*|JobApplication|Register)\/?$/i,
    );
    id = detail?.[2] || q.get("jobId") || q.get("pipelineId") || "";
    if (detail) jobUrl = url.origin + p;
    else if (application && /^\d+$/.test(id))
      jobUrl = url.origin + application[1] + "JobDetail/" + id;
    if (url.hostname === "jobs.intuit.com") {
      id = p.match(/\/job\/.*\/(\d+)\/?$/)?.[1] || "";
      if (id) jobUrl = url.origin + p;
    }
  } else if (site === "taleo") {
    id = q.get("job") || "";
    const section = p.match(/^\/careersection\/([^/]+)\//)?.[1];
    if (section && /^[a-z\d_-]+$/i.test(id))
      jobUrl =
        url.origin +
        "/careersection/" +
        section +
        "/jobdetail.ftl?job=" +
        encodeURIComponent(id);
  } else if (site === "janestreet") {
    id =
      p.match(/^\/join-jane-street\/(?:apply|position)\/(\d+)\/?$/)?.[1] || "";
    if (id) jobUrl = url.origin + "/join-jane-street/position/" + id;
  } else if (site === "bytedance") {
    id = p.match(/\/(?:position|resume|search)\/(\d+)(?:\/|$)/)?.[1] || "";
    if (id) jobUrl = "https://jobs.bytedance.com/en/position/" + id + "/detail";
  } else if (site === "yello") {
    id = p.match(/^\/jobs\/([a-z\d_-]+)(?:\/|$)/i)?.[1] || "";
    if (id)
      jobUrl =
        url.origin +
        "/jobs/" +
        id +
        (q.get("job_board_id")
          ? "?job_board_id=" + encodeURIComponent(q.get("job_board_id"))
          : "");
  } else if (site === "meta") {
    id = p.match(/^\/(?:jobs|profile\/job_details)\/(\d+)(?:\/|$)/)?.[1] || "";
    if (id) jobUrl = "https://www.metacareers.com/jobs/" + id;
  } else if (site === "brassring") {
    id = q.get("jobid") || q.get("JobId") || "";
    const partner = q.get("partnerid"),
      tenant = q.get("siteid");
    if (
      /^\d+$/.test(id) &&
      /^\d+$/.test(partner || "") &&
      /^\d+$/.test(tenant || "")
    )
      jobUrl =
        url.origin +
        "/TGnewUI/Search/home/HomeWithPreLoad?partnerid=" +
        partner +
        "&siteid=" +
        tenant +
        "&PageType=JobDetails&jobid=" +
        id;
  } else if (site === "google") {
    // Result URLs may have a title slug; application UUIDs are not job IDs.
    id =
      p.match(/\/results\/(\d+)(?:[-/]|$)/)?.[1] ||
      p.match(/\/apply\/(\d+)(?:\/|$)/)?.[1] ||
      "";
    if (id)
      jobUrl =
        "https://www.google.com/about/careers/applications/jobs/results/" + id;
  } else if (site === "eightfold") {
    id = p.match(/\/careers\/job\/(\d+)(?:\/|$)/)?.[1] || q.get("pid") || "";
    if (/^\d+$/.test(id)) jobUrl = url.origin + "/careers/job/" + id;
  } else if (site === "pinpoint") {
    const posting = pinpointPosting(value);
    id = posting?.id || "";
    jobUrl = posting?.jobUrl || "";
  } else if (site === "jazzhr") {
    const path = p.match(/^(\/apply\/([a-z\d]+)\/[^/]+)(?:\/|$)/i);
    id = path?.[2] || "";
    if (path) jobUrl = url.origin + path[1];
  } else if (site === "comeet") {
    const ids = q.getAll("uid");
    if (ids.length === 1 && /^[a-z\d.]+$/i.test(ids[0])) {
      id = ids[0];
      jobUrl = url.origin + p + "?uid=" + id;
    }
  } else if (site === "oracle") {
    const branded = oracleCareersTenantPosting(url);
    if (branded) {
      id = branded.slice(branded.lastIndexOf("/") + 1);
      jobUrl = branded;
    } else if (url.hostname === "careers.oracle.com") {
      const path = (
        brandedOraclePosting(url) ? p : url.hash.replace(/^#/, "/") || p
      ).match(/^(.*\/sites\/[^/]+\/job\/(\d+))(?:\/|$)/);
      id = path?.[2] || "";
      if (path) jobUrl = url.origin + path[1];
    } else {
      id = oracleCandidateRoute(value)?.id || "";
      if (id) jobUrl = oracleJobRoute(value)?.postingUrl || "";
    }
  }
  return id && jobUrl ? { site, id, jobUrl, scope: receiptScope(value) } : null;
}

export function sameReceiptPosting(a, b) {
  const left = receiptPosting(a),
    right = receiptPosting(b);
  return (
    (!!left &&
      !!right &&
      !!left.scope &&
      left.scope === right.scope &&
      left.id === right.id) ||
    sameJazzhrPosting(a, b) ||
    sameDayforcePosting(a, b)
  );
}

export function dayforcePosting(value) {
  const url = parsed(value);
  if (url?.origin !== "https://jobs.dayforcehcm.com") return null;
  const match = url.pathname.match(
    /^(\/(?:[a-z]{2}-[a-z]{2}\/)?([^/]+\/[^/]+\/jobs\/\d+))(\/apply(?:\/(?:manualApplication|success))?)?\/?$/i,
  );
  return match
    ? {
        jobUrl: url.origin + match[1],
        pathWithoutLocale: match[2],
        success: match[3]?.toLowerCase() === "/apply/success",
      }
    : null;
}

export function sameDayforcePosting(a, b) {
  const path = dayforcePosting(a)?.pathWithoutLocale;
  return !!path && path === dayforcePosting(b)?.pathWithoutLocale;
}

// JazzHR keeps its public posting token when navigating to /apply/confirm/.
// Preserve the original application URL from the tab's submit attempt; the
// token alone cannot reconstruct the posting's title slug.
export function jazzhrPosting(value) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !/^[^.]+\.(?:applytojob|theresumator)\.com$/.test(url.hostname)
    )
      return null;
    const confirmation = url.pathname.match(
      /^\/apply\/confirm\/([a-z\d]{6,64})\/?$/i,
    );
    const posting = url.pathname.match(
      /^\/apply\/([a-z\d]{6,64})(?:\/[^/]+)?\/?$/i,
    );
    const id = confirmation?.[1] || posting?.[1];
    if (!id || id === "confirm") return null;
    return {
      origin: url.origin,
      id,
      confirmation: !!confirmation,
      jobUrl: url.origin + "/apply/" + id,
    };
  } catch {
    return null;
  }
}
export function sameJazzhrPosting(a, b) {
  const left = jazzhrPosting(a),
    right = jazzhrPosting(b);
  return (
    !!left && !!right && left.origin === right.origin && left.id === right.id
  );
}
export function bamboohrPostingUrl(value) {
  const url = parsed(value);
  const id = url?.pathname.match(/^\/careers\/(\d+)\/?$/)?.[1];
  return id && url.hostname.endsWith(".bamboohr.com")
    ? url.origin + "/careers/" + id
    : "";
}

export function workableApplicationJobUrl(value) {
  const url = parsed(value);
  const match =
    url?.origin === "https://apply.workable.com" &&
    url.pathname.match(/^(\/[^/]+\/j\/[^/]+)\/apply\/?$/);
  return match ? url.origin + match[1] + "/" : "";
}

// Receipt-only support does not start an autofill adapter or read a Profile.
// Keep posting attribution separate from whether the page shows acceptance.
export function receiptJobUrl(value) {
  const routed =
    bamboohrPostingUrl(value) ||
    workableApplicationJobUrl(value) ||
    breezyReceiptJobUrl(value) ||
    icimsReceiptJobUrl(value) ||
    pinpointReceiptJobUrl(value) ||
    paylocityReceiptJobUrl(value);
  if (routed) return routed;
  const posting = receiptPosting(value);
  if (posting) return posting.jobUrl;
  const jazzhr = jazzhrPosting(value);
  if (jazzhr?.confirmation) return jazzhr.jobUrl;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    const smart = url.pathname.match(
      /^(\/oneclick-ui\/company\/[^/]+\/(?:job|publication)\/[^/]+)\/success\/?$/,
    );
    if (url.hostname === "jobs.smartrecruiters.com" && smart)
      return url.origin + smart[1];
    const dayforce = dayforcePosting(value);
    if (dayforce?.success) return dayforce.jobUrl;
    const match = url.pathname.match(
      /^\/[a-z]{2}-[A-Z]{2}\/applicant\/jobs\/(\d+)\/summary\/?$/,
    );
    if (
      url.protocol === "https:" &&
      ["amazon.jobs", "www.amazon.jobs", "account.amazon.jobs"].includes(
        url.hostname,
      ) &&
      !url.username &&
      !url.password &&
      match &&
      url.searchParams.get("result") === "success"
    )
      return "https://amazon.jobs/en/jobs/" + match[1];
  } catch {}
  return "";
}

// These result pages display their success component even on a public GET.
export function publicSuccessRoute(value) {
  return (
    !!breezyReceiptJobUrl(value) ||
    !!dayforcePosting(value)?.success ||
    !!pinpointReceiptJobUrl(value) ||
    !!paylocityReceiptJobUrl(value) ||
    !!jazzhrPosting(value)?.confirmation
  );
}

// This terminal redirect has no posting ID and cannot confirm a prior click.
export function isUnavailableReceiptPage(value) {
  return (
    receiptSite(value) === "meta" &&
    /^\/jobs\/position-not-available\/?$/.test(new URL(value).pathname)
  );
}

// Some confirmation routes need the original same-tab submission to retain
// the complete posting URL; a success token alone is not that attribution.
export function receiptRequiresAttempt(value) {
  if (isUnavailableReceiptPage(value)) return false;
  return (
    publicSuccessRoute(value) ||
    (!!receiptSite(value) && !receiptPosting(value))
  );
}

export function receiptMatchesAttempt(value, jobUrl) {
  if (isUnavailableReceiptPage(value)) return false;
  if (isOracleProfileReceipt(value)) {
    const page = oracleCandidateRoute(value),
      job = oracleCandidateRoute(jobUrl);
    return !!job?.id && page.origin === job.origin && page.site === job.site;
  }
  if (jazzhrPosting(value)?.confirmation)
    return (
      !jazzhrPosting(jobUrl)?.confirmation && sameJazzhrPosting(value, jobUrl)
    );
  const breezy = breezyReceiptJobUrl(value);
  if (breezy) {
    const job = parsed(jobUrl);
    return (
      !!job &&
      job.origin + job.pathname.replace(/\/$/, "").replace(/\/apply$/, "") ===
        breezy
    );
  }
  if (dayforcePosting(value)?.success)
    return (
      !dayforcePosting(jobUrl)?.success && sameDayforcePosting(value, jobUrl)
    );
  const pinpoint = pinpointReceiptJobUrl(value);
  if (pinpoint) {
    const page = pinpointPosting(value),
      job = pinpointPosting(jobUrl);
    return (
      !!job &&
      !job.thanks &&
      page.id === job.id &&
      new URL(pinpoint).origin === new URL(job.jobUrl).origin
    );
  }
  const paylocity = paylocityReceiptJobUrl(value);
  if (paylocity) {
    const job = paylocityPosting(jobUrl);
    return !!job && !job.success && paylocity === job.jobUrl;
  }
  const scope = receiptScope(value);
  return (
    !!scope &&
    scope === receiptScope(jobUrl) &&
    (!receiptPosting(value) || sameReceiptPosting(value, jobUrl))
  );
}
