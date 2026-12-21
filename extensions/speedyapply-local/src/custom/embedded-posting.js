import { JobsJobMatch } from "./job-match.js";
import { publicJobUrl } from "./public-job-url.js";

function framePosting(value, receipt = false) {
  const key = JobsJobMatch.key(value);
  if (!key) return null;
  const [host, kind, board, id] = JSON.parse(key);
  if (kind === "comeet") return { kind, key };
  if (kind !== "greenhouse" || host !== "job-boards.greenhouse.io") return null;
  const frame = new URL(value);
  if (
    frame.protocol !== "https:" ||
    (!/^\/embed\/job_app\/?$/.test(frame.pathname) &&
      !(receipt && /^\/embed\/job_app\/confirmation\/?$/.test(frame.pathname))) ||
    !/^[a-z0-9_-]+$/i.test(board) ||
    !/^\d+$/.test(id) ||
    frame.searchParams.getAll("for").length !== 1 ||
    frame.searchParams.getAll("token").length !== 1
  )
    return null;
  return { kind, key, id };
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
      const known = wrapper.searchParams.getAll("gh_jid");
      const pathId = wrapper.pathname.match(/\/(?:job|jobs)\/(\d+)\/?$/)?.[1];
      if (
        (pathId && pathId !== posting.id) ||
        (known.length ? known.length !== 1 || known[0] !== posting.id : !pathId)
      )
        return null;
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
