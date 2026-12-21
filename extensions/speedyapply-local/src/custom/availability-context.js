export const eightfoldPostingHint =
  /^https:\/\/(?:jobs|careers)\.[a-z0-9.-]+\/careers\/job\/\d+\/?(?:[?#].*)?$/i;

export const greenhouseMissingQuote =
  "Greenhouse job endpoint returned HTTP 404; its board endpoint returned HTTP 200.";
export const redirectMissingQuote =
  "The posting redirected to the employer's careers list.";

export function bamboohrCareersList(page) {
  return (
    page.protocol === "https:" &&
    page.hostname.endsWith(".bamboohr.com") &&
    /^\/careers\/?$/.test(page.pathname)
  );
}

// Only the popup's manual actions follow Workday's return path. A login
// page itself is neither a posting nor evidence that a job has closed.
export function workdayLoginPosting(value) {
  const page = new URL(value);
  if (
    page.protocol !== "https:" ||
    page.username ||
    page.password ||
    !/(^|\.)myworkday(?:jobs|site)\.com$/.test(page.hostname) ||
    !/\/login\/?$/i.test(page.pathname)
  )
    return "";
  const redirects = page.searchParams.getAll("redirect");
  if (redirects.length !== 1 || !redirects[0]) return "";
  const target = new URL(redirects[0], page.origin);
  if (
    target.origin !== page.origin ||
    target.username ||
    target.password ||
    /%2f|%5c/i.test(target.pathname)
  )
    return "";
  // The same host can serve multiple recruiting tenants and career sites.
  const withoutLocale = (path) =>
    path.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/)/i, "");
  const prefix = withoutLocale(page.pathname).replace(/\/login\/?$/i, "");
  const posting = target.pathname.replace(/\/apply(?:\/[^/]+)?\/?$/i, "");
  const match = withoutLocale(posting).match(
    /^(\/(?:recruiting\/[^/]+\/)?[^/]+)\/job\/(?:[^/]+\/)?[^/]+_[a-z0-9-]+\/?$/i,
  );
  return match?.[1] === prefix ? target.origin + posting : "";
}

export function bamboohrRedirectPosting(source, list) {
  if (
    !bamboohrCareersList(list) ||
    list.port ||
    list.username ||
    list.password ||
    source.origin !== list.origin ||
    source.username ||
    source.password ||
    !/^\/careers\/\d+\/?$/.test(source.pathname)
  )
    return "";
  return source.origin + source.pathname.replace(/\/$/, "");
}

function isIcimsMissingPage(page) {
  return (
    page.protocol === "https:" &&
    /(^|\.)icims\.com$/.test(page.hostname) &&
    page.pathname === "/jobs/search" &&
    page.searchParams.getAll("notFound").length === 1 &&
    page.searchParams.get("notFound") === "1"
  );
}

export function icimsMissingFramePosting(page, child, src) {
  if (
    !isIcimsMissingPage(page) ||
    child.origin !== page.origin ||
    !isIcimsMissingPage(child) ||
    !src
  )
    return "";
  let original;
  try {
    original = new URL(src, page);
  } catch {
    return "";
  }
  if (original.origin !== page.origin || original.username || original.password)
    return "";
  const match = original.pathname.match(/^\/jobs\/(\d+)(?:\/[^/]+)?\/job\/?$/);
  return match ? `${page.origin}/jobs/${match[1]}/job` : "";
}

export function careersPath(path) {
  return (
    /\/(?:jobs?|careers?|positions?|openings?)\/[^/]/i.test(path) &&
    !/\/(?:login|sign-?in|auth|register|apply|application|account|verify|reset-password)(?:\/|$)/i.test(
      path,
    )
  );
}

