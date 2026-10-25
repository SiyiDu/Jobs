import { JobsJobMatch } from "../src/custom/job-match.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";
import { JobsSync } from "../src/custom/sync.js";
import {
  receiptJobUrl,
  receiptMatchesAttempt,
  receiptPosting,
} from "../src/custom/receipt-sites.js";
import { receiptContext } from "../src/custom/receipt-context.js";
import {
  RECEIPT_WINDOW_MS,
  confirmSubmitAttempt,
  readSubmitAttempt,
  sameSubmitAttempt,
} from "../src/custom/tab-submissions.js";

// A post-submit receipt on a page without a posting identity confirms only
// this tab's own recent attempt on the same site. Nothing else is inferred.
export async function recordSubmittedNotice(message, sender) {
  if (
    !sender.documentId ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    typeof message.quote !== "string" ||
    message.url !== sender.url
  )
    throw Error("Receipt requires the current document");
  const attempt = await readSubmitAttempt(sender.tab.id);
  const age = Date.now() - attempt?.at;
  const postingKey = attempt && JobsJobMatch.key(attempt.jobUrl);
  const receiptMatch = receiptMatchesAttempt(sender.url, attempt?.jobUrl);
  if (
    !attempt ||
    !Number.isFinite(attempt.at) ||
    age < 0 ||
    age > RECEIPT_WINDOW_MS ||
    !postingKey ||
    (!receiptMatch &&
      (JSON.parse(postingKey)[1] !== "workday" ||
        new URL(attempt.jobUrl).origin !== new URL(sender.url).origin ||
        !/\/userHome\/?$/i.test(new URL(sender.url).pathname)))
  )
    return { ok: true, state: "unattributed" };
  const live = await chrome.tabs.sendMessage(
    sender.tab.id,
    { type: "jobs:submitted-notice-check" },
    { documentId: sender.documentId },
  );
  if (!live || live.url !== message.url || live.quote !== message.quote)
    throw Error("Receipt changed before recording");
  if (!sameSubmitAttempt(await readSubmitAttempt(sender.tab.id), attempt))
    return { ok: true, state: "unattributed" };
  if (attempt.confirmed) return { ok: true, state: "confirmed" };
  await JobsSync.record(
    { status: "applied", jobLink: attempt.jobUrl, jobTitle: "" },
    {
      url: sender.url,
      tabId: sender.tab.id,
      proof: "ats_confirmation",
      ...(attempt.id ? { eventId: attempt.id + "-receipt" } : {}),
    },
  );
  const retained = await confirmSubmitAttempt(sender.tab.id, attempt);
  return { ok: true, state: retained ? "pending" : "unattributed" };
}

export async function recordAppliedStatus(message, sender) {
  const receiptUrl = receiptJobUrl(sender.url);
  const key = JobsJobMatch.key(message.url);
  if (
    !sender.documentId ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    (receiptUrl
      ? sender.url !== message.url
      : !key ||
        JSON.parse(key)[1] !== "workday" ||
        !JobsJobMatch.same(sender.url, message.url))
  )
    throw Error("Applied status requires the current posting document");
  const context = receiptPosting(sender.url)
    ? await receiptContext(sender.tab.id, sender.url)
    : null;
  const url = publicJobUrl(context?.jobUrl || receiptUrl || message.url);
  async function verify() {
    const live = await chrome.tabs.sendMessage(
      sender.tab.id,
      { type: "jobs:applied-status-check" },
      { documentId: sender.documentId },
    );
    if (!live || live.url !== message.url || live.quote !== message.quote)
      throw Error("Applied status changed before recording");
    return live;
  }
  await verify();
  const resolved = await JobsSync.resolveJob(url);
  if (!resolved) throw Error("Application status unavailable");
  if (resolved.state !== "matched" && !receiptUrl)
    return { ok: true, state: "unmatched" };
  const live = await verify();
  if (resolved.application?.confirmed) return { ok: true, state: "confirmed" };
  // Observation time is not a reconstructed submission date. Preserve existing
  // title/Profile metadata and use the same durable receipt queue as submissions.
  await JobsSync.record(
    {
      status: "applied",
      jobLink: url,
      jobTitle: receiptUrl ? live.jobTitle : "",
      ...(receiptUrl ? { companyName: live.companyName } : {}),
    },
    { url: sender.url, tabId: sender.tab.id, proof: "ats_confirmation" },
  );
  return { ok: true, state: "pending" };
}
