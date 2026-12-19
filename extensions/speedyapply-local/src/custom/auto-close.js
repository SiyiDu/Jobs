// Only the live top document can request closing its own tab. A newer status
// or navigation invalidates the request while the worker checks the tab.
let initialized = false;
export function initializeAutoClose() {
  if (initialized || window !== window.top) return;
  initialized = true;
  let current,
    hidden = false;
  const refresh = async () => {
    const item = current;
    if (!item || hidden || item.busy || item.url !== location.href) return;
    item.busy = true;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:auto-close",
        url: item.url,
        reason: item.reason,
        sourceDocumentId: item.documentId,
      });
      if (reply?.data?.state === "closed" && current === item) current = null;
    } catch {
      // A later status or focus event can retry after worker interruption.
    } finally {
      item.busy = false;
      if (current === item && item.retry) {
        item.retry = false;
        void refresh();
      }
    }
  };
  const request = () => {
    if (current?.busy) current.retry = true;
    else void refresh();
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || hidden) return;
    if (message?.type === "jobs:page-status" && message.data?.close) {
      const { url, reason, documentId } = message.data.close;
      if (url !== location.href) return;
      if (!reason || !documentId) current = null;
      else {
        if (
          current?.url !== url ||
          current.reason !== reason ||
          current.documentId !== documentId
        )
          current = { url, reason, documentId };
        request();
      }
    } else if (message?.type === "jobs:auto-close-check") {
      reply(
        current?.url === location.href
          ? {
              url: current.url,
              reason: current.reason,
              sourceDocumentId: current.documentId,
            }
          : null,
      );
    }
  });
  const changed = (changes, area) => {
    if (area === "local" && (changes.settings || changes.autofillEnabled))
      request();
  };
  chrome.storage.onChanged.addListener(changed);
  window.addEventListener("focus", request);
  window.addEventListener("jobs:locationchange", () => {
    if (current?.url !== location.href) current = null;
  });
  window.addEventListener("pageshow", () => {
    hidden = false;
  });
  window.addEventListener("pagehide", (event) => {
    hidden = true;
    current = null;
    if (!event.persisted) chrome.storage.onChanged.removeListener(changed);
  });
}
