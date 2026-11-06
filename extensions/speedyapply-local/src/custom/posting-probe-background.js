import { greenhousePostingProbe } from "./posting-evidence.js";

export async function probeMissingPosting(message, sender, request = fetch) {
  if (
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    sender.tab.url !== message.url ||
    sender.url !== message.url ||
    !Array.isArray(message.frames) ||
    message.frames.length > 20 ||
    message.frames.some((url) => typeof url !== "string" || url.length > 3000)
  )
    return { missing: false };
  const probe = greenhousePostingProbe(message.url, message.frames);
  if (!probe) return { missing: false };
  const base =
    "https://boards-api.greenhouse.io/v1/boards/" +
    encodeURIComponent(probe.board);
  const options = /** @type {RequestInit} */ ({
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  try {
    const job = await request(base + "/jobs/" + probe.id, options);
    if (job.status !== 404) return { missing: false };
    // A nonexistent board, access failure or server outage is not a closed job.
    const board = await request(base, options);
    if (board.status !== 200) return { missing: false };
    const body = await board.json();
    return { missing: typeof body.name === "string" && !!body.name.trim() };
  } catch {
    return { missing: false };
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "jobs:posting-availability-probe") return;
  void (async () => {
    reply(await probeMissingPosting(message, sender));
  })();
  return true;
});
