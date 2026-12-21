import { signInScope } from "./sign-in-scope.js";

const key = (id) => "jobsGmailHelper:" + id;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function isMailHelper(id) {
  return !!(await chrome.storage.session.get(key(id)))[key(id)];
}

// An independent, inactive tab with no opener never inherits an application.
// Register it before navigation so even a redirect to sign-in skips startup.
export async function openWorkdayLink(wait, link, current) {
  const helper = await chrome.tabs.create({
    windowId: wait.tab.windowId,
    active: false,
    url: "about:blank",
  });
  const id = helper.id;
  let loaded = false;
  try {
    await chrome.storage.session.set({ [key(id)]: wait.scope });
    if (!(await current())) return false;
    const blank = await chrome.tabs.get(id);
    if (blank.active || (blank.pendingUrl || blank.url) !== "about:blank")
      return false;
    await chrome.tabs.update(id, { url: link });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await sleep(400);
      const tab = await chrome.tabs.get(id);
      if (tab.active) return false;
      if (
        tab.pendingUrl ||
        tab.url === "about:blank" ||
        tab.status !== "complete"
      )
        continue;
      if (signInScope(tab.url) !== wait.scope) return false;
      // Allow the Workday SPA to send its activation request after load.
      await sleep(1500);
      const settled = await chrome.tabs.get(id);
      if (settled.active) return false;
      if (
        settled.status === "complete" &&
        !settled.pendingUrl &&
        settled.url === tab.url
      ) {
        loaded = true;
        break;
      }
    }
  } finally {
    await closeHelper(id, wait.scope);
  }
  return loaded;
}

async function closeHelper(id, scope) {
  try {
    const tab = await chrome.tabs.get(id);
    const url = tab.pendingUrl || tab.url;
    if (!tab.active && (url === "about:blank" || signInScope(url) === scope))
      await chrome.tabs.remove(id);
  } catch {
    // Already closed. The source tab is never a cleanup target.
  } finally {
    await chrome.storage.session.remove(key(id));
  }
}

// Service worker interrupted during navigation. Never replay a one-time URL.
export async function cleanupHelpers() {
  const tabs = await chrome.tabs.query({});
  const markers = await chrome.storage.session.get(
    tabs.map((tab) => key(tab.id)),
  );
  await Promise.all(
    tabs.map((tab) => {
      const scope = markers[key(tab.id)];
      if (scope) return closeHelper(tab.id, scope);
    }),
  );
}
