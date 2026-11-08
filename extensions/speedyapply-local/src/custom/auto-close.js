import { createAutoCloseView } from "./auto-close-view.js";

export var JobsAutoClose;
export function initializeAutoClose() {
  if (JobsAutoClose || window !== window.top) return;
  let current,
    timer,
    disposed = false;
  const valid = (item) =>
    !disposed && current === item && item.url === location.href && item.valid();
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
      jobUrl: item.jobUrl,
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
  JobsAutoClose = {
    offer(reason, check, jobUrl) {
      if (disposed) return;
      if (current?.url === location.href && current.reason === reason) {
        current.valid = check;
        current.jobUrl = jobUrl || current.jobUrl;
        return;
      }
      clear();
      current = { url: location.href, reason, valid: check, jobUrl };
      void prepare(current);
    },
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.type !== "jobs:auto-close-check" ||
      sender.id !== chrome.runtime.id ||
      sender.tab
    )
      return;
    const item = current;
    reply(
      item &&
        valid(item) &&
        !item.kept &&
        (!message.token ||
          (message.token === item.token && item.view?.connected()))
        ? { url: item.url, reason: item.reason, jobUrl: item.jobUrl }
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
      const { reason, valid: check, jobUrl } = current;
      clear();
      JobsAutoClose.offer(reason, check, jobUrl);
    } else if (changes.jobsSyncV1) refresh();
  };
  chrome.storage.onChanged.addListener(changed);
  for (const event of ["focus", "online", "pageshow", "jobs:locationchange"])
    window.addEventListener(event, refresh);
  window.addEventListener("pagehide", () => clear());
  window.addEventListener("unload", () => {
    disposed = true;
    clear();
    chrome.storage.onChanged.removeListener(changed);
  });
}
