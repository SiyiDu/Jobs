import { JobsDOMWait } from "./dom-wait.js";

// A press the plugin made is answered by the page: the form leaves, an error
// or a verification appears, another document starts loading. Until one of
// those is read the plugin is still working; only a page that shows nothing
// for the whole wait is reported as unanswered.
//
// A click that replaces the document announces itself on the old document
// before it is replaced (the Navigation API's navigate event, observed in a
// content script on a real Apply link about a millisecond after the click).
// A page on its way out has answered, however long the next one takes to load.
let leavingAt = 0;
let watched = null;
// A click can also answer in another tab: the worker tells the opener when a
// tab it opened joined its application.
let tabOpenedAt = 0;
let listening = false;
export function watchPageLeaving(view = globalThis) {
  if (!listening && view.chrome?.runtime?.onMessage?.addListener) {
    listening = true;
    view.chrome.runtime.onMessage.addListener((message, sender) => {
      if (
        sender?.id === view.chrome.runtime.id &&
        message?.type === "jobs:application-tab-opened"
      )
        tabOpenedAt = Date.now();
    });
  }
  const navigation = view.navigation;
  if (!navigation?.addEventListener || watched === navigation) return;
  watched = navigation;
  navigation.addEventListener("navigate", (event) => {
    if (event.destination?.sameDocument === false && !event.downloadRequest)
      leavingAt = Date.now();
  });
}
export const openedTabSince = (since) => tabOpenedAt >= since && since > 0;

/**
 * @param {() => unknown} answered what the page shows once it has answered
 * @param {{since:number, wait:number, signal?:AbortSignal}} options
 * @returns {Promise<boolean>} false when the whole wait passed unanswered
 */
export async function untilAnswered(answered, { since, wait, signal }) {
  watchPageLeaving();
  // The deadline is read again after each wait: it moves when the page
  // starts leaving, and a throttled timer may return before or after it.
  for (;;) {
    if (answered()) return true;
    const remaining = Math.max(since, leavingAt) + wait - Date.now();
    if (remaining <= 0 || signal?.aborted) return false;
    await JobsDOMWait.until(answered, { signal, timeout: remaining });
  }
}
