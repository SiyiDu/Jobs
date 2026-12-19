import { diagnosticGuard } from "./diagnostic-evidence.js";
import { controlEvidence } from "./control-observations.js";

// A document may display another job without reloading. A new URL can begin
// a new lifetime, but cannot revive an operation bound to an aborted signal.
let unavailableUrl = "",
  controller,
  disposed = false;
function available() {
  if (!disposed && unavailableUrl && unavailableUrl !== location.href) {
    unavailableUrl = "";
    controller = new AbortController();
  }
  return !controller?.signal.aborted;
}

function stop() {
  if (unavailableUrl === location.href) return false;
  unavailableUrl = location.href;
  controller ??= new AbortController();
  controller.abort(Error("岗位已失效，操作已停止"));
  return true;
}

function guard(check) {
  if (!controller) return check;
  available();
  const signal = controller.signal;
  return diagnosticGuard(
    [
      ["page_left", () => !disposed],
      ["removed", () => unavailableUrl !== location.href],
      ["caller_invalid", () => !signal.aborted && (!check || check())],
    ],
    controlEvidence,
  );
}

// FormPipeline serializes fills. Only its active permission check crosses
// this boundary. Actions never receive a ledger, profile or field writer.
let fillCheck,
  checking = false;
function allowed() {
  if (!available()) return false;
  if (!fillCheck || checking) return true;
  checking = true;
  try {
    return fillCheck() !== false;
  } finally {
    checking = false;
  }
}

export const pageLifetime = Object.freeze({
  available,
  allowed,
  stop,
  guard,
  bindFill(check) {
    fillCheck = check;
    return () => {
      fillCheck = undefined;
    };
  },
  start() {
    controller ??= new AbortController();
  },
  get signal() {
    return controller?.signal;
  },
  get disposed() {
    return disposed;
  },
  dispose() {
    disposed = true;
    controller?.abort();
  },
});
