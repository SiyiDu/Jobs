import { eightfoldAuthModal, qualcommApplyPage } from "./eightfold-site.js";
import { publicSuccessRoute } from "./receipt-sites.js";
import { statusText } from "./status-catalog.js";
import { savedReceiptJob } from "./receipt-context.js";

export async function readBrowserErrorObservation(tab) {
  if (
    !chrome.webNavigation?.getFrame ||
    tab.status === "loading" ||
    tab.discarded ||
    !/^https?:\/\//.test(tab.url || "")
  )
    return null;
  // Chrome keeps the failed URL in the tab and serves its own error page.
  // Read the current document so an error clears as soon as navigation succeeds.
  const frame = await chrome.webNavigation
    .getFrame({ tabId: tab.id, frameId: 0 })
    .catch(() => null);
  if (!frame?.errorOccurred || frame.url !== tab.url) return null;
  const phase = "site-temporary-unavailable";
  return { phase, text: statusText(phase) };
}

function pageKind(value) {
  if (!URL.canParse(value)) return "";
  const page = new URL(value);
  if (qualcommApplyPage(value)) return "eightfold";
  if (page.origin === "https://careers.twosigma.com") {
    if (/^\/careers\/error\/?$/i.test(page.pathname)) return "ats-error";
    if (/^\/careers\/login\/?$/i.test(page.pathname)) return "ats-login";
    if (/^\/careers\/jobdetail\/.+\/\d+\/?$/i.test(page.pathname))
      return "ats-posting";
  }
  if (page.origin === "https://careers.garmin.com" && page.pathname === "/")
    return "careers-home";
  if (
    page.origin === "https://www.ycombinator.com" &&
    /^\/companies\/[^/]+\/jobs\/[^/]+\/?$/.test(page.pathname)
  )
    return "yc-posting";
  return "";
}

// Chrome serializes this function into the current top frame. Return only a
// fixed status key. These observations never become application receipts.
export function observePanelPage(expectedUrl, kind, authModal) {
  if (location.href !== expectedUrl) return null;
  const visible = (selector, root = document) =>
    [...root.querySelectorAll(selector)].find(
      (node) =>
        node.getClientRects().length &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
        getComputedStyle(node).visibility === "visible",
    );
  const caption = (node) => node?.textContent.replace(/\s+/g, " ").trim();
  if (kind === "eightfold")
    return visible(authModal) ? { phase: "application-sign-in" } : null;
  if (kind === "careers-home")
    return /^temporarily unavailable$/i.test(caption(visible("h1")) || "")
      ? { phase: "site-temporary-unavailable" }
      : null;
  if (kind === "ats-error") {
    if (!visible("main h1,main h2")) return null;
    const text = visible("main")?.innerText;
    return (text || "")
      .split("\n")
      .some((line) => /^page not found[.!]?$/i.test(line.trim()))
      ? { phase: "application-page-missing" }
      : null;
  }
  if (kind === "ats-login")
    return visible('main input[type="password"]')
      ? { phase: "application-sign-in" }
      : null;

  const yc = kind === "yc-posting";
  const posting = visible(
    yc ? '[id^="WaasShowJobPage-react-component-"]' : "main #main-panel",
  );
  if (!posting) return null;
  const apply = visible(
    yc
      ? 'a[href^="https://account.ycombinator.com/authenticate?"]'
      : 'a[href*="/careers/Login?jobId=" i]',
    posting,
  );
  if (apply) {
    const target = new URL(/** @type {HTMLAnchorElement} */ (apply).href);
    const jobId = location.pathname.match(/\/(\d+)\/?$/)?.[1];
    if (
      yc ||
      (target.origin === location.origin &&
        target.searchParams.get("jobId") === jobId)
    )
      return { phase: "application-entry-sign-in", reason: yc ? "yc" : "" };
  }
  return { phase: "application-entry-unrecognized" };
}

export async function readPanelPageObservation(tab) {
  if (tab.status === "loading" || tab.discarded) return null;
  if (publicSuccessRoute(tab.url)) {
    if (!(await savedReceiptJob(tab.id, tab.url).catch(() => null)))
      return null;
    const phase = "previously-confirmed";
    return { phase, text: statusText(phase) };
  }
  const kind = pageKind(tab.url);
  if (!kind) return null;
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: observePanelPage,
      args: [tab.url, kind, eightfoldAuthModal],
    });
    const observation = frame?.result;
    if (!observation || (await chrome.tabs.get(tab.id)).url !== tab.url)
      return null;
    return {
      phase: observation.phase,
      text: statusText(observation.phase, observation.reason),
    };
  } catch {
    return null;
  }
}
