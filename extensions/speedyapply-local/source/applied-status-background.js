import { JobsTabProfiles } from "../src/custom/tab-profiles.js";
import { JobsJobMatch } from "../src/custom/job-match.js";
import { priorApplicationJobUrl } from "../src/custom/application-receipts.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";
import { JobsSync } from "../src/custom/sync.js";
import { JobsRequests } from "../src/custom/sync-requests.js";
import {
  ashbyReceiptPosting,
  bamboohrPostingUrl,
  paylocityReceiptJobUrl,
  publicSuccessRoute,
  receiptJobUrl,
  receiptPosting,
  sameReceiptPosting,
  workableApplicationJobUrl,
} from "../src/custom/receipt-sites.js";
import {
  receiptContext,
  savedReceiptJob,
} from "../src/custom/receipt-context.js";
import {
  confirmSubmitAttempt,
  readSubmitAttempt,
  sameSubmitAttempt,
  submitAttemptMatchesPage,
  workdayCompletionMatchesAttempt,
} from "../src/custom/tab-submissions.js";

import { decisionMatches } from "../src/custom/receipt-decision.js";
import { JobsPrivateSession } from "../src/custom/private-session.js";

async function activeGuard(tabId, attempt) {
  const { jobsSubmissionGuardsV1: guards = {} } =
    await chrome.storage.local.get("jobsSubmissionGuardsV1");
  const root = guards[JobsJobMatch.key(attempt.jobUrl)];
  return [root, ...Object.values(root?.observed || {})].some(
    (row) =>
      row?.id === attempt.id &&
      row.tabId === tabId &&
      row.state === "attempted",
  );
}

// A post-submit receipt on a page without a posting identity confirms only
// this tab's own recent attempt on the same site. Nothing else is inferred.
export async function recordSubmittedNotice(message, sender) {
  if (
    !sender.documentId ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    typeof message.quote !== "string" ||
    typeof message.url !== "string"
  )
    throw Error("Receipt requires the current document");
  const attempt = await readSubmitAttempt(sender.tab.id);
  const decision = message.decision === true;
  const epoch = JobsPrivateSession.epoch;
  if (
    decision
      ? !attempt ||
        attempt.id !== message.attemptId ||
        attempt.confirmed ||
        message.candidateRow ||
        message.workdayCompletion
      : !submitAttemptMatchesPage(attempt, message.url)
  ) {
    const restored =
      !decision &&
      (await savedReceiptJob(
        sender.tab.id,
        message.url,
        sender.documentId,
      ).catch(() => null));
    if (restored) {
      JobsPrivateSession.assertCurrent(epoch);
      return { ok: true, state: "confirmed", jobUrl: restored };
    }
    return { ok: true, state: "unattributed" };
  }
  const workdayCompletion = message.workdayCompletion === true;
  // sender.url can still name the pre-navigation URL after pushState. Read
  // this exact document again before attributing its current receipt URL.
  const check = () =>
    chrome.tabs.sendMessage(
      sender.tab.id,
      {
        type: "jobs:submitted-notice-check",
        ...(decision ? { decision } : {}),
        jobUrl: attempt.jobUrl,
        attemptedAt: attempt.at,
        ...(workdayCompletion ? { workdayCompletion } : {}),
      },
      { documentId: sender.documentId },
    );
  let live = await check();
  if (decision) {
    const eligible = async (page) => {
      if (
        !decisionMatches(attempt, page) ||
        page.url !== message.url ||
        !page.quote ||
        page.quote !== message.quote
      )
        return false;
      const tab = await chrome.tabs.get(sender.tab.id);
      return (
        !tab.pendingUrl &&
        tab.url === page.url &&
        activeGuard(sender.tab.id, attempt)
      );
    };
    if (
      !(await eligible(live)) ||
      !(await JobsRequests.decideReceipt(live.quote))
    )
      return { ok: true, state: "unattributed" };
    live = await check();
    if (!(await eligible(live))) return { ok: true, state: "unattributed" };
  }
  if (
    (message.candidateRow === true && !live?.candidateRow) ||
    (workdayCompletion &&
      (!workdayCompletionMatchesAttempt(attempt, live, sender.documentId) ||
        (await chrome.tabs.get(sender.tab.id)).url !== live.url))
  )
    return { ok: true, state: "unattributed" };
  // The first dashboard row wakes the observer. Only the recheck knows the
  // attempted posting, whose accepted status may differ from that first row.
  if (
    !live ||
    live.url !== message.url ||
    (message.candidateRow !== true && live.quote !== message.quote)
  )
    throw Error("Receipt changed before recording");
  if (!sameSubmitAttempt(await readSubmitAttempt(sender.tab.id), attempt))
    return { ok: true, state: "unattributed" };
  if (decision) JobsPrivateSession.assertCurrent(epoch);
  // Paylocity's form and listed posting have different paths for the same ID.
  const jobUrl = paylocityReceiptJobUrl(live.url) || attempt.jobUrl;
  const routed = publicSuccessRoute(live.url) ? { jobUrl } : {};
  if (attempt.confirmed) return { ok: true, state: "confirmed", ...routed };
  let saved;
  try {
    saved = await JobsSync.record(
      { status: "applied", jobLink: jobUrl, jobTitle: "" },
      {
        url: live.url,
        tabId: sender.tab.id,
        proof: "ats_confirmation",
        ...(decision ? { decisionPage: live, decisionAttempt: attempt } : {}),
        ...(attempt.id ? { eventId: attempt.id + "-receipt" } : {}),
      },
    );
  } catch {
    saved = false;
  }
  if (saved === false) {
    JobsPrivateSession.assertCurrent(epoch);
    if (decision) throw Error("Receipt not saved");
    if (!sameSubmitAttempt(await readSubmitAttempt(sender.tab.id), attempt))
      return { ok: true, state: "unattributed" };
    return { ok: true, state: "unsaved", ...routed };
  }
  const retained = await confirmSubmitAttempt(
    sender.tab.id,
    attempt,
    decision ? sender.documentId : undefined,
  ).catch(async (error) => {
    // The outbox already has the receipt. A failed tab-cache update must
    // not drop that acknowledgement, or attach it to a replacement attempt.
    if (decision) throw error;
    JobsPrivateSession.assertCurrent(epoch);
    return sameSubmitAttempt(await readSubmitAttempt(sender.tab.id), attempt);
  });
  return {
    ok: true,
    state: retained ? "pending" : "unattributed",
    ...(retained ? (decision ? { jobUrl: attempt.jobUrl } : routed) : {}),
  };
}

