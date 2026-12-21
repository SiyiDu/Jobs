import { useEffect, useState } from "react";
import { addedRange } from "./date-window";
import { takeBatch, validCount, type Link, type Result } from "./job-batch";

type Run = { session: string; paused: boolean; count: number };
type Reply = { main: number; stopped?: boolean } & Partial<Result>;
// Tab-scoped intent survives a board refresh. It grants no opening authority.
// The worker checks the original window, tab, session and live document first.
const runKey = "jobs:keep-run";
function readRun(): Run | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(runKey) || "null");
    if (
      typeof saved?.session === "string" &&
      saved.session &&
      validCount(saved.count) &&
      typeof saved.paused === "boolean"
    )
      return saved;
  } catch {
    /* Storage may be disabled. Keep the mounted board usable. */
  }
  return null;
}
let current: Run | null = readRun();
let pending = Promise.resolve();

function request(
  session: string,
  action: string,
  fields: {
    revision?: string;
    count?: number;
    links?: Link[];
  } = {},
) {
  const id = crypto.randomUUID();
  return new Promise<Reply>((resolve, reject) => {
    function finish() {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
    }
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window) return;
      // An old bridge may never respond after an extension reload. Release its
      // pending round so the new bridge can sync against the live tab count.
      if (
        event.data?.type === "jobs:keep-ready" &&
        ["sync", "fill"].includes(action)
      ) {
        finish();
        reject(new DOMException("插件已重新连接", "AbortError"));
        return;
      }
      if (event.data?.type !== "jobs:keep-result" || event.data.id !== id)
        return;
      finish();
      if (event.data.data) resolve(event.data.data);
      else reject(Error(event.data.error || "请检查 Jobs 插件"));
    }
    const timer = setTimeout(() => {
      finish();
      reject(Error("插件未响应，请检查 Jobs 插件"));
    }, 30000);
    window.addEventListener("message", receive);
    window.postMessage(
      { type: "jobs:keep", id, session, action, ...fields },
      location.origin,
    );
  });
}

export function useJobKeeper(
  query: string,
  date: string,
  editing: boolean,
  notify: (message: string) => void,
) {
  const [run, setRun] = useState(current);
  const [main, setMain] = useState(0);
  const [waiting, setWaiting] = useState(false);
  function update(value: Run | null) {
    current = value;
    try {
      if (value) sessionStorage.setItem(runKey, JSON.stringify(value));
      else sessionStorage.removeItem(runKey);
    } catch {
      /* Memory-only until the next reload. */
    }
    setRun(value);
    setWaiting(false);
  }
  function stop() {
    if (run) void request(run.session, "stop").catch(() => {});
    update(null);
  }
  async function start(session: string, count: number) {
    const reply = await request(session, "start", { count });
    if (reply.stopped) throw Error("未能开启自动补充，请重新启动");
    setMain(reply.main);
    update({ session, count, paused: false });
  }
  useEffect(() => {
    if (!run) return;
    const { session, count, paused } = run;
    const controller = new AbortController();
    let queued = false;
    async function pump() {
      queued = false;
      if (controller.signal.aborted || editing) return;
      const revision = crypto.randomUUID();
      const status = await request(session, "sync", { count, revision });
      if (controller.signal.aborted) return;
      if (status.stopped) return update(null);
      setMain(status.main);
      setWaiting(false);
      if (paused || status.main >= count) return;
      // Resolve relative dates at refill time, including in a background
      // board that hasn't rendered since the previous local midnight.
      const params = new URLSearchParams(query);
      for (const [name, value] of Object.entries(addedRange(date)))
        params.set(name, value);
      const report = await takeBatch(
        String(params),
        count - status.main,
        revision,
        AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
        undefined,
        async (_, links) => {
          const result = await request(session, "fill", { revision, links });
          if (result.stopped) {
            if (!controller.signal.aborted) update(null);
            return {
              opened: [],
              skipped: [],
              untried: links.map((link) => link.jobId),
            };
          }
          if (!result.opened || !result.skipped)
            throw Error("插件未确认补充结果");
          if (!controller.signal.aborted) {
            setMain(result.main);
            if (result.main < count) schedule();
          }
          return {
            opened: result.opened,
            skipped: result.skipped,
            untried: result.untried,
          };
        },
      );
      if (controller.signal.aborted) return;
      if (report.state === "empty" || report.state === "busy") setWaiting(true);
      if (report.failed || report.state === "unsaved") notify(report.message);
      if (report.state === "unsaved") update({ session, count, paused: true });
    }
    function schedule() {
      if (queued || controller.signal.aborted) return;
      queued = true;
      pending = pending.then(pump).catch((error) => {
        if (!controller.signal.aborted && error.name !== "AbortError") {
          setWaiting(true);
          notify(error.message || "补充失败，将自动重试");
        }
      });
    }
    function changed(event: MessageEvent) {
      const message = event.data;
      if (event.source !== window || event.origin !== location.origin) return;
      if (message?.type === "jobs:keep-ready") return schedule();
      if (message?.type !== "jobs:keep-changed" || message.session !== session)
        return;
      if (message.stopped) return update(null);
      if (message.error) return notify(message.error);
      setMain(message.main);
      if (!paused && message.main < count) schedule();
    }
    window.addEventListener("message", changed);
    const timer = setInterval(schedule, 60000);
    schedule();
    return () => {
      controller.abort();
      window.removeEventListener("message", changed);
      clearInterval(timer);
      void request(session, "cancel").catch(() => {});
    };
  }, [query, date, editing, run, notify]);
  return {
    run,
    main,
    waiting,
    start,
    stop,
    pause: () => run && update({ ...run, paused: !run.paused }),
    resize: (count: number) => run && update({ ...run, count }),
  };
}
