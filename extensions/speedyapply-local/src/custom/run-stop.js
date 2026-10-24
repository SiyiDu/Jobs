import { diagnosticEnums } from "./diagnostic-evidence.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { stoppedMessage } from "./status-catalog.js";

export function canReportProfileFailure(record) {
  const { controller, root, url, owner } = record;
  return (
    controller.signal.aborted &&
    root.isConnected &&
    location.href === url &&
    (!owner || (owner.current() && owner.owns(record)))
  );
}

export function reportRunStop(record, evidence) {
  record.stopReason ||= evidence.reason;
  JobsDiagnostics?.evidence?.(null, evidence);
}
export function retainRunStop(record) {
  const reason = record.controller.signal.reason;
  const cause =
    diagnosticEnums.reason.includes(reason) && reason !== "cancelled"
      ? reason
      : record.stopReason || "cancelled";
  record.phase = "stopped-" + cause;
  JobsDiagnostics?.evidence?.(null, {
    stage: "lifecycle",
    result: "blocked",
    reason: cause,
  });
  return record.phase;
}
export { stoppedMessage };
