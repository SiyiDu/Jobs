import { watchApplications } from "./application-refresh";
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
    return watchApplications((signal) => {
      const params = new URLSearchParams({
        kind,
        view: "trash",
        status: "",
        ...weekRemovalParams(),
        count_only: "1",
      });
      void api(`/api/jobs?${params}`, { signal })
        .then((value) => {
          if (!signal.aborted) setCount(value.total);
        })
        .catch(() => {
          if (!signal.aborted) setCount(null);
        });
    });
  }, [kind]);
  return count;
}
