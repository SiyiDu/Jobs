export function oracleHost(hostname) {
  return (
    hostname === "careers.oracle.com" || /\.oraclecloud\.com$/.test(hostname)
  );
}

// Candidate Experience omits the product prefix on Oracle's public careers host.
export function oracleJobRoute(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !oracleHost(url.hostname)
  )
    return null;
  const pattern =
    url.hostname === "careers.oracle.com"
      ? /^(\/[\w-]+\/sites\/[\w-]+\/job\/\d+)(?:\/((?:easy-)?apply)(?:\/(.*))?)?\/?$/i
      : /^(\/hcmUI\/CandidateExperience\/[^/]+\/sites\/[^/]+\/(?:job\/[^/]+|jobs\/preview\/\d+))(?:\/((?:easy-)?apply)(?:\/(.*))?)?\/?$/i;
  const match = url.pathname.match(pattern);
  return (
    match && {
      postingUrl:
        url.origin + match[1].replace(/\/jobs\/preview\/(?=\d+$)/i, "/job/"),
      applying: !!match[2],
      step: (match[3] || "").replace(/\/$/, ""),
    }
  );
}

// The service already knows the public detail URL. Keep that identity across
// the branded application's SPA steps, including for previously bound tabs.
export function brandedOraclePosting(url) {
  return (
    (url.hostname === "careers.oracle.com" &&
      oracleJobRoute(url.href)?.postingUrl) ||
    ""
  );
}

// The public jobsearch portal declares this tenant and site number in its
// first-party base element. Other Oracle Cloud tenants remain independent.
export function oracleCareersTenantPosting(url) {
  const posting = brandedOraclePosting(url);
  const route =
    posting &&
    new URL(posting).pathname.match(
      /^\/([\w-]+)\/sites\/jobsearch\/job\/(\d+)$/i,
    );
  if (!route) return "";
  const [, locale, id] = route;
  return `https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/${locale}/sites/CX_45001/job/${id}`;
}

// On application steps neither the form nor the posting's JSON-LD contains
// the separately published qualifications. The public requisition has all three sections.
export async function oracleAnswerPosting(pageUrl) {
  const posting = oracleJobRoute(pageUrl)?.postingUrl;
  if (!posting) return null;
  const canonical = new URL(posting);
  const tenant = new URL(oracleCareersTenantPosting(canonical) || posting);
  const route = tenant.pathname.match(
    /^\/hcmUI\/CandidateExperience\/([\w-]+)\/sites\/([\w-]+)\/job\/([\w-]+)$/i,
  );
  if (!route || !tenant.hostname.endsWith(".oraclecloud.com")) return null;
  const [, locale, site, id] = route;
  const endpoint = new URL(
    "/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails",
    tenant.origin,
  );
  endpoint.searchParams.set("onlyData", "true");
  endpoint.searchParams.set("finder", `ById;Id="${id}",siteNumber=${site}`);
  endpoint.searchParams.set(
    "fields",
    "Id,Title,ExternalQualificationsStr,ExternalDescriptionStr,ExternalResponsibilitiesStr",
  );
  try {
    const response = await fetch(endpoint, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Accept-Language": locale.replace(/_/g, "-") },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const { items } = await response.json();
    if (items?.length !== 1 || String(items[0]?.Id) !== id) return null;
    const item = items[0];
    const description = [
      item.ExternalQualificationsStr,
      item.ExternalDescriptionStr,
      item.ExternalResponsibilitiesStr,
    ]
      .filter((part) => typeof part === "string" && part.trim())
      .map((part) =>
        part
          .replace(/<\/?[a-z][^>]*>/gi, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "&")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 18000);
    return description
      ? { appUrl: posting, title: String(item.Title || ""), description }
      : null;
  } catch {
    // Offline or expired postings can still use this tab's matching metadata.
    return null;
  }
}

export const oracleApplyNotice = {
  find: 'button,[role="button"]',
  name: "OK",
  match: (button) => {
    // Oracle can show a pre-application notice on the posting URL.
    for (
      let node = button.parentElement;
      node && node !== button.ownerDocument.body;
      node = node.parentElement
    ) {
      const text = node.textContent.replace(/\s+/g, " ").trim();
      if (text.length > 600) break;
      if (
        /^before you apply/i.test(text) &&
        /resume and job application contain accurate and identical information/i.test(
          text,
        ) &&
        /you will not be able to edit after submission/i.test(text)
      )
        return true;
    }
    return false;
  },
};

// Only the history reconciler can attest to a page with no input rows.
const verifiedTimelines = new WeakMap();
export function verifyOracleTimeline(region) {
  verifiedTimelines.set(region, region.textContent);
}
export function oracleTimelineReady(root, visible) {
  const regions = [...root.querySelectorAll('[role="region"]')].filter(
    (region) => visible(region) && region.querySelector(".beautiful-timeline"),
  );
  return (
    regions.length > 0 &&
    regions.every(
      (region) =>
        verifiedTimelines.get(region) === region.textContent &&
        !region.querySelector(
          ".save-btn, timeline-form-inline input, [aria-invalid=true]",
        ),
    )
  );
}
