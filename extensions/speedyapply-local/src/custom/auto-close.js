import { createAutoCloseView } from "./auto-close-view.js";

let initialized = false;
export function initializeAutoClose() {
  if (initialized || window !== window.top) return;
  initialized = true;
  let current,
    timer,
    disposed = false;
  const valid = (item) =>
    !disposed && current === item && item.url === location.href;
  function clear() {
    clearTimeout(timer);
    current?.view?.remove();
    current = null;
  }
  const send = async (item, type) => {
    const result = await chrome.runtime.sendMessage({
      type,
      url: item.url,
      reason: item.reason,
      sourceDocumentId: item.sourceDocumentId,
      token: item.token,
    });
    if (result?.error) throw Error(result.error);
    return result?.data;
  };
  async function keep(item) {
    // Local cancellation also invalidates the worker's last document check.
    item.kept = true;
    clearTimeout(timer);
    item.view?.remove();
    await send(item, "jobs:auto-close-keep").catch(() => {});
  }
  async function tick(item) {
    if (!valid(item) || item.kept || !item.view?.connected())
      return current === item ? clear() : undefined;
    const seconds = Math.max(0, Math.ceil((item.deadline - Date.now()) / 1000));
    item.view.update(seconds);
    if (seconds) {
      timer = setTimeout(
        () => void tick(item),
        Math.min(250, item.deadline - Date.now()),
      );
      return;
    }
    try {
      await send(item, "jobs:auto-close-finish");
    } catch {
      // The worker could not confirm that this is still the finished page.
    } finally {
      if (current === item) await keep(item);
    }
  }
  async function prepare(item) {
    if (!valid(item) || item.busy || item.kept || item.token) return;
    item.busy = true;
    let retry = false;
    try {
      const reply = await send(item, "jobs:auto-close-prepare");
      if (!valid(item)) return;
      retry = reply?.state === "pending";
      if (reply?.state === "kept") {
        item.kept = true;
        return;
      }
      if (reply?.state !== "ready") return;
      item.token = reply.token;
      item.view = createAutoCloseView(item.reason, () => void keep(item));
      item.deadline = Date.now() + 5000;
      void tick(item).catch(() => {});
    } catch {
      /* Keep the page; a later sync/focus event can try again. */
      retry = true;
    } finally {
      item.busy = false;
      if (retry && valid(item) && !item.kept && !item.token)
        timer = setTimeout(() => void prepare(item), 5000);
    }
  }
  function report({ url, reason, documentId: sourceDocumentId }) {
    if (disposed || url !== location.href) return;
    if (
      current?.url === url &&
      current.reason === reason &&
      current.sourceDocumentId === sourceDocumentId
    )
      return;
    clear();
    if (!reason || !sourceDocumentId) return;
    current = { url, reason, sourceDocumentId };
    void prepare(current);
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message?.type === "jobs:page-status" && message.data?.close)
      return report(message.data.close);
    if (message?.type !== "jobs:auto-close-check") return;
    const item = current;
    reply(
      item &&
        valid(item) &&
        !item.kept &&
        (!message.token ||
          (message.token === item.token && item.view?.connected()))
        ? {
            url: item.url,
            reason: item.reason,
            sourceDocumentId: item.sourceDocumentId,
          }
        : null,
    );
  });
  const refresh = () => {
    if (!current) return;
    if (!valid(current)) return clear();
    if (!current.token) {
      clearTimeout(timer);
      void prepare(current);
    }
  };
  const changed = (changes, area) => {
    if (area !== "local") return;
    if (changes.settings || changes.autofillEnabled) {
      if (!current || current.kept) return;
      const { url, reason, sourceDocumentId } = current;
      clear();
      report({ url, reason, documentId: sourceDocumentId });
    } else if (changes.jobsSyncV1) refresh();
  };
  chrome.storage.onChanged.addListener(changed);
  for (const event of ["focus", "online", "pageshow", "jobs:locationchange"])
    window.addEventListener(event, refresh);
  window.addEventListener("pagehide", (event) => {
    clear();
    // Cached documents can return via pageshow; only final exits dispose them.
    if (event.persisted) return;
    disposed = true;
    chrome.storage.onChanged.removeListener(changed);
  });
}
