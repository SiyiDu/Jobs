export const eightfoldPostingHint =
  /^https:\/\/(?:jobs|careers)\.[a-z0-9.-]+\/careers\/job\/\d+\/?(?:[?#].*)?$/i;

export const greenhouseMissingQuote =
  "Greenhouse job endpoint returned HTTP 404; its board endpoint returned HTTP 200.";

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

export function validAvailabilityPosting(pageUrl, postingUrl, code) {
  try {
    const page = new URL(pageUrl),
      target = new URL(postingUrl);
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
