import { receiptSite, receiptPosting, receiptScope } from "./receipt-sites.js";
import { receiptVisible } from "./receipt-evidence.js";
import { oracleJobRoute } from "./oracle-site.js";

// Observe the person's submit gesture. This never clicks, fills, blocks the
// form, or emits an applied event; only a later receipt can do that.
export function observeReceiptAttempts(doc = document) {
  const win = doc.defaultView;
  let previous = "",
    stopped = false;
  const send = (type, extra = {}) => {
    if (!receiptSite(doc.location.href) || stopped) return;
    void chrome.runtime
      .sendMessage({ type, url: doc.location.href, ...extra })
      .catch(() => {});
  };
  const context = () => {
    const url = doc.location.href;
    if (url === previous) return;
    previous = url;
    send("jobs:receipt-context-observed");
  };
  const submit = (event) => {
    if (
      !event.isTrusted ||
      !receiptSite(doc.location.href) ||
      oracleJobRoute(doc.location.href)?.applying === false
    )
      return;
    const link = event.type === "click" && event.target?.closest?.("a[href]");
    if (
      link &&
      receiptVisible(link) &&
      receiptPosting(link.href) &&
      new URL(link.href).origin !== doc.location.origin &&
      /^(?:apply|apply now|apply for (?:this )?(?:job|position))$/i.test(
        link.textContent.trim(),
      ) &&
      receiptScope(link.href) === receiptScope(doc.location.href)
    ) {
      context();
      send("jobs:receipt-link-observed", { targetUrl: link.href });
      return;
    }
    const control =
      event.type === "submit"
        ? event.submitter
        : event.target?.closest?.(
            "button,input[type='submit'],input[type='button'],[role='button']",
          );
    if (
      !control ||
      !receiptVisible(control) ||
      control.disabled ||
      control.getAttribute("aria-disabled") === "true"
    )
      return;
    const label = (
      control.value ||
      control.textContent ||
      control.getAttribute("aria-label") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    if (
      !/^(?:submit(?: (?:my |your )?(?:job )?application)?|send application|apply|apply now|finish(?: application)?|提交(?:申请)?|确认提交)$/i.test(
        label,
      )
    )
      return;
    context();
    send("jobs:receipt-submit-observed");
  };
  const observer = new MutationObserver(context);
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  doc.addEventListener("click", submit, true);
  doc.addEventListener("submit", submit, true);
  win.addEventListener("jobs:locationchange", context);
  win.addEventListener("pageshow", context);
  const stop = (event) => {
    if (event.persisted) return;
    stopped = true;
    observer.disconnect();
    doc.removeEventListener("click", submit, true);
    doc.removeEventListener("submit", submit, true);
    win.removeEventListener("jobs:locationchange", context);
    win.removeEventListener("pageshow", context);
  };
  win.addEventListener("pagehide", stop, { once: true });
  context();
}
