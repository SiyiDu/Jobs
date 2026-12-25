import {
  consoleUrl,
  isConsole,
  isPanel,
  panelKey,
  storePanelRecord,
  panelStatusLocation,
  readPanelRecord,
} from "./panel-state.js";
import { applicationRunKey } from "./application-run.js";
import { issueHint, nextQuickPage } from "./console-model.js";
import { readOperator } from "./operator-background.js";
import { ultiproHostedOrigin } from "./ultipro-account.js";
import { JobsBrand } from "./brand.js";
import { JobsTabProfiles } from "./tab-profiles.js";
import { submitAttemptKey, submissionJobForPage } from "./tab-submissions.js";
import { withAvailabilityReceipt } from "./panel-availability.js";
import { readBrowserErrorObservation } from "./panel-page-observation.js";
import { careerPostingHint } from "../../source/configuration.js";

// The answer console reads every open application tab through the same
// per-tab status and review records as the side panel. Answers stay in their
// source documents; this module only routes, focuses and opens.
const pickStatus = (status) =>
  status && {
    id: status.id,
    text: status.text,
    phase: status.phase || "",
    canFill: status.canFill === true,
    canRestore: status.canRestore === true,
    dismissible: status.dismissible === true,
  };

export async function consoleSnapshot({
  reviews = true,
  queueTabs = undefined,
  tabIds = undefined,
} = {}) {
  const tabs = (queueTabs ?? (await chrome.tabs.query({}))).filter(
    (tab) =>
      /^https?:/.test(tab.url || "") && (!tabIds || tabIds.includes(tab.id)),
  );
  const keys = tabs.flatMap((tab) => [
    panelKey(tab.id, "review"),
    panelKey(tab.id, "status"),
    panelKey(tab.id, "deferred"),
    "jobsTabBinding:" + tab.id,
    ...(queueTabs
      ? []
      : ["job_" + tab.id, "job_company_" + tab.id, submitAttemptKey(tab.id)]),
  ]);
  if (!tabs.length) return [];
  const [stored, runs] =
    /** @type {[Record<string, any>, Record<string, any>]} */ (
      await Promise.all([
        chrome.storage.session.get(keys),
        chrome.storage.local.get(
          tabs.flatMap((tab) =>
            queueTabs
              ? [applicationRunKey(tab.id), "jobsOperator:" + tab.id]
              : [applicationRunKey(tab.id)],
          ),
        ),
      ])
    );
  const rows = [];
  let cursor = 0;
  // At most four documents are read concurrently. A suspended/unresponsive
  // page cannot hold the entire console hostage.
  async function readTab(tab) {
    const route = stored[panelKey(tab.id, "review")],
      status = stored[panelKey(tab.id, "status")],
      binding = stored["jobsTabBinding:" + tab.id],
      run = runs[applicationRunKey(tab.id)];
    // UI observations do not affect how many tabs the board keeps open.
    const browserError =
      !queueTabs &&
      (route ||
        status ||
        binding ||
        run ||
        stored["job_" + tab.id] ||
        /(^|\.)icims\.(?:com|eu)$/.test(new URL(tab.url).hostname) ||
        careerPostingHint(tab.url))
        ? await readBrowserErrorObservation(tab)
        : null;
    const liveRoute = !browserError && route?.url === tab.url ? route : null,
      liveStatus =
        !browserError && status?.url === (await panelStatusLocation(tab.url))
          ? status
          : null;
    if (!liveRoute && !liveStatus && !browserError) return null;
    let review = null;
    if (liveRoute && reviews)
      try {
        const request = chrome.tabs.sendMessage(
          tab.id,
          { type: "jobs:review-read", id: liveRoute.id },
          { documentId: liveRoute.documentId },
        );
        let timer;
        const result = await Promise.race([
          request,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), 2000);
          }),
        ]).finally(() => clearTimeout(timer));
        if (result?.data?.id === liveRoute.id)
          review = {
            id: liveRoute.id,
            documentId: liveRoute.documentId,
            data: result.data,
          };
      } catch {}
    const reported = await withAvailabilityReceipt(tab, liveStatus);
    // A run spans redirects and reloads. Unbound pages fall back to the current document.
    const queueId =
      run?.id ||
      binding?.websiteJobId ||
      binding?.jobKey ||
      liveRoute?.documentId ||
      liveStatus?.documentId;
    const row = {
      tabId: tab.id,
      queueId,
      deferred: !!queueId && stored[panelKey(tab.id, "deferred")] === queueId,
      pendingCount: liveRoute?.summary?.count,
      issue: liveRoute?.summary?.issue || issueHint(reported?.blockers),
      status: browserError || pickStatus(reported),
      review,
      reviewPending: !!liveRoute,
      operator: queueTabs
        ? runs["jobsOperator:" + tab.id]?.mode
        : (await readOperator(tab.id)).mode,
    };
    if (queueTabs) return row;
    const job = submissionJobForPage(
      stored["job_" + tab.id],
      stored[submitAttemptKey(tab.id)],
      tab.url,
      stored["job_company_" + tab.id],
    );
    const profile = await JobsTabProfiles?.selected?.(tab.id).catch(() => null);
    return {
      ...row,
      windowId: tab.windowId,
      index: tab.index,
      active: tab.active === true,
      title: String(tab.title || "").slice(0, 300),
      url: ultiproHostedOrigin(tab.url) ? new URL(tab.url).origin : tab.url,
      favIconUrl: /^https:/.test(tab.favIconUrl || "") ? tab.favIconUrl : "",
      jobTitle: String(job?.title || "").slice(0, 300),
      company: String(job?.company || "").slice(0, 200),
      // Which Profile fills this page, so a wrong kind binding is visible and
      // a submit confirmation names it. Only its id and name leave the worker.
      profileName: String(profile?.profileName || "").slice(0, 120),
      profileId: String(profile?.id || "").slice(0, 120),
    };
  }
  await Promise.all(
    Array.from({ length: Math.min(4, tabs.length) }, async () => {
      while (cursor < tabs.length) {
        const tab = tabs[cursor++];
        rows.push(await readTab(tab));
      }
    }),
  );
  return rows.filter(Boolean);
}

