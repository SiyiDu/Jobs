import {
  bamboohrRedirectPosting,
  launchPosting,
} from "./availability-context.js";
import { publicJobUrl } from "./public-job-url.js";
import { receiptJobUrl } from "./receipt-sites.js";

const requests = /** @type {chrome.webRequest.RequestFilter} */ ({
  urls: ["https://*/*"],
  types: ["main_frame"],
});
const redirected = new Map();

function postingAt(url) {
  if (!receiptJobUrl(url) && !launchPosting(url)) return "";
  try {
    return publicJobUrl(url);
  } catch {
    return "";
  }
}

export function observedAvailabilityRedirect(sender) {
  const observed = redirected.get(sender.tab?.id);
  if (
    !observed ||
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !sender.documentId ||
    !sender.url ||
    sender.url !== sender.tab?.url ||
    observed.url !== sender.url.split("#", 1)[0] ||
    (observed.documentId && observed.documentId !== sender.documentId)
  )
    return null;
  observed.documentId = sender.documentId;
  return observed;
}

export function initializeAvailabilityRedirects() {
  chrome.webRequest.onBeforeRequest.addListener(({ tabId, requestId }) => {
    // Chrome reuses the request ID across redirects within one navigation.
    if (redirected.get(tabId)?.requestId !== requestId) redirected.delete(tabId);
    return undefined;
  }, requests);

  chrome.webRequest.onBeforeRedirect.addListener((details) => {
    const { tabId, requestId, url, redirectUrl, method, statusCode } = details;
    const previous = redirected.get(tabId);
    redirected.delete(tabId);
    if (
      tabId < 0 ||
      method !== "GET" ||
      ![301, 302, 303, 307, 308].includes(statusCode)
    )
      return;
    const source = new URL(url);
    const target = new URL(redirectUrl);
    if (source.origin !== target.origin) return;
    const continued =
      previous?.requestId === requestId &&
      previous.url === source.href.split("#", 1)[0]
        ? previous
        : null;
    // Only provider rules can establish closure from the redirect itself.
    // Other redirects supply identity to a separately detected terminal notice.
    const confirmed =
      bamboohrRedirectPosting(source, target) ||
      (continued?.confirmed &&
        bamboohrRedirectPosting(new URL(continued.postingUrl), target));
    const postingUrl =
      confirmed ||
      (!postingAt(redirectUrl) && (postingAt(url) || continued?.postingUrl));
    if (postingUrl)
      redirected.set(tabId, {
        requestId,
        url: target.href.split("#", 1)[0],
        postingUrl,
        confirmed: !!confirmed,
      });
  }, requests);

  chrome.tabs.onRemoved.addListener((tabId) => redirected.delete(tabId));

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== "jobs:bamboohr-list-redirect") return;
    const observation = observedAvailabilityRedirect(sender);
    reply({ postingUrl: observation?.confirmed ? observation.postingUrl : "" });
  });
}
