// Serialized into MAIN. Only the isolated script knows the one-shot event
// name. No page-provided URL is ever passed to a privileged extension API.
function prepareEntryPopup(eventName) {
  const cancel = new AbortController();
  const timer = setTimeout(() => cancel.abort(), 5000);
  function begin() {
    clearTimeout(timer);
    const original = window.open;
    function restore() {
      cancel.abort();
      if (window.open === redirect) window.open = original;
    }
    function redirect(url = "", target = "", features = "") {
      // Preserve named windows, blank handles and sized popup dialogs.
      if (
        window.open === redirect &&
        url &&
        /^(?:_blank)?$/i.test(target) &&
        /^(?:(?:noopener|noreferrer)\b|[,\s])*$/i.test(features) &&
        URL.canParse(url, document.baseURI)
      ) {
        const next = new URL(url, document.baseURI);
        if (
          /^https?:$/.test(next.protocol) &&
          !next.username &&
          !next.password
        ) {
          restore();
          return original.call(window, next.href, "_self", features);
        }
      }
      return original.apply(window, arguments);
    }
    window.addEventListener(eventName + "-end", restore, {
      once: true,
      signal: cancel.signal,
    });
    setTimeout(restore, 0);
    window.open = redirect;
  }
  window.addEventListener(eventName, begin, {
    once: true,
    signal: cancel.signal,
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "jobs:prepare-entry-popup") return;
  if (
    sender.id !== chrome.runtime.id ||
    !sender.tab?.id ||
    sender.frameId !== 0 ||
    !sender.documentId ||
    !sender.url?.startsWith("https://")
  )
    return;
  const eventName = "jobs-entry-" + crypto.randomUUID();
  chrome.scripting
    .executeScript({
      target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
      world: "MAIN",
      func: prepareEntryPopup,
      args: [eventName],
    })
    .then(
      () => reply({ eventName }),
      () => reply({}),
    );
  return true;
});
