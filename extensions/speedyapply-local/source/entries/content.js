import {
  isWorkdayReceipt,
  workdayCompletionPath,
  publicSuccessRoute,
} from "../../src/custom/receipt-sites.js";
import { startReceiptPage } from "../../src/custom/receipt-page.js";
import { detectApplicationReceipt } from "../../src/custom/application-receipts.js";

async function startForms() {
  const { initializePage } = await import("../content/start.js");
  initializePage();
}

async function start() {
  if (/\.myworkday(?:jobs|site)\.com$/.test(location.hostname)) {
    // Helper tabs can redirect to an ordinary page before document_idle.
    if (/\/activate\//i.test(location.pathname)) return;
    const check = () =>
      chrome.runtime.sendMessage({ type: "jobs:gmail-helper" });
    const result = await check().catch(check);
    if (result?.helper) return;
  }
  // A terminal redirect has its own document. Keep it independent of the
  // form module graph, including when an unpacked adapter is being edited.
  if (window === window.top) {
    const receipt = detectApplicationReceipt(document);
    if (
      publicSuccessRoute(location.href) ||
      (isWorkdayReceipt(location.href) &&
        workdayCompletionPath.test(location.pathname)) ||
      (receipt &&
        !("previouslyApplied" in receipt && receipt.previouslyApplied))
    ) {
      startReceiptPage(startForms);
      return;
    }
  }
  await startForms();
}

if (!globalThis.__jobsNativePage) {
  globalThis.__jobsNativePage = true;
  // Chrome caches ESM evaluation. Reinjecting the loader alone will not
  // repeat a failed startup, so give the normal reconnect sweep a retry.
  const pending = start();
  globalThis.__jobsReconnectPage ??= () => pending;
  void pending.catch((error) => {
    globalThis.__jobsReconnectPage = start;
    throw error;
  });
}
