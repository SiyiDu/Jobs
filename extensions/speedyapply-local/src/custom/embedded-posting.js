import { JobsJobMatch } from "./job-match.js";
import { publicJobUrl } from "./public-job-url.js";
import { applicationScope, differentJob } from "./application-scope.js";

function framePosting(value, receipt = false) {
  const key = JobsJobMatch.key(value);
  if (!key) return null;
  const [host, kind, board, id] = JSON.parse(key);
  if (kind === "comeet") return { kind, key, id };
  if (kind !== "greenhouse" || host !== "job-boards.greenhouse.io") return null;
  const frame = new URL(value);
  if (
    frame.protocol !== "https:" ||
    (!/^\/embed\/job_app\/?$/.test(frame.pathname) &&
      !(
        receipt && /^\/embed\/job_app\/confirmation\/?$/.test(frame.pathname)
      )) ||
    !/^[a-z0-9_-]+$/i.test(board) ||
    !/^\d+$/.test(id) ||
    frame.searchParams.getAll("for").length !== 1 ||
    frame.searchParams.getAll("token").length !== 1
  )
    return null;
  return { kind, key, id };
}

function greenhouseWrapper(wrapper, id) {
  const known = wrapper.searchParams.getAll("gh_jid");
  const pathId = wrapper.pathname.match(/\/(?:job|jobs)\/(\d+)\/?$/)?.[1];
  if (!known.length && !pathId) return null;
  return (
    (!pathId || pathId === id) &&
    (!known.length || (known.length === 1 && known[0] === id))
  );
}

// The outer page can move before it replaces the embedded form. An unknown
// wrapper gives no evidence either way. Conflicting identifiers must stop it.
export function conflictingFramePosting(top, url) {
  if (!URL.canParse(top) || top === url) return false;
  const wrapper = new URL(top);
  if (wrapper.origin === new URL(url).origin) {
    const outer = applicationScope(top),
      inner = applicationScope(url);
    return (
      differentJob(outer, inner.job) ||
      !!(outer.sapReq && inner.sapReq && outer.sapReq !== inner.sapReq)
    );
  }
  const posting = framePosting(url);
  if (posting?.kind === "greenhouse")
    return greenhouseWrapper(wrapper, posting.id) === false;
  if (posting?.kind === "comeet") {
    const ids = wrapper.searchParams.getAll("uid");
    return ids.length > 0 && !ids.some((id) => id.toLowerCase() === posting.id);
  }
  return false;
}

// Chrome's current frame tree is the evidence, never a content-message hint.
// Several widgets for one posting (apply/social) are fine; two postings are not.
export async function embeddedPosting(sender, receipt = false) {
  if (!sender.tab?.id || !(sender.frameId > 0) || !sender.documentId)
    return null;
  try {
    const posting = framePosting(sender.url, receipt);
    if (!posting) return null;
    const frames = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, allFrames: true },
      func: () => ({
        url: location.href,
        direct: window.parent === window.top,
      }),
    });
    const current = frames?.find(
      (frame) =>
        frame.frameId === sender.frameId &&
        frame.documentId === sender.documentId &&
        frame.result?.url === sender.url &&
        frame.result?.direct === true,
    );
    const top = frames?.find((frame) => frame.frameId === 0);
    if (!current || !top || top.result?.url !== sender.tab.url) return null;
    const postings = new Set(
      frames
        .map((frame) => framePosting(frame.result?.url, receipt))
        .filter((value) => value?.kind === posting.kind)
        .map((value) => value.key),
    );
    if (postings.size !== 1 || !postings.has(posting.key)) return null;
    if (posting.kind === "greenhouse") {
      const wrapper = new URL(top.result.url);
      if (!greenhouseWrapper(wrapper, posting.id)) return null;
      // The employer may redirect its listed ?gh_jid URL to the same job's
      // numeric path. Reuse the listed identity without sending frame tokens.
      wrapper.searchParams.set("gh_jid", posting.id);
      return { profileUrl: publicJobUrl(wrapper.href) };
    }
    return {
      url: publicJobUrl(sender.url),
      sourceUrl: publicJobUrl(top.result.url),
    };
  } catch {
    return null;
  }
}
