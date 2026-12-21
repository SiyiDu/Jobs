import { availabilityView } from "./status-catalog.js";

// A restored panel can still hold text sent by an older content script.
export async function withAvailabilityReceipt(tab, status) {
  if (status?.mailStage) return { ...status, phase: status.mailStage };
  if (status?.phase !== "job-unavailable" || status.documentUrl !== tab.url)
    return status;
  const { message, canRestore } = availabilityView(status.availabilityState);
  return { ...status, text: message, canRestore };
}
