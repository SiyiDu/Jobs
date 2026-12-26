import { JobsProfileContract } from "../../../src/custom/profile-contract.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { failureCause } from "../../../src/custom/automatic-field-policy.js";
import { pageFacts } from "../../../src/custom/page-state.js";

// Wake just the pending read. Restarting an adapter here could repeat an
// earlier login, upload or click. Selection and version errors stay terminal.
export function pageProfileReader(context, report) {
  const pending = new Set();
  context.retryProfile = () => {
    for (const wake of pending) wake();
    pending.clear();
  };
  context.onInvalidated(context.retryProfile);
  return async () => {
    const url = location.href;
    while (!context.isInvalid && url === location.href) {
      try {
        return await jobsGetProfile();
      } catch (error) {
        const reason = failureCause("profile-unavailable", error)?.reason;
        if (
          context.isInvalid ||
          url !== location.href ||
          !["unreachable", "lookup"].includes(reason)
        )
          throw error;
        const root = pageFacts.root();
        void report("profile-unavailable", { reason: "reconnecting" });
        await new Promise((wake) => pending.add(wake));
        if (root && (!root.isConnected || root !== pageFacts.root())) break;
      }
    }
    throw Error("页面已改变，已停止读取 Profile");
  };
}

// Adapters request one current server snapshot for a filling run. Validate at
// the boundary so a malformed response cannot become an application's facts.
async function jobsGetProfile() {
  const result = await chrome.runtime.sendMessage({
    type: "jobs:tab-profile",
    refresh: true,
  });
  if (result?.error) throw Error(result.error);
  const value = result?.data;
  if (!value?.profile) throw Error("请选择本页 Profile");
  const profile = JobsProfileContract.assertProfile(value.profile);
  JobsDiagnostics?.profile?.({ ...value, profileName: profile.profileName });
  return profile;
}
