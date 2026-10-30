import { JobsJobMatch } from "./job-match.js";
import { publicJobUrl } from "./public-job-url.js";

// Chrome's current frame tree is the evidence, never a content-message hint.
// Several widgets for one posting (apply/social) are fine; two postings are not.
export async function embeddedPosting(sender) {
  if (!sender.tab?.id || !(sender.frameId > 0) || !sender.documentId)
    return null;
  const key = JobsJobMatch.key(sender.url);
  if (!key || JSON.parse(key)[1] !== "comeet") return null;
  try {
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
        .map((frame) => JobsJobMatch.key(frame.result?.url))
        .filter((value) => value && JSON.parse(value)[1] === "comeet"),
    );
    if (postings.size !== 1 || !postings.has(key)) return null;
    return {
      url: publicJobUrl(sender.url),
      sourceUrl: publicJobUrl(top.result.url),
    };
  } catch {
    return null;
  }
}
