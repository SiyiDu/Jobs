import { watchApplications } from "./application-refresh";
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
    return watchApplications((signal) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const week = weekStart(today);
      void api(`/api/application-counts?kind=${kind}&today=${+today / 1000}&week=${+week / 1000}`, { signal })
        .then(value => { if (!signal.aborted) { setCounts(value); setFailed(false); } })
        .catch(() => { if (!signal.aborted) setFailed(true); });
    });
  }, [kind]);
  return { counts, failed };
}
