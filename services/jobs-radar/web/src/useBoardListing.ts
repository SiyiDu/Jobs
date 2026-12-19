import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardProps } from "./JobWorkspace";
import { createBoardLoader } from "./board-loader";
import { readBoardPosition, saveBoardPosition } from "./view-preferences";
import { addedRange } from "./date-window";
import { readBoardFilters, saveBoardFilters } from "./board-filters";
import {
  weekRemovalParams,
  weekRemovalsRequested,
} from "./WeeklyRemovals";
import { api, defaults, type Listing, type Filters } from "./job-board-model";

export function useBoardListing({
  kind, trash, query, onTotal,
}: Pick<BoardProps, "kind" | "trash" | "query" | "onTotal">) {
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const locationKey = "jobs:ranking:" + kind + ":location";
  const [place, setPlace] = useState(() => localStorage.getItem(locationKey) || "");
  const [data, setData] = useState<Listing | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  // The deleted view can open on this week's automatic deletions.
  const [weekOnly, setWeekOnly] = useState(() => trash && weekRemovalsRequested());
  const weekOnlyRef = useRef(weekOnly);
  weekOnlyRef.current = weekOnly;
  const [filters, setFilters] = useState<Filters>(() => {
    if (trash)
      return {
        ...defaults,
        text: query,
        page: weekOnly ? 1 : readBoardPosition(kind, "trash").page,
      };
    return { ...readBoardFilters(localStorage, kind), text: query, page: readBoardPosition(kind, "jobs").page };
  });
  const serial = useRef(0),
    // Whether `data` holds this week's automatic deletions, whose total is
    // not the view's count.
    narrowedData = useRef(false);
  const loader = useRef(createBoardLoader(api)).current;
  const listQuery = (() => {
    const { added_date, ...rest } = filters;
    return new URLSearchParams({
      ...rest,
      ...(!trash && { preferred_location: place }),
      ...addedRange(trash ? "" : added_date),
      page: String(filters.page),
      kind,
      view: trash ? "trash" : "jobs",
      page_size: "50",
      status: trash ? "" : "unsubmitted",
      ...(weekOnly ? weekRemovalParams() : {}),
    }).toString();
  })();
  const load = useCallback(async () => {
    if (kindRef.current !== kind) return;
    const seq = ++serial.current,
      current = () => seq === serial.current;
    setBusy(true);
    setError("");
    const params = new URLSearchParams(listQuery);
    try {
      const v = await loader.jobs(params);
      if (current()) {
        if (filters.page > 1 && !v.jobs.length)
          setFilters((f) => ({ ...f, page: 1 }));
        else {
          narrowedData.current = weekOnly;
          setData(v);
          // A narrowed list's total is not the view's count, and the
          // workspace does not count the view it shows: read the count here.
          if (weekOnly)
            void api(
              `/api/jobs?kind=${kind}&view=${trash ? "trash" : "jobs"}&status=${trash ? "" : "unsubmitted"}&count_only=1`,
            )
              .then((all: Pick<Listing, "total">) => {
                if (current()) onTotal?.(all.total);
              })
              .catch(() => {});
        }
      }
    } catch (e) {
      if (current()) setError((e as Error).message);
    } finally {
      if (current()) setBusy(false);
    }
  }, [filters, kind, loader, trash, weekOnly, onTotal, listQuery]);
  // The address can switch between all deletions and this week's automatic
  // ones (an edited URL or a bookmark) without remounting the deleted view.
  useEffect(() => {
    if (!trash) return;
    const follow = () => {
      const requested = weekRemovalsRequested();
      if (requested === weekOnlyRef.current) return;
      setWeekOnly(requested);
      setFilters((f) => ({ ...f, page: 1 }));
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [trash]);
  useEffect(
    () => () => {
      ++serial.current;
      loader.cancel();
    },
    [loader],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!trash) saveBoardFilters(localStorage, filters);
    // The saved page belongs to the full list; this week's deletions open from their first page.
    if (!weekOnly) saveBoardPosition(kind, trash ? "trash" : "jobs", query, filters.text === query ? filters.page : 1);
  }, [weekOnly, filters, kind, trash, query]);
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setFilters((f) =>
          f.text === query ? f : { ...f, text: query, page: 1 },
        ),
      300,
    );
    return () => clearTimeout(timer);
  }, [query]);
  function filter(key: keyof Filters, value: string) {
    setFilters((f) => ({ ...f, [key]: value, page: 1 }));
  }
  const stale = data?.source_health.some((s) => s.stale);
  useEffect(() => { if (data && !narrowedData.current) onTotal?.(data.total); }, [data, onTotal]);
  return {
    data, busy, error, setError, load, listQuery, place, setPlace, locationKey,
    weekOnly, setWeekOnly, filters, setFilters, filter, stale,
  };
}