export async function recordAppliedStatus(
  message,
  sender,
  { queueOnly = false } = {},
) {
  const receiptUrl = receiptJobUrl(message.url);
  const ashby = ashbyReceiptPosting(message.url);
  const postingUrl = receiptUrl || ashby || priorApplicationJobUrl(message.url);
  if (
    !sender.documentId ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    publicSuccessRoute(message.url) ||
    !postingUrl ||
    (sender.url !== message.url &&
      !(
        new URL(sender.url).origin === new URL(message.url).origin &&
        (JobsJobMatch.same(sender.url, postingUrl) ||
          sameReceiptPosting(sender.url, message.url))
      ))
  )
    throw Error("Applied status requires the current posting document");
  const context = receiptPosting(message.url)
    ? await receiptContext(sender.tab.id, message.url)
    : null;
  const url = publicJobUrl(context?.jobUrl || postingUrl);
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
  // Skip the remote lookup on the automatic close path. The event endpoint
  // deduplicates already-confirmed applications transactionally.
  let confirmed = false;
  if (!queueOnly) {
    const resolved = await JobsRequests.resolveJob(url);
    if (!resolved) throw Error("Application status unavailable");
    if (!["matched", "unmatched"].includes(resolved.state))
      throw Error("Application status unresolved");
    confirmed = resolved.application?.confirmed === true;
  }
  const observed = await verify();
  if (confirmed) return { ok: true, state: "confirmed" };
  const freshAshby = ashby && !observed.previouslyApplied;
  const postingProfile =
    bamboohrPostingUrl(message.url) || workableApplicationJobUrl(message.url);
  const bound = postingProfile
    ? await JobsTabProfiles.selectedForPosting(sender.tab.id, url)
    : freshAshby && observed.fromApplicationForm
      ? await JobsTabProfiles.ensure(sender, false)
      : null;
  const live = freshAshby || postingProfile ? await verify() : observed;
  // Observation time is not a reconstructed submission date. Preserve existing
  // title/Profile metadata and use the same durable receipt queue as submissions.
  const saved = await JobsSync.record(
    {
      status: "applied",
      jobLink: url,
      jobTitle: receiptUrl || freshAshby ? live.jobTitle : "",
      ...(receiptUrl || freshAshby ? { companyName: live.companyName } : {}),
      ...(bound ? { profileName: bound.profileName } : {}),
    },
    {
      url: live.url,
      tabId: sender.tab.id,
      proof: "ats_confirmation",
      ...(bound
        ? {
            profileId: bound.id,
            profileVersion: bound.lastSync,
            resumeName: bound.profile?.resumeData?.fileName,
            resumeSha256: bound.resumeRef,
          }
        : {}),
    },
  );
  if (saved === false) throw Error("Receipt not saved");
  return {
    ok: true,
    state: "pending",
    ...(queueOnly ? { durable: true } : {}),
  };
}
