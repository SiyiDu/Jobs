import { JobsRequests } from "./sync-requests.js";
import { syncState, submissionUrl } from "./sync-state.js";
import { JobsDocumentStore } from "./document-store.js";
import { CLIENT_PROTOCOL_HEADERS } from "../../../../services/jobs-radar/contracts/client-headers.js";
import { JobsPrivateSession } from "./private-session.js";
import { checkRecoveryPause } from "./recovery-pause.js";
import { JobsBrand } from "./brand.js";
import { publicJobUrl, publicPageUrl } from "./public-job-url.js";
import { applicationStorage } from "./application-storage.js";
import {
  bamboohrCareersList,
  redirectedLaunchPosting,
  retainedAvailabilityPosting,
  validAvailabilityPosting,
  workdayLoginPosting,
} from "./availability-context.js";
import { observedAvailabilityRedirect } from "./availability-redirect-background.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsAvailabilityRules } from "./availability-rules.js";
import { JobsManagementSync } from "./management-sync.js";
import {
  sameSubmitAttempt,
  rememberSubmitAttempt,
  readSubmitAttempt,
  RECEIPT_WINDOW_MS,
} from "./tab-submissions.js";
import {
  receiptJobUrl,
  publicSuccessRoute,
  receiptSite,
  receiptPosting,
  sameReceiptPosting,
  receiptRequiresAttempt,
  receiptMatchesAttempt,
  isUnavailableReceiptPage,
} from "./receipt-sites.js";
import { decisionMatches } from "./receipt-decision.js";
import { receiptContext } from "./receipt-context.js";
import { notifyPanel } from "./panel-state.js";
export let JobsSync;
export function initializeSync() {
  if (JobsSync) return;
  const ORIGIN = JobsBrand.origin;
  // The Profile snapshot a receipt carries (see record).
  const RECEIPT_SNAPSHOT = ["profile_version", "resume_name", "resume_sha256"];
  const { serial, read, write } = syncState;
  let flushing;
  const siteSender = (sender) => {
    try {
      return !!sender.tab && new URL(sender.url).origin === ORIGIN;
    } catch {
      return false;
    }
  };
  const cleanUrl = publicJobUrl;
  const jobKey = (value) => {
    const key = JobsJobMatch.key(value);
    if (!key) throw Error("Job identity unavailable");
    return key;
  };
  const publicStatus = async (state) => {
    const accountsConnected = !!(
      state.token &&
      state.profileToken &&
      state.accountToken &&
      !state.disabled
    );
    const status = accountsConnected
      ? (await chrome.storage.local.get("jobsAccountStatus")).jobsAccountStatus
      : undefined;
    return {
      accountsConnected,
      accountSync: !accountsConnected
        ? "disconnected"
        : status === "ok" || status === "retry" || status === "conflict"
          ? status
          : "syncing",
      installed: true,
      connected: !!state.token,
      profilesConnected: !!state.profileToken,
      disabled: !!state.disabled,
      queued: state.outbox.length,
      needsConfirmation: state.needsConfirmation || 0,
      error: state.error || "",
      lastSynced: state.lastSynced || null,
    };
  };
  async function announce() {
    const status = await serial(async () => publicStatus(await read()));
    const tabs = await chrome.tabs.query({ url: ORIGIN + "/*" });
    await Promise.allSettled(
      tabs.map((tab) =>
        chrome.tabs.sendMessage(tab.id, {
          type: "jobs:sync-status",
          ...status,
        }),
      ),
    );
  }
  async function record(application, source) {
    const epoch = JobsPrivateSession.epoch;
    try {
      if (!source?.url || application.status !== "applied") return false;
      const page = new URL(source.url),
        url = submissionUrl(application.jobLink);
      if (!["https:", "http:"].includes(page.protocol)) return false;
      const target = new URL(url);
      const receiptUrl = receiptJobUrl(source.url),
        knownReceipt = !!receiptUrl || !!receiptSite(source.url);
      const sourceKey = JobsJobMatch.key(source.url);
      const comeet = sourceKey && JSON.parse(sourceKey)[1] === "comeet";
      let confirmationSource = comeet
        ? JobsJobMatch.same(source.url, url)
        : knownReceipt
          ? !receiptRequiresAttempt(source.url) &&
            !!receiptUrl &&
            (sameReceiptPosting(source.url, url) ||
              (!receiptPosting(source.url) &&
                JobsJobMatch.same(receiptUrl, url)))
          : page.hostname === target.hostname ||
            JobsJobMatch.same(source.url, url);
      if (
        !confirmationSource &&
        source.proof === "ats_confirmation" &&
        Number.isInteger(source.tabId) &&
        knownReceipt
      ) {
        const attempt = await readSubmitAttempt(source.tabId);
        const context = await receiptContext(source.tabId, source.url);
        const age = Date.now() - attempt?.at;
        const matchesReceipt = receiptMatchesAttempt(source.url, url);
        confirmationSource =
          !!attempt &&
          age >= 0 &&
          age <= RECEIPT_WINDOW_MS &&
          (JobsJobMatch.same(attempt.jobUrl, url) ||
            (matchesReceipt &&
              publicSuccessRoute(source.url) &&
              receiptMatchesAttempt(source.url, attempt.jobUrl))) &&
          (matchesReceipt ||
            (!!context && JobsJobMatch.same(context.jobUrl, url)));
      }
      if (source.decisionPage) {
        const attempt = await readSubmitAttempt(source.tabId);
        if (
          !sameSubmitAttempt(attempt, source.decisionAttempt) ||
          !JobsJobMatch.same(attempt.jobUrl, url) ||
          source.url !== source.decisionPage.url ||
          !decisionMatches(attempt, source.decisionPage)
        )
          return false;
        confirmationSource = true;
      }
      // Indeed's receipt lives on SmartApply, while the job lives on www.indeed.
      // Only the background's existing, server-resolved tab binding may bridge
      // those hosts. A job URL or source URL supplied in an event is insufficient.
      if (
        !confirmationSource &&
        source.proof === "ats_confirmation" &&
        Number.isInteger(source.tabId) &&
        page.hostname === "smartapply.indeed.com" &&
        ["indeed.com", "www.indeed.com"].includes(target.hostname) &&
        /(?:^|\/)post-apply(?:\/|$)/.test(page.pathname)
      ) {
        const binding = /** @type {import('./tab-profiles').TabBinding} */ (
          (await chrome.storage.session.get("jobsTabBinding:" + source.tabId))[
            "jobsTabBinding:" + source.tabId
          ]
        );
        const key = JobsJobMatch.key(url);
        if (key && /^[a-f0-9]{24}$/.test(binding?.websiteJobId || "")) {
          const bytes = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(key),
          );
          const digest =
            "job:" +
            Array.from(new Uint8Array(bytes), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join("");
          confirmationSource = binding.jobKey === digest;
        }
      }
      const proof =
        source.proof === "ats_confirmation" && confirmationSource
          ? "ats_confirmation"
          : ["submit_attempt", "submit_validation_error"].includes(source.proof)
            ? source.proof
            : "tracker_record";
      const payload = /** @type {import('./sync-types').EventPayload} */ ({
        event_id: source.eventId || crypto.randomUUID(),
        job_url: url,
        job_title: String(application.jobTitle || "").slice(0, 500),
        company: String(application.companyName || "").slice(0, 250),
        observed_at: new Date().toISOString(),
        proof,
      });
      if (
        source.embeddedSourceUrl &&
        comeet &&
        JobsJobMatch.same(source.url, url)
      )
        payload.embedded_source_url = cleanUrl(source.embeddedSourceUrl);
      if (source.profileId) payload.profile_id = source.profileId;
      if (application.profileName)
        payload.profile_name = application.profileName;
      // The Profile version and resume this application used. The record
      // keeps the first receipt that names them.
      if (source.profileId && source.profileVersion)
        payload.profile_version = String(source.profileVersion).slice(0, 100);
      if (source.profileId && source.resumeName)
        payload.resume_name = String(source.resumeName).slice(0, 300);
      if (source.profileId && /^[a-f0-9]{64}$/.test(source.resumeSha256 || ""))
        payload.resume_sha256 = source.resumeSha256;
      const stored = await serial(async () => {
        JobsPrivateSession.assertCurrent(epoch);
        const state = await read();
        JobsPrivateSession.assertCurrent(epoch);
        if (state.disabled) return false;
        const parsedDate = new Date(application.date || Date.now());
        const day = Number.isNaN(parsedDate.valueOf())
          ? new Date().toISOString().slice(0, 10)
          : parsedDate.toISOString().slice(0, 10);
        const identity = jobKey(url);
        const dedupe = JSON.stringify([identity, day, proof]);
        state.seen ||= {};
        if (state.seen[dedupe]) return true;
        // Older packages included the heading. A receipt and its click
        // observer often see different headings for the same posting.
        if (
          Object.keys(state.seen).some((key) => {
            try {
              const old = JSON.parse(key);
              return (
                old.length === 4 &&
                old[0] === identity &&
                old[2] === day &&
                old[3] === proof
              );
            } catch {
              return false;
            }
          })
        )
          return true;
        if (Number.isInteger(source.tabId)) {
          const binding = /** @type {import('./tab-profiles').TabBinding} */ (
            (
              await chrome.storage.session.get("jobsTabBinding:" + source.tabId)
            )["jobsTabBinding:" + source.tabId]
          );
          if (binding?.websiteJobId)
            payload.website_job_id = binding.websiteJobId;
        }
        state.outbox.push({ payload, attempts: 0, next: 0 });
        state.seen[dedupe] = Date.now();
        for (const [key, at] of Object.entries(state.seen))
          if (Date.now() - at > 90 * 86400000) delete state.seen[key];
        JobsPrivateSession.assertCurrent(epoch);
        try {
          await write(state);
        } catch (error) {
          // The page can exit on a verified receipt. Retry a transient local
          // storage failure inside this serialized write with the same event ID.
          if (proof !== "ats_confirmation") throw error;
          JobsPrivateSession.assertCurrent(epoch);
          await write(state);
        }
        return true;
      });
      // The receipt's tab attribution is secondary; the saved event stands.
      if (proof === "submit_attempt" && Number.isInteger(source.tabId))
        await rememberSubmitAttempt(
          source.tabId,
          url,
          payload.event_id,
          source.workdayDocument,
        ).catch(() => {});
      void flush();
      // A downgraded tracker event does not acknowledge a site receipt.
      return stored && proof === "ats_confirmation";
    } catch (error) {
      throw Error("申请事件未保存：" + String(error.message || error));
    }
  }
  async function availability(msg, sender, loginPosting = "") {
    if (
      sender.id !== chrome.runtime.id ||
      !sender.tab ||
      sender.frameId !== 0 ||
      typeof msg.url !== "string"
    )
      throw Error("Invalid page");
    if (sender.url !== msg.url) {
      // History API transitions retain sender.url. Verify the claimed live
      // URL in the sending document, then reject a tab that navigated away.
      if (!sender.documentId) throw Error("Invalid page");
      const document = await chrome.tabs.sendMessage(
        sender.tab.id,
        { type: "jobs:document-check" },
        { documentId: sender.documentId },
      );
      if (document?.url !== msg.url) throw Error("Invalid page");
      const tab = await chrome.tabs.get(sender.tab.id);
      if (tab.url !== msg.url) throw Error("Invalid page");
    }
    const url = loginPosting || publicPageUrl(msg.url);
    if (!url || new URL(url).origin === ORIGIN) throw Error("Invalid job URL");
    const applicationKey = "jobsApplicationRun:" + sender.tab.id;
    const application =
      /** @type {import('./application-run').ApplicationRecord | undefined} */ (
        (await applicationStorage.get(applicationKey))[applicationKey]
      );
    const observing = msg.type === "jobs:availability-observe";
    const bamboohrList = bamboohrCareersList(new URL(url));
    const redirect = observing ? observedAvailabilityRedirect(sender) : null;
    const navigationPosting =
      redirect &&
      [
        "redirect_job_missing",
        "job_missing",
        "applications_closed",
        "page_missing",
      ].includes(msg.code)
        ? redirect.postingUrl
        : "";
    const postingUrl =
      msg.postingUrl ||
      navigationPosting ||
      retainedAvailabilityPosting(url, application);
    const throughNavigation =
      !!navigationPosting && postingUrl === navigationPosting;
    if (
      (postingUrl &&
        (msg.postingUrl || (observing && !throughNavigation)) &&
        !validAvailabilityPosting(url, postingUrl, msg.code)) ||
      (observing && msg.code === "greenhouse_job_missing" && !postingUrl) ||
      (observing && bamboohrList && msg.code !== "redirect_job_missing") ||
      (observing &&
        msg.code === "redirect_job_missing" &&
        (!redirect?.confirmed || !throughNavigation))
    )
      throw Error("Invalid terminal posting identity");
    if (observing && isUnavailableReceiptPage(url) && !postingUrl)
      return { state: "unmatched" };
    const pageKey = bamboohrList ? null : JobsJobMatch.key(url);
    const launchUrl =
      observing &&
      !postingUrl &&
      ["page_missing", "job_missing"].includes(msg.code) &&
      pageKey &&
      JSON.parse(pageKey)[1] === "exact"
        ? redirectedLaunchPosting(msg.url, application)
        : "";
    if (loginPosting && application?.job && application.job !== pageKey)
      throw Error("登录页与当前申请的岗位不一致");
    const documentKey = sender.documentId
      ? JSON.stringify([
          "availability-document",
          sender.tab.id,
          sender.documentId,
          url,
        ])
      : "";
    const postingKey =
      pageKey ||
      (postingUrl && JobsJobMatch.key(postingUrl)) ||
      JSON.stringify(["availability-page", url]);
    const result = await serial(async () => {
      const state = await read();
      if (state.disabled) throw Error("同步已关闭，岗位未移除");
      state.availability ||= {};
      const key =
        documentKey &&
        (throughNavigation || (!observing && state.availability[documentKey]))
          ? documentKey
          : postingKey;
      let row = state.availability[key];
      if (msg.type === "jobs:availability-status") {
        // Auto-close checks from the exact document without a posting hint.
        if (!row && !pageKey && !msg.postingUrl && sender.documentId) {
          const matches = Object.values(state.availability).filter(
            (entry) =>
              entry.tabId === sender.tab.id &&
              entry.documentId === sender.documentId &&
              entry.payload.job_url === url,
          );
          if (matches.length === 1) row = matches[0];
        }
        return {
          code: row?.payload.code,
          quote: row?.payload.quote,
          removal_detail: row?.payload.detail || row?.result?.removal_detail,
          ...(row?.tabId === sender.tab.id &&
          row.documentId === sender.documentId
            ? { postingUrl: row.payload.posting_url || row.launchUrl }
            : {}),
          ...(row?.undo && row.result?.state === "removed"
            ? { ...row.result, state: "restoring", sync_error: state.error }
            : row?.result || {
                state: row ? "pending" : "ready",
                event_id: row?.payload.event_id,
                sync_error: row ? state.error : "",
              }),
        };
      }
      if (msg.type === "jobs:availability-restore") {
        if (
          !row ||
          row.payload.event_id !== msg.eventId ||
          row.result?.state !== "removed"
        )
          throw Error("没有可恢复的移除记录");
        if (!row.undo) {
          row.undo = {
            event_id: crypto.randomUUID(),
            proof: "undo_unavailable",
            removal_event: msg.eventId,
          };
          state.outbox.push({
            payload: row.undo,
            availabilityKey: key,
            attempts: 0,
            next: 0,
          });
        }
        row.tabId = sender.tab.id;
        await write(state);
        return { ...row.result, state: "restoring" };
      }
      const manual = msg.type === "jobs:availability-delete";
      if (
        manual &&
        (typeof msg.detail !== "string" ||
          !msg.detail.trim() ||
          msg.detail.length > 500)
      )
        throw Error("请填写删除原因（最多 500 字）");
      if (
        !manual &&
        (JobsAvailabilityRules?.code(msg.quote) !== msg.code || !msg.code)
      )
        throw Error("Invalid terminal message");
      // A direct visit may already have left an unmatched receipt for
      // the landing URL. It cannot acknowledge a different listed entry.
      if (
        launchUrl &&
        row?.result &&
        row.launchUrl !== launchUrl &&
        ["unmatched", "reported"].includes(row.result.state)
      )
        row = null;
      // A missing URL and an employer closing the entire posting carry
      // different evidence, even when they share a normalized posting key.
      if (
        !manual &&
        row?.payload.code === "page_missing" &&
        msg.code !== "page_missing"
      )
        row = null;
      // Explicit owner deletion may follow an undo. In-flight removals keep their ID.
      if (
        manual &&
        row?.result &&
        [
          "restored",
          "reported",
          "expired",
          "unmatched",
          "protected",
          "restore_expired",
          "restore_conflict",
        ].includes(row.result.state)
      )
        row = null;
      if (!row) {
        const payload = {
          event_id: crypto.randomUUID(),
          proof: manual ? "manual_remove" : "ats_unavailable",
          job_url: url,
          observed_at: new Date().toISOString(),
          code: manual ? "manual" : msg.code,
          quote: manual
            ? "用户在插件中手动删除岗位"
            : JobsAvailabilityRules.normalize(msg.quote),
        };
        if (!manual && postingUrl) payload.posting_url = postingUrl;
        if (manual) payload.detail = msg.detail.trim();
        const binding = /** @type {import('./tab-profiles').TabBinding} */ (
          (await chrome.storage.session.get("jobsTabBinding:" + sender.tab.id))[
            "jobsTabBinding:" + sender.tab.id
          ]
        );
        const hint = binding?.websiteJobId;
        if (hint && !throughNavigation) payload.website_job_id = hint;
        row = state.availability[key] = {
          payload,
          ...(launchUrl ? { launchUrl } : {}),
          tabId: sender.tab.id,
          at: Date.now(),
        };
        // Keep the live document URL locally for status and auto-close.
        // Sync the verified posting address when the employer redirected it.
        const original =
          throughNavigation ||
          (postingUrl && new URL(url).origin === "https://app.careerpuck.com")
            ? postingUrl
            : launchUrl;
        const event = original
          ? { ...payload, job_url: original, posting_url: undefined }
          : payload;
        state.outbox.push({
          payload: event,
          availabilityKey: key,
          attempts: 0,
          next: 0,
        });
      }
      row.tabId = sender.tab.id;
      if (postingUrl || launchUrl) row.documentId = sender.documentId;
      // Keep outstanding receipts and their undo metadata until acknowledged.
      for (const [k, item] of Object.entries(state.availability))
        if (
          item.at < Date.now() - 7 * 86400000 &&
          !state.outbox.some((e) => e.availabilityKey === k)
        )
          delete state.availability[k];
      await write(state);
      return (
        row.result || {
          state: "pending",
          event_id: row.payload.event_id,
          removal_detail: row.payload.detail,
        }
      );
    });
    if (msg.type === "jobs:availability-status") return result;
    void flush();
    return result;
  }
  async function jobAction(msg, sender) {
    if (
      sender.id !== chrome.runtime.id ||
      !["status", "delete", "restore"].includes(msg.action)
    )
      throw Error("Invalid job action");
    if (sender.tab || sender.url !== chrome.runtime.getURL("popup.html"))
      throw Error("请从插件小窗口操作");
    if (!Number.isInteger(msg.tabId)) throw Error("没有可操作的岗位页面");
    const tab = await chrome.tabs.get(msg.tabId);
    if (!tab || tab.url !== msg.url) throw Error("页面已变化，请重新打开插件");
    if (!tab.active) throw Error("页面已切换，请重新打开插件");
    const loginPosting = workdayLoginPosting(tab.url);
    const url = cleanUrl(loginPosting || tab.url);
    if (new URL(url).origin === ORIGIN || !JobsJobMatch.key(url))
      throw Error("当前页面无法识别岗位");
    const result = await availability(
      {
        ...msg,
        type: {
          status: "jobs:availability-status",
          delete: "jobs:availability-delete",
          restore: "jobs:availability-restore",
        }[msg.action],
      },
      { id: chrome.runtime.id, tab, frameId: 0, url: tab.url },
      loginPosting ? url : "",
    );
    if (
      msg.action === "status" &&
      ["ready", "protected", "unmatched", "reported"].includes(result.state)
    ) {
      const current = await JobsRequests.resolveJob(url).catch(() => null);
      if (current?.state === "unmatched")
        return { ...result, state: "unmatched" };
      if (current?.removal?.removed)
        return { ...result, state: "already_removed" };
      if (current?.removal?.allowed) return { ...result, state: "ready" };
    }
    return result;
  }
  async function run() {
    for (let i = 0; i < 10; i++) {
      const epoch = JobsPrivateSession.epoch;
      const snapshot = await serial(read);
      if (!snapshot.token || snapshot.disabled) break;
      const entry = snapshot.outbox.find((item) => item.next <= Date.now());
      if (!entry) break;
      let result,
        refused = "",
        code = 0;
      try {
        const response = await fetch(ORIGIN + "/api/extension/events", {
          method: "POST",
          credentials: "omit",
          headers: {
            ...CLIENT_PROTOCOL_HEADERS,
            "Content-Type": "application/json",
            Authorization: "Bearer " + snapshot.token,
          },
          body: JSON.stringify(entry.payload),
          signal: AbortSignal.timeout(10000),
        });
        code = response.status;
        // Receipts remain valid for the same grant after a private-cache
        // refresh. Only a pause response may invalidate the captured epoch.
        if (response.status === 503) await checkRecoveryPause(response, epoch);
        if (response.ok) result = await response.json();
        else if (response.status === 400)
          refused = String(
            (await response.json().catch(() => null))?.error || "",
          );
      } catch {
        /* Persist the receipt and retry on the next alarm. */
      }
      const availabilityRow = await serial(async () => {
        const state = await read();
        if (state.token !== snapshot.token) return;
        const current = state.outbox.find(
          (item) => item.payload.event_id === entry.payload.event_id,
        );
        if (!current) return;
        const snapshotFields = RECEIPT_SNAPSHOT.filter(
          (key) => key in current.payload,
        );
        let acknowledgedAvailability;
        if (code === 426) {
          state.error = "服务器不支持当前同步协议，待同步记录仍保存在本地。";
          current.next = Date.now() + 86400000;
        } else if (
          code === 400 &&
          snapshotFields.length &&
          ["Invalid request fields", "Unexpected receipt fields"].includes(
            refused,
          )
        ) {
          // A server older than the receipt's Profile snapshot (a rolled-back
          // service, or an extension updated before the release) still
          // records the submission itself; the snapshot is left out.
          for (const key of snapshotFields) delete current.payload[key];
          current.next = 0;
        } else if (code === 401) {
          delete state.token;
          state.error = "连接已过期，请打开 jobs 网站重新连接";
        } else if (
          entry.availabilityKey &&
          result?.event_id === entry.payload.event_id &&
          [
            "reported",
            "removed",
            "already_removed",
            "protected",
            "unmatched",
            "expired",
            "restored",
            "restore_expired",
            "restore_conflict",
          ].includes(result.state)
        ) {
          const row = state.availability?.[entry.availabilityKey];
          if (
            row &&
            (row.payload.event_id === entry.payload.event_id ||
              row.undo?.event_id === entry.payload.event_id)
          ) {
            row.result = result;
            acknowledgedAvailability = row;
          }
          state.outbox = state.outbox.filter((item) => item !== current);
          state.lastSynced = Date.now();
          state.error = "";
        } else if (
          result &&
          result.event_id === entry.payload.event_id &&
          [
            "submitted",
            "submitted_unconfirmed",
            "ignored_after_undo",
            "submission_error",
            "submitted_error",
            "already_submitted",
            "recorded",
            "needs_confirmation",
          ].includes(result.state)
        ) {
          state.outbox = state.outbox.filter((item) => item !== current);
          if (result.state === "needs_confirmation")
            state.needsConfirmation = (state.needsConfirmation || 0) + 1;
          state.lastSynced = Date.now();
          state.error = "";
        } else {
          current.attempts++;
          current.next =
            Date.now() +
            Math.min(86400000, 60000 * 2 ** Math.min(current.attempts, 11));
          state.error =
            result?.state === "unmatched"
              ? "有投递暂未匹配到网站岗位，已保留并会重试"
              : result?.state === "held"
                ? "岗位正在处理中，稍后自动同步"
                : "有记录待同步，将自动重试";
        }
        await write(state);
        return acknowledgedAvailability;
      });
      if (availabilityRow) {
        const { tabId, payload } = availabilityRow;
        // Extension views can read the committed receipt even if the
        // recruiting page misses this push or its timers are throttled.
        void notifyPanel(tabId);
        if (payload.proof !== "manual_remove")
          void chrome.tabs
            .sendMessage(
              tabId,
              {
                type: "jobs:availability-result",
                url: payload.job_url,
                postingUrl: payload.posting_url,
                data: result,
              },
              { frameId: 0 },
            )
            .catch(() => {});
      }
      if (code === 401 || code === 426) break;
    }
    await announce();
  }
  function flush() {
    if (!flushing)
      flushing = run()
        .catch(() => {})
        .finally(() => {
          flushing = undefined;
        });
    return flushing;
  }
  async function reconnectCheck(profileToken, epoch) {
    const fail = (message) => {
      throw Object.assign(Error(message), { connectionMessage: message });
    };
    const pending = (await JobsDocumentStore?.pendingSnapshot?.()) || {};
    const ids = Object.keys(pending)
      .filter((key) => key.startsWith("jobsResponses:"))
      .map((key) => key.slice("jobsResponses:".length));
    let allowed = new Set();
    if (ids.length) {
      if (!profileToken)
        fail("有个人回答待恢复，请同时连接对应的 Profile 后重试");
      const response = await fetch(ORIGIN + "/api/extension/profiles", {
        method: "GET",
        credentials: "omit",
        headers: {
          ...CLIENT_PROTOCOL_HEADERS,
          Authorization: "Bearer " + profileToken,
        },
        signal: AbortSignal.timeout(20000),
      });
      await checkRecoveryPause(response, epoch);
      const list = await response.json();
      if (!response.ok || !Array.isArray(list))
        fail("无法核对待恢复回答所属的 Profile，原草稿已保留");
      allowed = new Set(list.map((row) => row.id));
    }
    return async () => {
      const current = (await JobsDocumentStore?.pendingSnapshot?.()) || {};
      if (
        Object.keys(current).some(
          (key) =>
            key.startsWith("jobsResponses:") &&
            !allowed.has(key.slice("jobsResponses:".length)),
        )
      )
        fail("新连接不包含待恢复回答的原 Profile，已保留草稿且未更换连接");
    };
  }
  async function message(msg, sender) {
    if (!siteSender(sender)) throw Error("Invalid site");
    if (msg.type === "jobs:sync-status")
      return serial(async () => publicStatus(await read()));
    if (msg.type === "jobs:sync-pair-info")
      return serial(async () => {
        const state = await read();
        await write(state);
        return {
          deviceId: state.deviceId,
          extensionId: chrome.runtime.id,
          ...(await publicStatus(state)),
        };
      });
    if (msg.type === "jobs:sync-accounts") {
      return serial(async () => {
        const state = await read();
        if (
          !state.token ||
          !state.profileToken ||
          state.disabled ||
          state.deviceId !== msg.deviceId ||
          typeof msg.token !== "string" ||
          !/^[A-Za-z0-9_-]{64}$/.test(msg.token)
        )
          throw Error("Invalid account grant");
        await chrome.storage.local.set({ jobsAccountStatus: "syncing" });
        state.accountToken = msg.token;
        await write(state);
        return { ok: true };
      });
    }
    if (msg.type === "jobs:sync-connect") {
      if (
        typeof msg.token !== "string" ||
        !/^[A-Za-z0-9_-]{64}$/.test(msg.token)
      )
        throw Error("Invalid connection");
      const profileToken =
        typeof msg.profileToken === "string" &&
        /^[A-Za-z0-9_-]{64}$/.test(msg.profileToken)
          ? msg.profileToken
          : undefined;
      const epoch = JobsPrivateSession.epoch;
      const previous = await serial(read);
      const changing =
        previous.disabled ||
        previous.token !== msg.token ||
        (profileToken && previous.profileToken !== profileToken);
      const checkPending = changing
        ? await reconnectCheck(profileToken, epoch)
        : async () => {};
      await serial(async () => {
        const state = await read();
        JobsPrivateSession.assertCurrent(epoch);
        const changed =
          state.disabled ||
          state.token !== msg.token ||
          (profileToken && state.profileToken !== profileToken);
        if (changed) {
          await JobsPrivateSession.clear(
            checkPending,
            JobsDocumentStore?.pendingSnapshot,
          );
          delete state.profileToken;
          delete state.accountToken;
        }
        state.token = msg.token;
        if (profileToken) state.profileToken = profileToken;
        state.disabled = false;
        state.error = "";
        state.outbox.forEach((item) => {
          item.next = 0;
        });
        await write(state);
      });
      void flush();
      void JobsManagementSync?.profiles();
      void JobsManagementSync?.sync?.();
      return { ok: true };
    }
    if (msg.type === "jobs:sync-disconnect") {
      await JobsManagementSync?.prepareConnectionChange?.();
      await serial(async () => {
        const state = await read();
        await JobsPrivateSession.clear(
          JobsManagementSync?.assertNoPendingResponses,
        );
        delete state.token;
        delete state.profileToken;
        delete state.accountToken;
        state.disabled = true;
        await write(state);
      });
      await announce();
      return { ok: true };
    }
    throw Error("Unknown message");
  }
  JobsSync = {
    record,
    /** @param {{postingUrl?: string, code?: string}} [posting] */
    availabilityStatus: (url, sender, posting) =>
      availability(
        {
          type: "jobs:availability-status",
          url,
          postingUrl: posting?.postingUrl,
          code: posting?.code,
        },
        sender,
      ),
    flush,
  };
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type === "jobs:job-action") {
      jobAction(msg, sender).then(reply, (error) =>
        reply({ error: error.message }),
      );
      return true;
    }
    if (
      [
        "jobs:availability-observe",
        "jobs:availability-restore",
        "jobs:availability-status",
      ].includes(msg?.type)
    ) {
      availability(msg, sender).then(reply, (error) =>
        reply({ error: error.message }),
      );
      return true;
    }
    if (
      ![
        "jobs:sync-status",
        "jobs:sync-pair-info",
        "jobs:sync-accounts",
        "jobs:sync-connect",
        "jobs:sync-disconnect",
      ].includes(msg?.type)
    )
      return;
    message(msg, sender).then(reply, (error) =>
      reply({ error: error.connectionMessage || "无法连接插件" }),
    );
    return true;
  });
  const schedule = () =>
    chrome.alarms.create("jobs-sync", { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "jobs-sync") void flush();
  });
  chrome.runtime.onStartup.addListener(() => {
    schedule();
    void flush();
  });
  chrome.runtime.onInstalled.addListener(() => {
    schedule();
    void flush();
  });
  schedule();
}
