import { careerPostingHint } from "../../source/configuration.js";

// The board uses a different content script from ATS pages. Reinstall its
// isolated bridge in place on extension reload, even before Profile pairing.
export async function reconnectBoards() {
  const bridge = chrome.runtime
    .getManifest()
    .content_scripts?.find((script) =>
      script.js?.includes("startup/load-site.js"),
    );
  if (!bridge) return;
  for (const tab of await chrome.tabs.query({ url: bridge.matches })) {
    if (!Number.isInteger(tab.id) || tab.discarded || tab.status === "loading")
      continue;
    try {
      const ok = await chrome.tabs
        .sendMessage(tab.id, { type: "jobs:site-ping" }, { frameId: 0 })
        .catch(() => null);
      if (!ok?.ready)
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          files: bridge.js,
        });
    } catch {
      // A navigation or closed tab needs no refresh. A new document loads the bridge normally.
    }
  }
}

// Reattach existing ATS documents after a connection reset or extension reload.
// The current form is preserved while its normal step/receipt observers resume.
let running;
export async function reconnectPages() {
  if (running) return running;
  running = (async () => {
    const connection =
      /** @type {import('./worker-types.js').PrivateConnectionState} */ (
        (await chrome.storage.local.get("jobsSyncV1")).jobsSyncV1
      );
    if (!connection?.profileToken || connection.disabled) return;
    // Open tab IDs are the index. Read only their tiny routing records, never
    // diagnostic payloads. This also works on our Chrome 120 minimum version.
    const open = await chrome.tabs.query({});
    const keys = open
      .filter((tab) => Number.isInteger(tab.id))
      .map((tab) => "jobsReconnectTab:" + tab.id);
    const saved = await chrome.storage.local.get(keys);
    const scripts = chrome.runtime.getManifest().content_scripts || [];
    for (const script of scripts) {
      if (!script.js?.includes("startup/load-content.js")) continue;
      const tabs = await chrome.tabs.query({ url: script.matches });
      const known = new Set(tabs.map((tab) => tab.id));
      for (const tab of open) {
        if (known.has(tab.id)) continue;
        const key = "jobsReconnectTab:" + tab.id;
        const origin = saved[key];
        try {
          if (origin && new URL(tab.url).origin === origin) {
            tabs.push(tab);
            known.add(tab.id);
          } else if (careerPostingHint(tab.url)) {
            tabs.push(tab);
          }
        } catch {
          await chrome.storage.local.remove(key);
        }
      }
      for (const tab of tabs) {
        if (
          !Number.isInteger(tab.id) ||
          tab.discarded ||
          tab.status === "loading"
        )
          continue;
        try {
          // Check every frame: a healthy parent must not hide a disconnected ATS
          // iframe. These functions execute only in the extension's isolated world.
          const frames = await chrome.scripting.executeScript({
            target: {
              tabId: tab.id,
              allFrames: known.has(tab.id) && script.all_frames === true,
            },
            func: () => {
              if (!globalThis.__jobsReconnectPage) return false;
              // This probe only tests installation. Never queue other tabs
              // behind a form waiting for its connection to come back.
              void Promise.resolve(globalThis.__jobsReconnectPage()).catch(
                () => {},
              );
              return "attached";
            },
          });
          const missing = frames
            .filter((frame) => frame.result === false)
            .map((frame) => frame.frameId);
          if (!missing.length) continue;
          const target = { tabId: tab.id, frameIds: missing };
          await chrome.scripting.executeScript({
            target,
            func: () => {
              globalThis.__jobsRecoveryStart = true;
            },
          });
          await chrome.scripting.executeScript({ target, files: script.js });
        } catch {
          /* A closed or restricted tab is retried at the next wakeup. */
        }
      }
    }
  })().finally(() => {
    running = null;
  });
  return running;
}
chrome.runtime.onInstalled.addListener(() => {
  void reconnectBoards().catch(() => {});
  void reconnectPages();
});
chrome.runtime.onStartup.addListener(() => {
  void reconnectBoards().catch(() => {});
  void reconnectPages();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "jobs-control") void reconnectPages();
});
