import { receiptVisible } from "./receipt-evidence.js";
import { JobsJobMatch } from "./job-match.js";
import { isCandidateReceiptPage } from "./receipt-sites.js";

// The model gets short visible notices only. Never send form values, URL
// parameters, page bodies, or the original application.
export function receiptNotice(doc) {
  if (isCandidateReceiptPage(doc.location.href)) return "";
  if (
    [
      ...doc.querySelectorAll(
        "input[type=file],textarea,[aria-invalid=true],form button[type=submit]",
      ),
    ].some(receiptVisible)
  )
    return "";
  const lines = new Set();
  for (const node of doc.querySelectorAll(
    "h1,main h2,[role=alert],[role=status],[role=dialog] h2",
  )) {
    if (
      !receiptVisible(node) ||
      node.closest("form,[contenteditable]") ||
      node.querySelector("input,textarea,select,[contenteditable]")
    )
      continue;
    const line = (node.innerText ?? node.textContent)
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;
    if (line.length > 300 || /@|https?:|\d{5}/i.test(line)) return "";
    lines.add(line);
  }
  const text = [...lines].join("\n");
  return text.length <= 600 ? text : "";
}

export const DECISION_WINDOW_MS = 90_000;

export function leverReturn(url) {
  const page = new URL(url);
  return (
    page.protocol === "https:" &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(
      page.searchParams.get("LeverAppId") || "",
    )
  );
}

export function decisionMatches(attempt, live) {
  const age = Date.now() - attempt?.at;
  if (
    !attempt?.id ||
    attempt.confirmed ||
    !(age >= 0 && age <= DECISION_WINDOW_MS) ||
    !live?.url
  )
    return false;
  const page = new URL(live.url),
    job = new URL(attempt.jobUrl);
  if (page.protocol !== "https:" || isCandidateReceiptPage(live.url))
    return false;
  if (page.origin === job.origin)
    return JobsJobMatch.same(live.url, attempt.jobUrl);
  // Lever can return to the employer instead of /thanks. LeverAppId
  // identifies the application, not the posting. Never use it as a job ID.
  const tenant = job.pathname.split("/")[1];
  return (
    /^jobs(?:\.[a-z]+)?\.lever\.co$/.test(job.hostname) &&
    /^[a-z0-9-]+$/i.test(tenant) &&
    [tenant + ".com", "www." + tenant + ".com"].includes(page.host) &&
    live.navigationType === "navigate" &&
    live.referrerOrigin === job.origin &&
    leverReturn(live.url)
  );
}
