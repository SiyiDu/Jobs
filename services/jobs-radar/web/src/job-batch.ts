import { api, safe, type Listing } from "./job-board-model";

type Link = { jobId: string; kind: string; url: string };
type Result = { opened: string[]; skipped: string[] };
const countKey = "jobs:batch-count";
export const validCount = (n: number) =>
  Number.isInteger(n) && n >= 1 && n <= 50;

export function readCount() {
  const n = Number(localStorage.getItem(countKey));
  return validCount(n) ? n : 10;
}
export function saveCount(n: number) {
  if (validCount(n)) localStorage.setItem(countKey, String(n));
}

function launch(id: string, links: Link[]) {
  return new Promise<Result>((resolve, reject) => {
    function finish() {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
    }
    function receive(event: MessageEvent) {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        event.data?.type !== "jobs:batch-result" ||
        event.data.id !== id
      )
        return;
      finish();
      const result = event.data.result;
      if (!Array.isArray(result?.opened) || !Array.isArray(result?.skipped))
        reject(Error("批量打开失败，请检查 Jobs 插件后重试"));
      else resolve(result);
    }
    const timer = setTimeout(() => {
      finish();
      reject(Error("插件未返回结果，请先检查已打开的标签页"));
    }, 30000);
    window.addEventListener("message", receive);
    window.postMessage({ type: "jobs:open-batch", id, links }, location.origin);
  });
}

// Re-read the current unsubmitted queue so changes from other tabs are
// reflected even if the board's periodic refresh has not happened yet.
export async function openBatch(
  query: string,
  count: number,
  ticket: string,
  signal: AbortSignal,
  read: (path: string, options: RequestInit) => Promise<Listing> = api,
  open = launch,
) {
  const params = new URLSearchParams(query);
  const kind = params.get("kind") === "internship" ? "intern" : "newgrad";
  const key = "jobs:batch-opened:" + kind;
  const seen = new Set<string>(JSON.parse(sessionStorage.getItem(key) || "[]"));
  const selected = new Map<string, Link>();
  const urls = new Set<string>();
  const size = Number(params.get("page_size"));
  for (let page = Number(params.get("page")); selected.size < count; page++) {
    params.set("page", String(page));
    const { jobs, total } = await read("/api/jobs?" + params, { signal });
    signal.throwIfAborted();
    for (const job of jobs) {
      if (
        job.status === "submitted" ||
        job.active === false ||
        selected.has(job.id)
      )
        continue;
      const url = safe(job.apply_url || job.source_url);
      if (!url || urls.has(url)) continue;
      urls.add(url);
      if (seen.has(job.id)) continue;
      selected.set(job.id, { jobId: job.id, kind, url });
      if (selected.size === count) break;
    }
    if (!jobs.length || page * size >= total) break;
  }
  if (!selected.size) return "从本页起没有新的可打开岗位";
  const { opened, skipped } = await open(ticket, [...selected.values()]);
  // Retain only confirmed job IDs in this board tab, never application URLs.
  for (const id of [...opened, ...skipped]) if (selected.has(id)) seen.add(id);
  sessionStorage.setItem(key, JSON.stringify([...seen]));
  const failed = selected.size - opened.length - skipped.length;
  return [
    "已打开 " + opened.length + " 个岗位",
    skipped.length && "跳过 " + skipped.length + " 个已打开的岗位",
    failed && failed + " 个打开失败，可重试",
  ]
    .filter(Boolean)
    .join("，");
}
