// Profiles and questions read their own portal progress. IForms supply their
// binding so this inspector can run in each frame of the sender's tab.
/** @param {{formUrl: string, topUrl: string, jobId: string, tenant: string}} [iform] */
export function inspectIcimsProgress(iform) {
  const { formUrl, topUrl, jobId, tenant } = iform || {};
  const source = location.href === formUrl;
  const top = window === window.top && location.href === topUrl;
  const result = (step = null) => ({ source, top, step });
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
    if (
      frames.length !== 1 ||
      !(frame instanceof HTMLIFrameElement) ||
      frame.src !== formUrl
    )
      return result();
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
    const steps = frames.flatMap((frame) =>
      frame.result?.step ? [frame.result.step] : [],
    );
    return steps.length === 1 ? steps[0] : null;
  } catch {
    // No browser frame evidence: keep filling, but do not press Submit.
    return null;
  }
}
