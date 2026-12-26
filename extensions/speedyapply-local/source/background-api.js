import { autoCloseApplication } from "../src/custom/auto-close-background.js";
import {
  conflictingFramePosting,
  embeddedPosting,
} from "../src/custom/embedded-posting.js";
import { applicationSender } from "../src/custom/application-sender.js";
import { siteKey, promptKey } from "../src/custom/account-book.js";
import { signInScope, signInPlatform } from "../src/custom/sign-in-scope.js";
import { avatureAccountPage } from "../src/custom/avature-site.js";
import { icimsFormJobUrl } from "../src/custom/public-job-url.js";
import { icimsIformStep } from "../src/custom/icims-progress.js";
import { effectiveAutofillSettings } from "../src/custom/autofill-settings.js";
import { ANSWER_PROTOCOL } from "../src/custom/answer-proof.js";
import { saveResponses, reconfirmResponses } from "./saved-responses.js";
// Packaged worker protocol. Content senders may only act on their own tab.
import { JobsTabProfiles } from "../src/custom/tab-profiles.js";
import { JobsPrivateSession } from "../src/custom/private-session.js";
import { JobsSync } from "../src/custom/sync.js";
import { JobsRequests } from "../src/custom/sync-requests.js";
import { JobsJobMatch } from "../src/custom/job-match.js";
import { JobsAnswerContext } from "../src/custom/automatic-background.js";
import { reportJobTitle } from "./job-title-background.js";
import {
  recordAppliedStatus,
  recordSubmittedNotice,
} from "./applied-status-background.js";
import {
  submitAttemptKey,
  forgetSubmitAttempt,
  readSubmitAttempt,
  submitAttemptMatchesPage,
  sameSubmitAttempt,
  workdaySubmitDocument,
} from "../src/custom/tab-submissions.js";
import { canReadAccount, canReadAccountEmail } from "./account-access.js";
import {
  ultiproHostedOrigin,
  ultiproHostedStep,
} from "../src/custom/ultipro-account.js";
import { observeReceiptContext } from "./receipt-context-background.js";
import { linkedReceiptSource } from "../src/custom/receipt-context.js";
import {
  avatureCareerApplyLink,
  sameReceiptPosting,
  isWorkdayReceipt,
  workdayReceiptMatchesAttempt,
} from "../src/custom/receipt-sites.js";
import {
  applicationRun,
  endConfirmedApplication,
} from "../src/custom/application-run.js";
import {
  handleSignInMemory,
  handleSignInAttempt,
  signInMemory,
} from "./sign-in-memory-background.js";
export async function handle(message, sender) {
  if (message.type === "jobs:sign-in-memory-clear") {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("popup.html")
    )
      throw Error("Account settings required");
    return signInMemory().clear();
  }
  sender = await applicationSender(sender);
  if (!sender) throw Error("Application tab required");
  const id = sender.tab.id;
  // At a top-level navigation the message can still carry the previous
  // tab snapshot. Refresh only from Chrome, never from message.documentUrl.
  if (
    [
      "getAutofillConfig",
      "jobs:sign-in-memory",
      "jobs:sign-in-attempt",
    ].includes(message.type) &&
    sender.frameId === 0 &&
    sender.documentId &&
    avatureAccountPage(sender.url) &&
    !canReadAccount(sender)
  ) {
    const tab = await chrome.tabs.get(id);
    if (canReadAccount({ ...sender, tab })) {
      const live = await chrome.tabs
        .sendMessage(
          id,
          { type: "jobs:document-check" },
          { documentId: sender.documentId },
        )
        .catch(() => null);
      if (live?.url === tab.url) sender = { ...sender, tab };
    }
  }
  if (message.type === "jobs:icims-iform-step") return icimsIformStep(sender);
  if (
    [
      "jobs:receipt-context-observed",
      "jobs:receipt-submit-observed",
      "jobs:receipt-link-observed",
    ].includes(message.type)
  )
    return observeReceiptContext(message, sender);
  if (message.type === "jobs:application-run") {
    const page = await chrome.tabs.get(id);
    if (
      (message.entryTarget &&
        (sender.frameId !== 0 || sender.url !== page.url)) ||
      (message.documentUrl &&
        message.documentUrl !== (sender.frameId > 0 ? sender.url : page.url))
    )
      throw Error("申请入口页面已改变");
    if (sender.frameId > 0 && conflictingFramePosting(page.url, sender.url))
      throw Error("内嵌申请表与当前岗位不一致");
    if (
      message.action === "enter" &&
      avatureCareerApplyLink(page.url, message.entryTarget)
    )
      await observeReceiptContext(
        {
          type: "jobs:receipt-link-observed",
          url: page.url,
          targetUrl: message.entryTarget,
        },
        sender,
      );
    const activeTop =
      sender.frameId === 0 &&
      !!sender.documentId &&
      sender.url === page.url &&
      (!sender.documentLifecycle || sender.documentLifecycle === "active");
    const result = await applicationRun(
      id,
      page.url,
      message.action,
      message.entryTarget,
      message.action === "read" &&
        activeTop &&
        typeof message.entryOrigin === "string"
        ? { origin: message.entryOrigin }
        : undefined,
      (message.action === "enter" || message.form === true) && activeTop,
      message.retryPosting === true,
    );
    return result;
  }
  if (message.type === "jobs:sign-in-memory")
    return handleSignInMemory(message, sender);
  if (message.type === "jobs:sign-in-attempt")
    return handleSignInAttempt(message, sender);
  if (message.type === "jobs:applied-status-observed")
    return recordAppliedStatus(message, sender, {
      queueOnly: !!(await autoCloseApplication(id, message.url)),
    });
  if (message.type === "jobs:receipt-window" && sender.frameId === 0) {
    const attempt = await readSubmitAttempt(id);
    return {
      key: submitAttemptKey(id),
      attempt:
        attempt?.id && !attempt.confirmed
          ? { at: attempt.at, id: attempt.id }
          : null,
    };
  }
  if (message.type === "jobs:submitted-notice-observed")
    return recordSubmittedNotice(message, sender);
  if (message.type === "jobs:job-title-observed")
    return reportJobTitle(message, sender);
  if (message.type === "getAutofillConfig") {
    const hosted = ultiproHostedOrigin(sender.url);
    const hostedPage = hosted && ultiproHostedStep(sender.url);
    const run =
      hostedPage && (await currentHostedDocument(sender))
        ? await applicationRun(
            id,
            sender.url,
            "read",
            undefined,
            message.hostedReferrer || {},
          )
        : null;
    const hostedSource = run?.accountSource || "";
    let accountAllowed = canReadAccount(sender, hostedSource);
    const emailOnlyAllowed = canReadAccountEmail(sender);
    const stored = await chrome.storage.local.get([
      "settings",
      ...(accountAllowed || emailOnlyAllowed ? ["autofillAccount"] : []),
      "autofillEnabled",
    ]);
    const data =
      /** @type {{settings?:{autofillSettings?:{autoStart?:boolean,autoClickNextPage?:boolean,autoSubmit?:boolean}},autofillAccount?:{accountEmail?:string,accountPassword?:string,useProfileEmail?:boolean},autofillEnabled?:boolean}} */ (
        stored
      );
    const account =
      accountAllowed || emailOnlyAllowed ? data.autofillAccount : undefined;
    const useProfileEmail = account?.useProfileEmail === true;
    // Reading local settings must not prepare and synchronize a filling run.
    // Profile-derived email and the login/registration choice both need
    // the posting's Profile before the application form starts.
    const bound = hosted
      ? hostedSource &&
        (await JobsTabProfiles.ensure(sender, false, hostedSource))
      : useProfileEmail ||
          (accountAllowed &&
            (avatureAccountPage(sender.url) ||
              signInPlatform(sender.url) === "successfactors"))
        ? await JobsTabProfiles.ensure(sender, false)
        : await JobsTabProfiles.selected(id);
    if (hosted)
      accountAllowed =
        accountAllowed &&
        !!bound &&
        run?.state === "started" &&
        (await currentHostedDocument(sender));
    const emailAllowed = accountAllowed || emailOnlyAllowed;
    const accountEmail =
      useProfileEmail && bound?.profile
        ? bound.profile.contactData.email
        : account?.accountEmail || "";
    const prompt =
      accountAllowed && chrome.storage.session?.get
        ? /** @type {{expires:number,ready:boolean}} */ (
            (await chrome.storage.session.get(promptKey(id)))[promptKey(id)]
          )
        : undefined;
    return {
      ...effectiveAutofillSettings(data),
      hasProfile: !!bound,
      ...(hosted ? { hostedContinuation: !!hostedSource } : {}),
      accountSettings: {
        accountEmail: emailAllowed ? accountEmail : "",
        useProfileEmail: emailAllowed && useProfileEmail,
        canReadLocal: accountAllowed,
        ...(prompt && !prompt.ready && prompt.expires > Date.now()
          ? { watchLogin: true }
          : {}),
        ...(accountAllowed && accountEmail
          ? {
              siteKey: siteKey(
                signInScope(hostedSource || sender.url),
                accountEmail,
              ),
            }
          : {}),
      },
    };
  }
  if (message.type === "storeJobDetails") {
    if (ultiproHostedOrigin(sender.url)) return { ok: true };
    const epoch = JobsPrivateSession.epoch;
    if (
      typeof message.appUrl !== "string" ||
      !/^https?:\/\//.test(message.appUrl)
    )
      throw Error("Invalid job URL");
    const appUrl = icimsFormJobUrl(sender) || message.appUrl;
    const key = "job_" + id;
    const previous =
      /** @type {{appUrl:string,title:string,description:string,company?:string}|undefined} */ (
        (await chrome.storage.session.get(key))[key]
      );
    // Receipt metadata can arrive before asynchronous attempt persistence.
    // Keep the original posting context intact; panel readers expose it only
    // after matching this tab's recent attempt to both URLs.
    if (previous && workdayReceiptMatchesAttempt(appUrl, previous.appUrl))
      return { ok: true };
    const sameJob = previous && JobsJobMatch.same(previous.appUrl, appUrl);
    // Opening another posting in this tab ends the earlier attempt's window
    // for an unattributed receipt.
    const attempt = await readSubmitAttempt(id);
    if (
      attempt &&
      JobsJobMatch.key(appUrl) &&
      !JobsJobMatch.same(attempt.jobUrl, appUrl) &&
      !sameReceiptPosting(attempt.jobUrl, appUrl)
    )
      await forgetSubmitAttempt(id);
    await JobsPrivateSession.commit(epoch, {
      [key]: {
        title: String(
          message.observedTitle ||
            (sameJob && previous.title) ||
            message.title ||
            "",
        ).slice(0, 500),
        description: String(
          message.description || (sameJob && previous.description) || "",
        ).slice(0, 18000),
        company: String(
          message.company || (sameJob && previous.company) || "",
        ).slice(0, 200),
        appUrl,
      },
    });
    return { ok: true };
  }
  if (message.type === "saveResponses")
    return saveResponses(message.data, sender);
  if (message.type === "jobs:responses-reconfirm")
    return reconfirmResponses(message.data, sender);
  if (message.type === "saveApplication") {
    const embedded = await embeddedPosting(sender);
    const bound = await JobsTabProfiles.ensure(sender, false);
    const receiptSaved = await JobsSync.record(
      {
        status: "applied",
        // A receipt may have no posting title. Keep the server's existing
        // title instead of replacing it with the confirmation page heading.
        jobTitle:
          message.jobsSyncProof === "ats_confirmation" &&
          message.jobTitle === ""
            ? ""
            : message.jobTitle || documentTitle(sender),
        jobLink: message.jobLink || sender.url,
        companyName: message.companyName || "",
        date: new Date().toISOString(),
        profileName: bound?.profileName,
      },
      {
        url: sender.url,
        tabId: id,
        proof: message.jobsSyncProof,
        workdayDocument:
          message.jobsSyncProof === "submit_attempt"
            ? workdaySubmitDocument(sender, message.jobLink || sender.url)
            : undefined,
        embeddedSourceUrl: embedded?.sourceUrl,
        profileId: bound?.id,
        profileVersion: bound?.lastSync,
        resumeName: bound?.profile?.resumeData?.fileName,
        resumeSha256: bound?.resumeRef,
      },
    );
    return { ok: true, receiptSaved };
  }
  if (message.type === "jobs:application-status") {
    const jobUrl = (await linkedReceiptSource(id, message.url)) || message.url;
    const key = JobsJobMatch.key(jobUrl);
    const attempt = await readSubmitAttempt(id);
    // A full navigation loses the content script's terminal phase. Restore
    // only this tab's own recent attempt, including Workday Candidate Home.
    const localAttempt = submitAttemptMatchesPage(attempt, message.url);
    const receiptAttempt =
      localAttempt && isWorkdayReceipt(message.url)
        ? { attemptedAt: attempt.at }
        : {};
    if (receiptAttempt.attemptedAt != null)
      void restoreReceiptJob(id, message.url, attempt).catch(() => {});
    // Login/registration pages can fill account settings without a posting.
    // No identity means unknown status, not permission to submit.
    if (!key)
      return {
        ...receiptAttempt,
        applied: !!localAttempt,
        confirmed: !!localAttempt && attempt.confirmed === true,
        unknown: !localAttempt,
      };
    const epoch = JobsPrivateSession.epoch;
    const result = await JobsRequests.resolveJob(jobUrl);
    await JobsTabProfiles.rememberResolution?.(jobUrl, result, epoch);
    // Workday JSON-LD often names a payroll entity. Keep the matched
    // posting brand separate from page observations arriving in parallel.
    if (
      key.includes(',"workday",') &&
      result?.state === "matched" &&
      result.company
    ) {
      await JobsPrivateSession.commit(epoch, {
        ["job_company_" + id]: {
          key,
          company: String(result.company).trim().slice(0, 200),
        },
      })
        .then(() =>
          chrome.runtime.sendMessage({ type: "jobs:panel-changed", tabId: id }),
        )
        .catch(() => {});
    }
    if (result?.application?.submitted) {
      if (result.application.confirmed && !isWorkdayReceipt(message.url))
        await endConfirmedApplication(
          id,
          message.url,
          result.identity_job_keys,
        ).catch(() => false);
      return {
        ...receiptAttempt,
        applied: true,
        confirmed:
          result.application.confirmed ||
          (!!localAttempt && attempt.confirmed === true),
        label: result.application.label,
      };
    }
    const connection =
      /** @type {import('../src/custom/sync-types').SyncState} */ (
        (await chrome.storage.local.get("jobsSyncV1")).jobsSyncV1
      );
    const pending = connection?.outbox?.filter(
      (item) =>
        [
          "submit_attempt",
          "submit_validation_error",
          "tracker_record",
          "ats_confirmation",
        ].includes(item.payload.proof) &&
        JobsJobMatch.key(item.payload.job_url) === key,
    );
    return {
      ...receiptAttempt,
      applied: !!localAttempt || !!pending?.length,
      confirmed:
        (!!localAttempt && attempt.confirmed === true) ||
        pending?.some((item) => item.payload.proof === "ats_confirmation") ===
          true,
      label: pending?.length ? "已有提交记录，等待同步" : "",
      unknown: !result,
    };
  }
}
async function currentHostedDocument(sender) {
  if (
    !sender.documentId ||
    !canReadAccount(sender, "validate-document") ||
    (await chrome.tabs.get(sender.tab.id)).url !== sender.url
  )
    return false;
  const page = await chrome.tabs
    .sendMessage(
      sender.tab.id,
      { type: "jobs:document-check" },
      { documentId: sender.documentId },
    )
    .catch(() => null);
  return page?.url === sender.url;
}
// Older builds may already have replaced job_<tab> with empty receipt metadata.
// Recover display context from the exact retained posting, without delaying the
// local outcome or treating the service's title as receipt evidence.
async function restoreReceiptJob(tabId, url, attempt) {
  const epoch = JobsPrivateSession.epoch;
  const key = "job_" + tabId;
  const read = async () => (await chrome.storage.session.get(key))[key];
  const usable = (job) =>
    job?.title && JobsJobMatch.same(job.appUrl, attempt.jobUrl);
  if (usable(await read())) return;
  const resolved = await JobsRequests.resolveJob(attempt.jobUrl);
  if (resolved?.state !== "matched" || !resolved.title) return;
  const current = await readSubmitAttempt(tabId);
  if (
    !sameSubmitAttempt(current, attempt) ||
    !submitAttemptMatchesPage(current, url) ||
    (await chrome.tabs.get(tabId)).url !== url ||
    usable(await read())
  )
    return;
  await JobsPrivateSession.commit(epoch, {
    [key]: {
      appUrl: attempt.jobUrl,
      title: String(resolved.title).slice(0, 500),
      company: String(resolved.company || "").slice(0, 200),
      description: "",
    },
  });
  await chrome.runtime
    .sendMessage({ type: "jobs:panel-changed", tabId })
    .catch(() => {});
}
function documentTitle(sender) {
  return sender.tab?.title || "Application";
}
const types = new Set([
  "jobs:receipt-context-observed",
  "jobs:receipt-submit-observed",
  "jobs:receipt-link-observed",
  "jobs:applied-status-observed",
  "jobs:submitted-notice-observed",
  "jobs:receipt-window",
  "jobs:job-title-observed",
  "jobs:icims-iform-step",
  "getAutofillConfig",
  "storeJobDetails",
  "saveApplication",
  "saveResponses",
  "jobs:responses-reconfirm",
  "jobs:application-status",
  "jobs:application-run",
  "jobs:sign-in-attempt",
  "jobs:sign-in-memory",
  "jobs:sign-in-memory-clear",
]);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!types.has(message?.type)) return;
  handle(message, sender).then(
    (data) => reply({ data, ...(data?.ok ? { ok: true } : {}) }),
    (error) => reply({ error: error.message }),
  );
  return true;
});
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "generate-response") return;
  let disconnected = false,
    busy = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });
  port.onMessage.addListener(async (message) => {
    if (message?.type !== "GENERATE_RESPONSE" || busy || disconnected) return;
    busy = true;
    try {
      const sender = port.sender;
      if (sender?.id !== chrome.runtime.id || !sender.tab?.id)
        throw Error("Application tab required");
      const operation = await JobsAnswerContext.create(sender, {
          postingDetails: true,
        }),
        { bound, job } = operation;
      const result = await JobsRequests.generateAnswer({
        answerProtocol: ANSWER_PROTOCOL,
        jobUrl: job?.appUrl || operation.url || "",
        profileId: bound.id,
        profileVersion: bound.lastSync,
        prompt: String(message.prompt || "").slice(0, 4000),
        additionalContext: String(message.additionalContext || "").slice(
          0,
          4000,
        ),
        jobTitle: job?.title || "",
        jobDescription: job?.description || "",
      });
      await operation.verify();
      if (disconnected) return;
      port.postMessage({ type: "STREAM_UPDATE", text: result.text });
      port.postMessage({
        type: "STREAM_END",
        responseId: result.responseId,
        source: result.source,
      });
    } catch (error) {
      if (!disconnected)
        port.postMessage({ type: "STREAM_ERROR", error: error.message });
    } finally {
      busy = false;
    }
  });
});
