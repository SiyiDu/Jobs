import { continuation } from "./continuation.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsPlatformConfig } from "./platform-config.js";
// Workday can fail while creating the application, before any field exists,
// and crash into a VPS page. One reload re-reads the signed-in draft. A
// document that filled, recovered or continued a step is never reloaded, and a
// second failure in the same tab stays on the page.
let touched = false;
export function touchPage() {
  touched = true;
}
// Registered once per content document: a trusted continuation click means a
// step may hold unsaved work. Opening the application ("Apply") does not.
globalThis.document?.addEventListener(
  "click",
  (event) => {
    const button = continuation(event.composedPath?.()[0] || event.target);
    const label = button?.getAttribute("aria-label") || button?.textContent;
    if (event.isTrusted && button && !/^\s*apply\b/i.test(label || ""))
      touched = true;
  },
  true,
);
export function reloadOnce(failure, stillFailing) {
  if (touched || !JobsPlatformConfig.detect(document).vpsFailure) return;
  const key = "jobs-site-error-reload:" + location.pathname;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, failure.code);
  } catch {
    return;
  }
  JobsDiagnostics?.note("auto_site_error_reload", null, failure.code);
  setTimeout(() => {
    if (!touched && stillFailing()) location.reload();
  }, 1000);
}
