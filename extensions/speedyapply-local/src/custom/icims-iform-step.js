// Runs in each frame of the sender's tab. The portal owns both progress
// counters, while its cross-origin IForm only displays a generic Submit.
export function inspectIcimsIform(formUrl, topUrl, jobId, tenant) {
  const source = location.href === formUrl;
  const top = window === window.top && location.href === topUrl;
  const portal = location.pathname.match(
    /^\/jobs\/(\d+)\/(?:[^/]+\/)?form\/?$/,
  );
  if (
    location.protocol !== "https:" ||
    portal?.[1] !== jobId ||
    location.hostname.replace(/^careers-/, "") !== tenant
  )
    return { source, top, step: null };

  const frames = document.querySelectorAll("iframe#icims_formFrame");
  const frame = frames[0];
  if (
    frames.length !== 1 ||
    !(frame instanceof HTMLIFrameElement) ||
    frame.src !== formUrl
  )
    return { source, top, step: null };

  const progress = (selector, pattern) => {
    const entries = new Map();
    for (const node of document.querySelectorAll(selector)) {
      const match = node.textContent.replace(/\s+/g, " ").trim().match(pattern);
      if (!match) continue;
      const current = Number(match[1]);
      const total = Number(match[2]);
      if (current < 1 || current > total || !Number.isSafeInteger(total))
        return null;
      entries.set(`${current}/${total}`, { current, total });
    }
    if (entries.size > 1) return null;
    return entries.values().next().value;
  };
  const forms = progress(
    "h1,h2,h3,h4,[role=heading],div,span,p",
    /^(?:Job|Portal) Specific Forms\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)$/i,
  );
  const portalStep = progress(
    "li,[role=listitem]",
    /\bStep\s+(\d+)\s+of\s+(\d+)\s*\.?\s*(?:Job|Portal) Specific Forms\s*\(Current Step\)$/i,
  );
  if (forms === null || portalStep === null) return { source, top, step: null };
  const hasNext = [forms, portalStep].some(
    (counter) => counter && counter.current < counter.total,
  );
  const step = hasNext ? "next" : forms && portalStep ? "submit" : null;
  return { source, top, step };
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
      func: inspectIcimsIform,
      args: [source.href, top.href, jobId, tenant],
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