// Bring an open application to the front without reloading it; optionally
// scroll its review field into view through the page's own locate command.
export async function focusApplication(message) {
  const tab = await chrome.tabs.get(message.tabId);
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
  if (typeof message.itemId !== "string") return { ok: true };
  const route = await readPanelRecord(tab.id, "review");
  if (
    !route ||
    route.id !== message.reviewId ||
    route.documentId !== message.documentId ||
    route.url !== tab.url
  )
    return {
      ok: true,
      located: false,
      error: "网页已打开，但这份题目已变化，请查看当前网页。",
    };
  const result = await chrome.tabs
    .sendMessage(
      tab.id,
      {
        type: "jobs:review-command",
        id: route.id,
        action: "locate",
        itemId: message.itemId,
      },
      { documentId: route.documentId },
    )
    .catch(() => {});
  return {
    ok: true,
    located: result?.ok === true,
    ...(result?.ok === true
      ? {}
      : { error: "网页已打开，但题目暂时无法定位，请在网页中查看。" }),
  };
}

let opening;
export function openConsole(windowId) {
  if (!opening)
    opening = findOrCreateConsole(windowId).finally(() => {
      opening = undefined;
    });
  return opening;
}
async function findOrCreateConsole(windowId) {
  const url = consoleUrl();
  const existing = (await chrome.tabs.query({})).find((tab) => tab.url === url);
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    await chrome.tabs.update(existing.id, { active: true });
    return { ok: true, tabId: existing.id };
  }
  const created = await chrome.tabs.create({
    url,
    ...(Number.isInteger(windowId) ? { windowId } : {}),
  });
  return { ok: true, tabId: created.id };
}

const fromWebsite = (sender) => {
  try {
    return (
      sender.id === chrome.runtime.id &&
      sender.frameId === 0 &&
      new URL(sender.url).origin === JobsBrand.origin
    );
  } catch {
    return false;
  }
};

let initialized = false;
export function initializeConsoleBackground() {
  if (initialized) return;
  initialized = true;
  chrome.commands?.onCommand.addListener((command, tab) => {
    if (command === "open-console") void openConsole(tab?.windowId);
  });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      ![
        "jobs:console-read",
        "jobs:console-focus",
        "jobs:console-defer",
        "jobs:console-open",
      ].includes(message?.type)
    )
      return;
    const run = async () => {
      if (message.type === "jobs:console-open") {
        if (!isPanel(sender) && !fromWebsite(sender))
          throw Error("Extension page required");
        return openConsole(sender.tab?.windowId);
      }
      if (message.type === "jobs:console-defer") {
        const { tabId, queueId, deferred } = message;
        if (
          !isPanel(sender) ||
          !Number.isInteger(tabId) ||
          typeof deferred !== "boolean" ||
          typeof queueId !== "string" ||
          !queueId ||
          queueId.length > 200
        )
          throw Error("Invalid queue action");
        // Read the latest queue before jumping, even if the UI still shows a previous batch.
        const rows = await consoleSnapshot({ reviews: false });
        const row = rows.find((entry) => entry.tabId === tabId);
        if (row?.queueId !== queueId) throw Error("投递页已变化，请重试");
        await storePanelRecord(tabId, "deferred", deferred ? queueId : null);
        const next = deferred && nextQuickPage(rows, tabId);
        return {
          ok: true,
          next: next ? { tabId: next.tabId, windowId: next.windowId } : null,
        };
      }
      if (message.type === "jobs:console-read") {
        if (!isPanel(sender)) throw Error("Extension page required");
        if (
          message.tabIds !== undefined &&
          (!Array.isArray(message.tabIds) ||
            message.tabIds.length > 100 ||
            !message.tabIds.every(Number.isInteger))
        )
          throw Error("Invalid tab selection");
        // The side panel only needs counts; review bodies stay unread.
        return {
          tabs: await consoleSnapshot({
            reviews: isConsole(sender) && !message.summaryOnly,
            tabIds: message.tabIds,
          }),
        };
      }
      if (!isConsole(sender) || !Number.isInteger(message.tabId))
        throw Error("Answer console required");
      return focusApplication(message);
    };
    run().then(
      (data) => reply({ data }),
      (error) => reply({ error: error.message || "无法读取投递页面" }),
    );
    return true;
  });
}