// Retain only public posting paths with a final requisition ID. A query
// or fragment may contain a private token or identify a different posting.
export function launchPosting(value) {
  if (!value) return "";
  try {
    const page = new URL(value);
    if (
      page.protocol !== "https:" ||
      page.username ||
      page.password ||
      page.port ||
      page.hash ||
      [...page.searchParams.keys()].some(
        (k) => !/^(utm_.+|gclid|fbclid|gh_src)$/i.test(k),
      ) ||
      !careersPath(page.pathname) ||
      !/^\/(?:[a-z0-9_-]+\/)*(?:[a-z]{0,4}-?\d{5,}(?:-\d{1,3})?[a-z]?|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i.test(
        page.pathname,
      )
    )
      return "";
    return page.origin + page.pathname;
  } catch {
    return "";
  }
}

// Use the address Jobs actually opened only when the employer moved the
// same requisition from its public site to its recruiting subdomain.
export function redirectedLaunchPosting(value, record) {
  if (
    !record?.fromJobs ||
    record.state !== "" ||
    !record.launchUrl ||
    !Number.isSafeInteger(record.at) ||
    Date.now() - record.at > 60000 ||
    Date.now() < record.at
  )
    return "";
  const source = launchPosting(record.launchUrl);
  const destination = launchPosting(value);
  if (!source || !destination || source === destination) return "";
  const original = new URL(source),
    landing = new URL(destination);
  const host = original.hostname.replace(/^www\./, "");
  if (
    !["jobs.", "careers.", "career.", "job."].some(
      (prefix) => landing.hostname === prefix + host,
    )
  )
    return "";
  const id = (page) => page.pathname.split("/").filter(Boolean).at(-1);
  return id(original) === id(landing) ? source : "";
}

// A redirect's target comes from this tab's retained application, never a
// different result on the search page or an uncorroborated website-job hint.
export function retainedAvailabilityPosting(pageUrl, record) {
  try {
    const page = new URL(pageUrl);
    if (
      !record?.state ||
      record.state === "finished" ||
      record.host !== page.host ||
      !isIcimsMissingPage(page)
    )
      return "";
    const key = JSON.parse(record.job || "null");
    return Array.isArray(key) &&
      key.length === 3 &&
      key[0] === page.hostname &&
      key[1] === "icims" &&
      /^\d+$/.test(key[2])
      ? page.origin + "/jobs/" + key[2] + "/job"
      : "";
  } catch {
    return "";
  }
}

// Puck removes ?notFound=<id> with replaceState while the toast is visible.
function puckJobUrl(board, id) {
  if (
    board.origin !== "https://app.careerpuck.com" ||
    !/^\/job-board\/[a-z0-9_-]+\/?$/i.test(board.pathname) ||
    board.username ||
    board.password ||
    board.hash ||
    !/^\d+$/.test(id || "")
  )
    return "";
  const base = board.origin + board.pathname.replace(/\/$/, "");
  return base + "/job/" + id + "?gh_jid=" + id;
}

export function careerPuckPosting(board, navigation) {
  const ids = navigation.searchParams.getAll("notFound");
  if (
    ids.length !== 1 ||
    navigation.origin !== board.origin ||
    navigation.pathname !== board.pathname ||
    (board.search && board.href !== navigation.href)
  )
    return "";
  return puckJobUrl(board, ids[0]);
}

export function validAvailabilityPosting(pageUrl, postingUrl, code) {
  try {
    const page = new URL(pageUrl),
      target = new URL(postingUrl);
    if (
      code === "job_missing" &&
      page.origin === "https://app.careerpuck.com"
    ) {
      return (
        postingUrl ===
        (page.search
          ? careerPuckPosting(page, page)
          : puckJobUrl(page, target.searchParams.get("gh_jid")))
      );
    }
    if (
      page.protocol !== "https:" ||
      target.protocol !== "https:" ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    )
      return false;
    if (code === "greenhouse_job_missing") {
      const match = target.pathname.match(/^\/([A-Za-z0-9_-]+)\/jobs\/(\d+)$/);
      return (
        target.origin === "https://job-boards.greenhouse.io" &&
        !!match &&
        page.searchParams.getAll("gh_jid").length === 1 &&
        page.searchParams.get("gh_jid") === match[2]
      );
    }
    if (code === "redirect_job_missing")
      return postingUrl === bamboohrRedirectPosting(target, page);
    return (
      code === "job_missing" &&
      isIcimsMissingPage(page) &&
      page.origin === target.origin &&
      /^\/jobs\/\d+\/job$/.test(target.pathname)
    );
  } catch {
    return false;
  }
}
