import { JobsPlatformConfig } from "./platform-config.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPageSession } from "./control-content.js";
import { initializeReceiptMonitor } from "./receipt-monitor.js";

export {
  JobsAppliedStatus,
  detectAppliedStatus,
  detectSubmittedNotice,
} from "./receipt-monitor.js";

export function initializeAppliedStatus() {
  initializeReceiptMonitor({
    config: JobsPlatformConfig,
    session: JobsPageSession,
    diagnostics: JobsDiagnostics,
  });
}
