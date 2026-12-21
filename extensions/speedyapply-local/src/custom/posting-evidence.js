import {
  careerPuckPosting,
  greenhouseMissingQuote,
  icimsMissingFramePosting,
} from "./availability-context.js";

// Detectors supply evidence to the shared availability transaction. A listing
// never supplies the requested posting's identity from another search result.
export function visiblePostingNode(node, coveredRegion = null) {
  if (!node?.getClientRects().length) return false;
  for (let current = node; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView.getComputedStyle(current);
    if (
      current.hasAttribute("hidden") ||
      (current !== coveredRegion &&
        current.getAttribute("aria-hidden") === "true") ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0"
    )
      return false;
  }
  return true;
}

export function greenhousePostingProbe(url, frames) {
  try {
    const page = new URL(url);
    const id = page.searchParams.get("gh_jid");
    if (page.protocol !== "https:" || !/^\d+$/.test(id || "")) return null;
    const boards = new Set();
    for (const src of frames) {
      const frame = new URL(src, url);
      if (
        frame.protocol !== "https:" ||
        !/^(?:boards|job-boards)\.greenhouse\.io$/.test(frame.hostname)
      )
        continue;
      const parts = frame.pathname.split("/").filter(Boolean);
      const board =
        parts[0] === "embed" ? frame.searchParams.get("for") : parts[0];
      if (/^[a-zA-Z0-9_-]+$/.test(board || "")) boards.add(board);
    }
    if (boards.size !== 1) return null;
    return { board: [...boards][0], id };
  } catch {
    return null;
  }
}

export function puckNavigation(doc) {
  const view = doc.defaultView;
  return view?.location.hostname === "app.careerpuck.com"
    ? new URL(
        view.performance.getEntriesByType?.("navigation")[0]?.name || doc.URL,
      )
    : null;
}

export function createPostingEvidence(doc, changed) {
  const view = doc.defaultView;
  const navigation = puckNavigation(doc);
  let evidence,
    attempted = "";
  const watched = new WeakSet();
  const frameSources = new WeakMap();
  const notify = () => {
    if (doc.defaultView?.document) changed();
  };
  // Puck inserts an invisible toast. CSS can finish fading it in without
  // any DOM mutation. Recheck the live text and visibility at that point.
  if (navigation && careerPuckPosting(new URL(doc.URL), navigation)) {
    const onFade = () => {
      if (!evidence && view.performance.now() <= 30000) notify();
    };
    doc.addEventListener("animationend", onFade, true);
    doc.addEventListener("transitionend", onFade, true);
  }
  const terminal = (url, quote) => ({
    url,
    quote,
    code: "job_missing",
  });
  const observeFrame = (frame) => {
    if (watched.has(frame)) return;
    watched.add(frame);
    frame.addEventListener("load", notify);
  };
  return (url) => {
    const page = new URL(url);
    if (evidence?.url === url) return evidence;
    if (navigation) {
      const postingUrl = careerPuckPosting(page, navigation);
      if (!postingUrl || view.performance.now() > 30000) return null;
      const quote = "This job is no longer available";
      for (const node of doc.querySelectorAll(
        "div,span,p,[role=alert],[role=status]",
      )) {
        if (
          node.textContent.trim() === quote &&
          !node.closest("[data-jobs-owner]") &&
          visiblePostingNode(node) &&
          (node.innerText ?? node.textContent).trim() === quote
        ) {
          // Keep the posting identity when the transient notice disappears.
          evidence = { ...terminal(url, quote), postingUrl };
          return evidence;
        }
      }
      return null;
    }
    if (/(^|\.)icims\.com$/.test(page.hostname)) {
      const documents = [{ root: doc, postingUrl: "" }];
      for (const frame of doc.querySelectorAll("iframe#icims_content_iframe")) {
        observeFrame(frame);
        if (!visiblePostingNode(frame)) continue;
        try {
          const child = frame.contentDocument;
          if (!child) continue;
          const childUrl = new URL(child.URL);
          if (childUrl.origin !== page.origin) continue;
          // The original src can still name the posting after the child redirects.
          // A changed src must not reuse an error from the old document.
          if (!frameSources.has(child)) frameSources.set(child, frame.src);
          const postingUrl = icimsMissingFramePosting(
            page,
            childUrl,
            frameSources.get(child),
          );
          documents.push({ root: child, postingUrl });
          if (!watched.has(child)) {
            watched.add(child);
            new doc.defaultView.MutationObserver(notify).observe(child, {
              childList: true,
              subtree: true,
              characterData: true,
              attributes: true,
              attributeFilter: ["hidden", "style", "class", "aria-hidden"],
            });
          }
        } catch {}
      }
      let missing;
      for (const { root, postingUrl } of documents) {
        for (const node of root.querySelectorAll(
          ".iCIMS_Header,.iCIMS_ErrorMessage",
        )) {
          const quote = node.textContent.replace(/\s+/g, " ").trim();
          if (
            /^Error: The (?:requested job could not be found|job that you were looking for either does not exist or is no longer open)\.$/i.test(
              quote,
            ) &&
            visiblePostingNode(node)
          ) {
            const notice = terminal(url, quote);
            if (postingUrl) return { ...notice, postingUrl };
            missing ??= notice;
            break;
          }
        }
      }
      if (missing) return missing;
    }
    const frames = [...doc.querySelectorAll("iframe[src]")]
      .filter(visiblePostingNode)
      .map((frame) => frame.getAttribute("src"));
    const probe = greenhousePostingProbe(url, frames);
    const key = probe && JSON.stringify([url, probe]);
    if (key && key !== attempted) {
      attempted = key;
      void (async () => {
        try {
          const result = await chrome.runtime.sendMessage({
            type: "jobs:posting-availability-probe",
            url,
            frames,
          });
          const current = [...doc.querySelectorAll("iframe[src]")]
            .filter(visiblePostingNode)
            .map((frame) => frame.getAttribute("src"));
          if (
            result?.missing === true &&
            attempted === key &&
            doc.location.href === url &&
            JSON.stringify([url, greenhousePostingProbe(url, current)]) === key
          ) {
            evidence = {
              ...terminal(url, greenhouseMissingQuote),
              code: "greenhouse_job_missing",
              postingUrl:
                "https://job-boards.greenhouse.io/" +
                probe.board +
                "/jobs/" +
                probe.id,
            };
            notify();
          }
        } catch {}
      })();
    }
    return null;
  };
}
