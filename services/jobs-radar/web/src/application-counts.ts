import { useEffect, useState } from "react";
import { api } from "./job-board-model";
import { weekStart } from "./date-window";

export type ApplicationCounts = { today: number; week: number };
// Today's and this week's applications of one kind, refreshed every minute
// and whenever an application changes; `failed` when the last read failed.
export function useApplicationCounts(kind: "newgrad" | "internship") {
  const [counts, setCounts] = useState<ApplicationCounts>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let controller: AbortController | undefined;
    const refresh = () => {
      if (document.hidden) return;
      controller?.abort();
      const request = (controller = new AbortController());
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const week = weekStart(today);
      void api(`/api/application-counts?kind=${kind}&today=${+today / 1000}&week=${+week / 1000}`, { signal: request.signal })
        .then(value => { if (!request.signal.aborted) { setCounts(value); setFailed(false); } })
        .catch(() => { if (!request.signal.aborted) setFailed(true); });
    };
    refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("jobs:applications-changed", refresh);
    return () => {
      controller?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("jobs:applications-changed", refresh);
    };
  }, [kind]);
  return { counts, failed };
}
