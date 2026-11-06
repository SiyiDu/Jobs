export const greenhouseMissingQuote =
  "Greenhouse job endpoint returned HTTP 404; its board endpoint returned HTTP 200.";

// A redirect's target comes from this tab's retained application, never a
// different result on the search page or an uncorroborated website-job hint.
export function retainedAvailabilityPosting(pageUrl, record) {
  try {
    const page = new URL(pageUrl);
    if (
      !record?.state ||
      record.state === "finished" ||
      record.host !== page.host ||
      !/(^|\.)icims\.com$/.test(page.hostname) ||
      page.pathname !== "/jobs/search" ||
      page.searchParams.get("notFound") !== "1"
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
      /(^|\.)icims\.com$/.test(page.hostname) &&
      page.pathname === "/jobs/search" &&
      page.searchParams.getAll("notFound").length === 1 &&
      page.searchParams.get("notFound") === "1" &&
      page.origin === target.origin &&
      /^\/jobs\/\d+\/job$/.test(target.pathname)
    );
  } catch {
    return false;
  }
}
