import { useEffect, useState } from "react";
import { api } from "./job-board-model";
import { weekStart } from "./date-window";

// This week's automatic deletions: every rule except the person's own, since Monday.
export const weekRemovalParams = () => ({
  removal: "automatic",
  removed_since: String(+weekStart() / 1000),
});
export const weekRemovalsRoute = "/trash?removed=week";
export const weekRemovalsRequested = () =>
  new URLSearchParams(location.hash.split("?")[1] ?? "").get("removed") ===
  "week";

// How many roles of one kind were deleted automatically this week; null
// while unknown or when the last read failed.
export function useWeeklyRemovals(kind: "newgrad" | "internship") {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let controller: AbortController | undefined;
    const refresh = () => {
      if (document.hidden) return;
      controller?.abort();
      const request = (controller = new AbortController());
      const params = new URLSearchParams({
        kind,
        view: "trash",
        status: "",
        ...weekRemovalParams(),
        page: "1",
        page_size: "1",
      });
      void api(`/api/jobs?${params}`, { signal: request.signal })
        .then((value) => {
          if (!request.signal.aborted) setCount(value.total);
        })
        .catch(() => {
          if (!request.signal.aborted) setCount(null);
        });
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
  return count;
}
