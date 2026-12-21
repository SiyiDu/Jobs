import { JobsJobMatch } from "./job-match.js";
import { JobsPlatformConfig } from "./platform-config.js";

// One content script per document. The session owns the adapter and binding;
// only the automatic fill owns the latest attempt. Readers observe live facts
// without importing either controller or copying a previous page's Profile.
export const pageSessionState = {
  adapter: undefined,
  receiptJob: undefined,
  profile: undefined,
  profileId: null,
  refill: undefined,
  prepareFill: undefined,
  phase: "idle",
  busy: false,
  submitted: false,
  pipelineOptions: undefined,
};

export const fillState = { latest: null };

function root() {
  if (typeof document === "undefined") return null;
  const { adapter } = pageSessionState;
  const { latest } = fillState;
  const form =
    adapter && latest?.root.isConnected && latest.url === location.href
      ? latest.root
      : null;
  return JobsPlatformConfig.root(document, adapter?.ats, form);
}

// A site can update history after rendering its receipt. Follow that
// receipt only while the same visible marker and posting survive.
export const currentReceipt = () => {
  const { receiptJob } = pageSessionState;
  if (!receiptJob) return;
  const { marker, jobUrl, url } = receiptJob;
  if (
    marker &&
    JobsPlatformConfig.confirmation(document, pageSessionState.adapter?.ats) !==
      marker
  )
    return;
  if (
    url === location.href ||
    (marker &&
      JobsJobMatch.same(jobUrl, url) &&
      JobsJobMatch.same(jobUrl, location.href))
  )
    return receiptJob;
};
const receiptPhase = () => currentReceipt()?.phase || null;

export const pageFacts = Object.freeze({
  root,
  receiptPhase,
  profile: () => pageSessionState.profile,
  entryToFormMs(started, form) {
    const options = pageSessionState.pipelineOptions;
    if (
      !options?.entryAt ||
      !options.formPage ||
      options.entryUrl !== location.href ||
      !form?.isConnected ||
      !root()?.contains(form)
    )
      return;
    const elapsed = started - options.entryAt;
    delete options.entryAt;
    if (Number.isSafeInteger(elapsed) && elapsed >= 0 && elapsed < 10000)
      return elapsed;
  },
});
