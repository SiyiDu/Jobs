import { api, jobHref, type Listing } from "./job-board-model";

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

function roundKind(query: string) {
  return new URLSearchParams(query).get("kind") === "internship"
    ? "intern"
    : "newgrad";
}

// Keep selection, extension acknowledgement and progress updates atomic across board tabs.
async function withRound(
  query: string,
  action: (key: string) => Promise<string>,
) {
  const key = "jobs:batch-round:" + roundKind(query);
  if (!navigator.locks) return action(key);
  return navigator.locks.request(key, { ifAvailable: true }, (lock) =>
    lock
      ? action(key)
      : Promise.resolve("其他标签页正在处理这一轮，请稍后再试"),
  );
}

export function restartRound(query: string) {
  return withRound(query, async (key) => {
    localStorage.removeItem(key);
    return (
      (roundKind(query) === "intern" ? "实习" : "全职") +
      "已重新开始，投递记录不变"
    );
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
  return withRound(query, async (key) => {
    const params = new URLSearchParams(query);
    const kind = roundKind(query);
    const seen = new Set<string>(JSON.parse(localStorage.getItem(key) || "[]"));
    const selected = new Map<string, Link>();
    const urls = new Set<string>();
    const size = Number(params.get("page_size"));
    for (let page = 1; selected.size < count; page++) {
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
        const url = jobHref(job.apply_url || job.source_url);
        if (!url || urls.has(url)) continue;
        urls.add(url);
        if (seen.has(job.id)) continue;
        selected.set(job.id, { jobId: job.id, kind, url });
        if (selected.size === count) break;
      }
      if (!jobs.length || page * size >= total) break;
    }
    if (!selected.size) return "当前筛选下本轮已全部打开或跳过";
    const { opened, skipped } = await open(ticket, [...selected.values()]);
    // Acknowledged batches consume even failed links. A missing reply leaves the round unchanged.
    for (const id of selected.keys()) seen.add(id);
    try {
      localStorage.setItem(key, JSON.stringify([...seen]));
    } catch {
      return (
        "已打开 " + opened.length + " 个岗位，但进度保存失败，下次可能重复打开"
      );
    }
    const failed = selected.size - opened.length - skipped.length;
    return [
      "已打开 " + opened.length + " 个岗位",
      skipped.length && "跳过 " + skipped.length + " 个已打开的岗位",
      failed && failed + " 个打开失败，本轮已跳过",
    ]
      .filter(Boolean)
      .join("，");
  });
}
