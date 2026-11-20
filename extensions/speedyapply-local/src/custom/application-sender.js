// A content script's sender URL can still be blank when its iframe already
// displays the application. Ask that exact document, never the outer page.
/** @param {chrome.runtime.MessageSender} sender */
export async function applicationSender(sender) {
  if (sender?.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id))
    return null;
  if (/^https?:\/\//.test(sender.url || "")) return sender;
  if (
    (sender.url && sender.url !== "about:blank") ||
    !(sender.frameId > 0) ||
    !sender.documentId ||
    !sender.origin?.startsWith("https://") ||
    (sender.documentLifecycle && sender.documentLifecycle !== "active")
  )
    return null;
  try {
    const current = await chrome.tabs.sendMessage(
      sender.tab.id,
      { type: "jobs:document-check" },
      { documentId: sender.documentId },
    );
    const url = new URL(current?.url);
    if (url.protocol === "https:" && url.origin === sender.origin)
      return { ...sender, url: url.href };
  } catch {
    // The document may have been replaced while the message was in flight.
  }
  return null;
}
