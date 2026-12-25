import { nextQuickPage } from "./console-model.js";

// One gesture, one destination. Neither a later queue refresh nor the other
// open review surface can take focus on behalf of this gesture.
export function createQuickSwitch(api, open) {
  let pending,
    enabled = false;
  const cancel = () => {
    pending = null;
  };
  function setPreference(settings) {
    enabled = settings?.autofillSettings?.autoSwitchQuickPage === true;
    if (!enabled) cancel();
  }
  function changed(changes, area) {
    if (area === "local" && changes.settings)
      setPreference(changes.settings.newValue);
  }
  const events = ["pointerdown", "keydown", "input", "visibilitychange"];
  function track(tabId, review, action, payload) {
    cancel();
    if (
      !enabled ||
      !(
        action === "confirm" ||
        (action === "answer" && payload?.continueAction)
      )
    )
      return payload;
    const switchId = crypto.randomUUID();
    pending = { switchId, tabId, id: review.id, documentId: review.documentId };
    return { ...payload, switchId };
  }
  async function advance(request) {
    const result = await api.runtime.sendMessage({
      type: "jobs:console-read",
      summaryOnly: true,
    });
    if (pending !== request || result?.error || globalThis.document?.hidden)
      return;
    const next = nextQuickPage(result?.data?.tabs || [], request.tabId);
    cancel();
    if (next) await open(next);
  }
  function receive(message, sender) {
    if (
      !pending ||
      pending.received ||
      message?.type !== "jobs:review-advanced" ||
      sender.id !== api.runtime.id ||
      sender.tab?.id !== pending.tabId ||
      sender.documentId !== pending.documentId ||
      message.id !== pending.id ||
      message.switchId !== pending.switchId
    )
      return;
    pending.received = true;
    void advance(pending).catch(() => {});
  }
  return {
    track,
    cancel,
    removed(tabId) {
      if (pending?.tabId === tabId) cancel();
    },
    start() {
      if (!open || !api.storage?.local?.get) return;
      api.storage.onChanged.addListener(changed);
      api.runtime.onMessage.addListener(receive);
      api.windows?.onFocusChanged?.addListener(cancel);
      for (const event of events)
        globalThis.document?.addEventListener(event, cancel, true);
      return api.storage.local
        .get("settings")
        .then(({ settings }) => setPreference(settings))
        .catch(() => {});
    },
    dispose() {
      cancel();
      if (!open || !api.storage?.local?.get) return;
      api.storage.onChanged.removeListener(changed);
      api.runtime.onMessage.removeListener(receive);
      api.windows?.onFocusChanged?.removeListener(cancel);
      for (const event of events)
        globalThis.document?.removeEventListener(event, cancel, true);
    },
  };
}
