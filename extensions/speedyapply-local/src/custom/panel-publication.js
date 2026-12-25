// Re-deliver a terminal status after a worker interruption. Neither the
// site's submission nor the receipt write is repeated by this transport.
export async function sendPageStatus(message, current) {
  const reply = await chrome.runtime.sendMessage(message).catch(() => null);
  if (
    (!reply || reply.error) &&
    (message.receiptSaved === true || message.receiptSettled === true) &&
    location.href === message.documentUrl &&
    current()
  )
    await chrome.runtime.sendMessage(message).catch(() => {});
}
