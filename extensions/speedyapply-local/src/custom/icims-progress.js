// Profiles and questions read their own portal progress. IForms supply their
// binding so this inspector can run in each frame of the sender's tab.
/** @param {{formUrl: string, topUrl: string, jobId: string, tenant: string}} [iform] */
export function inspectIcimsProgress(iform) {
  const { formUrl, topUrl, jobId, tenant } = iform || {};
  const source = location.href === formUrl;
  const top = window === window.top && location.href === topUrl;
  // A cross-origin parent and child can both identify the same window by
  // its indices in the frame tree, without reading each other's documents.
  const framePath = (child) => {
    const path = [];
    while (child && child !== window.top) {
      const parent = child.parent;
      let index = 0;
      while (index < parent.length && parent[index] !== child) index++;
      if (index === parent.length || parent === child) return null;
      path.unshift(index);
      child = parent;
    }
    return child && path.length ? path.join("/") : null;
  };
  let path = source ? framePath(window) : null;
  const result = (step = null) => ({ source, top, step, path });
  if (location.protocol !== "https:") return result();
  const candidate = /^\/jobs\/\d+\/(?:[^/]+\/)?candidate\/?$/.test(
    location.pathname,
  );
  if (iform) {
    const portal = location.pathname.match(
      /^\/jobs\/(\d+)\/(?:[^/]+\/)?form\/?$/,
    );
    if (
      portal?.[1] !== jobId ||
      location.hostname.replace(/^careers-/, "") !== tenant
    )
      return result();
    const frames = document.querySelectorAll("iframe#icims_formFrame");
    const frame = frames[0];
    if (frames.length !== 1 || !(frame instanceof HTMLIFrameElement))
      return result();
    if (frame.src !== formUrl) {
      // Packet navigation replaces the form selector and temporary parameters
      // but leaves the iframe's src pointing at the initial request.
      if (!URL.canParse(frame.src)) return result();
      const initial = new URL(frame.src);
      const live = new URL(formUrl);
      if (
        initial.origin !== live.origin ||
        initial.pathname !== live.pathname ||
        initial.searchParams.get("isPacket") !== "1"
      )
        return result();
      for (const key of ["isPacket", "portalid", "step"]) {
        const a = initial.searchParams.getAll(key);
        const b = live.searchParams.getAll(key);
        if (a.length !== 1 || b.length !== 1 || !a[0] || a[0] !== b[0])
          return result();
      }
      path = framePath(frame.contentWindow);
      if (!path) return result();
    }
  } else if (
    !candidate &&
    !/^\/jobs\/\d+\/(?:[^/]+\/)?questions\/?$/.test(location.pathname)
  ) {
    return result();
  }

  const progress = (selector, pattern) => {
    const entries = new Map();
    for (const node of document.querySelectorAll(selector)) {
      const match = node.textContent.replace(/\s+/g, " ").trim().match(pattern);
      if (!match) continue;
      const current = Number(match[1]);
      const total = Number(match[2]);
      const name = match[3]?.toLowerCase();
      if (current < 1 || current > total || !Number.isSafeInteger(total))
        return null;
      entries.set(`${current}/${total}:${name || ""}`, {
        current,
        total,
        name,
      });
    }
    if (entries.size > 1) return null;
    return entries.values().next().value;
  };
  const portalStep = progress(
    "li,[role=listitem]",
    /\bStep\s+(\d+)\s+of\s+(\d+)\s*\.?\s*(.*?)\s*\(Current Step\)$/i,
  );
  if (portalStep === null) return result();
  if (candidate) {
    // A named profile save can continue even on portals without a tracker.
    // Never treat an explicitly final step as an intermediate save.
    return result(
      !portalStep || portalStep.current < portalStep.total ? "next" : null,
    );
  }
  if (!iform) {
    if (!/^(?:job specific|candidate) questions$/.test(portalStep?.name || ""))
      return result();
    return result(portalStep.current < portalStep.total ? "next" : "submit");
  }
  if (portalStep && !/^(?:job|portal) specific forms$/.test(portalStep.name))
    return result();
  const forms = progress(
    "h1,h2,h3,h4,[role=heading],div,span,p",
    /^(?:Job|Portal) Specific Forms\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)$/i,
  );
  if (forms === null) return result();
  const hasNext = [forms, portalStep].some(
    (counter) => counter && counter.current < counter.total,
  );
  return result(hasNext ? "next" : forms && portalStep ? "submit" : null);
}

/** @param {chrome.runtime.MessageSender} sender */
export async function icimsIformStep(sender, scripting = chrome.scripting) {
  if (!(sender.frameId > 0) || !sender.documentId || !sender.tab?.id)
    return null;
  try {
    const source = new URL(sender.url);
    const top = new URL(sender.tab.url);
    const jobId = top.pathname.match(/^\/jobs\/(\d+)(?:\/|$)/)?.[1];
    const tenant = source.hostname.replace(/^careers-/, "");
    if (
      source.protocol !== "https:" ||
      top.protocol !== "https:" ||
      !/^[^.]+\.icims\.(com|eu)$/.test(tenant) ||
      !/^\/forms\/?$/.test(source.pathname) ||
      !jobId ||
      top.hostname.replace(/^careers-/, "") !== tenant
    )
      return null;

    const frames = await scripting.executeScript({
      target: { tabId: sender.tab.id, allFrames: true },
      func: inspectIcimsProgress,
      args: [{ formUrl: source.href, topUrl: top.href, jobId, tenant }],
    });
    const formFrames = frames.filter((frame) => frame.result?.source);
    if (
      formFrames.length !== 1 ||
      formFrames[0].documentId !== sender.documentId ||
      formFrames[0].frameId !== sender.frameId ||
      !frames.some((frame) => frame.frameId === 0 && frame.result?.top)
    )
      return null;
    const portals = frames.filter((frame) => frame.result?.step);
    if (portals.length !== 1) return null;
    const { step, path } = portals[0].result;
    return path && path !== formFrames[0].result.path ? null : step;
  } catch {
    // No browser frame evidence: keep filling, but do not press Submit.
    return null;
  }
}

// Only the enclosing portal knows whether an embedded form is the final step.
export async function readIformStep() {
  const result = await chrome.runtime
    .sendMessage({ type: "jobs:icims-iform-step" })
    .catch(() => null);
  if (result?.data === "next" || result?.data === "submit") return result.data;
}
