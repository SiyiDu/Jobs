import { JobsSync } from "./sync.js";
import { availabilityView } from "./status-catalog.js";

export async function withAvailabilityReceipt(tab, status) {
  if (status?.phase !== "job-unavailable" || status.documentUrl !== tab.url)
    return status;

  const receipt = await JobsSync?.availabilityStatus(
    tab.url,
    {
      id: chrome.runtime.id,
      tab,
      frameId: 0,
      documentId: status.documentId,
      url: tab.url,
    },
    status.availabilityPosting,
  ).catch(() => null);
  if (
    !receipt?.state ||
    ["ready", "pending"].includes(receipt.state) ||
    (status.availabilityState === "restoring" && receipt.state === "removed")
  )
    return status;

  const { message, canRestore } = availabilityView(receipt, receipt.quote);
  return { ...status, text: message, canRestore };
}
