import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SiteApp } from "./SiteApp";
import type { BoardProps } from "./JobWorkspace";
import {
  Alert,
  Button,
  Input,
  Label,
  Modal,
  TextArea,
  TextField,
} from "@heroui/react";
import "./style.css";
import { ExtensionSync } from "./ExtensionSync";
import { createBoardLoader } from "./board-loader";
import { DateWindowFilter } from "./DateWindowFilter";
import { readBoardPosition, saveBoardPosition } from "./view-preferences";
import { addedRange } from "./date-window";
import { readBoardFilters, saveBoardFilters } from "./board-filters";
import { BoardSummary, WeeklySummary } from "./BoardSummary";
import { ListState, PageSpinner } from "./ListState";
import {
  weekRemovalParams,
  weekRemovalsRequested,
  weekRemovalsRoute,
} from "./WeeklyRemovals";

import { BatchButton } from "./BatchButton";
import { JobTable } from "./JobTable";
import { ListToolbar, ListPagination } from "./ListControls";
import {
  api,
  defaults,
  splitCompanies,
  type Job,
  type UndoTarget,
  type Listing,
  type Filters,
} from "./job-board-model";
export function JobsBoard({
  kind,
  trash,
  navigation,
  kindFilter,
  query,
  setQuery,
  onTotal,
}: BoardProps) {
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const locationKey = "jobs:ranking:" + kind + ":location";
  const [place, setPlace] = useState(() => localStorage.getItem(locationKey) || "");
  const [data, setData] = useState<Listing | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [exclusionsOpen, setExclusionsOpen] = useState(false),
    [batchNotice, setBatchNotice] = useState(""),
    [notice, setNotice] = useState("");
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
  const [excludedCompanies, setExcludedCompanies] = useState("");
  const [action, setAction] = useState<{ type: "trash"; job: Job } | null>(
      null,
    ),
    [detail, setDetail] = useState(""),
    [actionError, setActionError] = useState(""),
    [saving, setSaving] = useState(false);
  const [undo, setUndo] = useState<UndoTarget | null>(null);
  const mutation = useRef(false),
    keys = useRef(new Map<string, string>());
  const serial = useRef(0),
    // Whether `data` holds this week's automatic deletions, whose total is
    // not the view's count.
    narrowedData = useRef(false),
    actionRef = useRef(action);
  actionRef.current = action;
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
  useEffect(() => {
    const refresh = () => {
      if (!actionRef.current && document.visibilityState === "visible")
        void load();
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(
        () => {
          setNotice("");
          setUndo(null);
        },
        undo ? 30000 : 4000,
      );
      return () => clearTimeout(timer);
    }
  }, [notice, undo]);
  useEffect(() => {
    if (!batchNotice) return;
    const timer = setTimeout(() => setBatchNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [batchNotice]);
  function filter(key: keyof Filters, value: string) {
    setFilters((f) => ({ ...f, [key]: value, page: 1 }));
  }
  function open(type: "trash", job: Job) {
    setDetail("");
    setActionError("");
    setAction({ type, job });
  }
  function review(job: Job, decision: "trash" | "restore" | "keep", text: string) {
    return {
      action: "review",
      job_id: job.id,
      kind,
      decision,
      reason: decision === "trash" ? "manual" : "owner_restore",
      detail: text,
      evidence:
        decision === "trash"
          ? [
              {
                url: job.apply_url || job.source_url,
                quote: job.title,
                observed_at: new Date().toISOString(),
              },
            ]
          : [],
      expected_fingerprint: job.fingerprint,
      expected_version: job.review_version,
      key: crypto.randomUUID(),
    };
  }
  async function send(payload: unknown) {
    return api("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }
  async function restore(job: Job) {
    if (saving) return;
    setSaving(true);
    try {
      await send(review(job, "restore", "用户恢复并人工保留"));
      setNotice(
        job.active
          ? "已恢复，自动初筛不会再次删除"
          : "已恢复。来源已下架，岗位列表只显示在招岗位",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function keep(job: Job) {
    if (saving) return;
    setSaving(true);
    try {
      // A role with tier reasons was never removed; the owner keeps it, and it ranks without them.
      await send(review(job, "keep", "用户保留，不再按档位原因排后"));
      setNotice("已保留，这些原因不再影响排序");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function submission(job: Job) {
    if (mutation.current) return;
    mutation.current = true;
    setSaving(true);
    setError("");
    try {
      const token = "submitted:" + job.id + ":" + job.application_version;
      if (!keys.current.has(token))
        keys.current.set(token, crypto.randomUUID());
      const v = await send({
        action: "submitted",
        job_id: job.id,
        version: job.application_version,
        key: keys.current.get(token),
        // The record names this row's Profile: the kind's default.
        kind,
      });
      setUndo({ id: job.id, version: v.version });
      setNotice("已标记为已投递");
      await load();
    } catch (e) {
      await load();
      setError((e as Error).message);
    } finally {
      mutation.current = false;
      setSaving(false);
    }
  }
  async function undoSubmission(target: UndoTarget) {
    if (mutation.current) return;
    mutation.current = true;
    setSaving(true);
    setError("");
    try {
      const token = "undo:" + target.id + ":" + target.version;
      if (!keys.current.has(token))
        keys.current.set(token, crypto.randomUUID());
      await send({
        action: "undo_submitted",
        job_id: target.id,
        version: target.version,
        key: keys.current.get(token),
      });
      setUndo(null);
      setNotice("已撤销投递标记");
      await load();
    } catch (e) {
      await load();
      setError((e as Error).message);
    } finally {
      mutation.current = false;
      setSaving(false);
    }
  }
  async function confirm() {
    if (!action || !detail.trim()) return;
    setSaving(true);
    try {
      await send(review(action.job, "trash", detail.trim()));
      setAction(null);
      setNotice("已删除，随时可在“已删除”中恢复");
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const stale = data?.source_health.some((s) => s.stale);
  useEffect(() => { if (data && !narrowedData.current) onTotal?.(data.total); }, [data, onTotal]);
  return (
    <section aria-label={trash ? "已删除岗位" : "岗位列表"}>
      {
        <>
          {!trash && <ExtensionSync onSynced={load} />}
          {/* Today's and this week's applications, and this week's automatic deletions. */}
          <BoardSummary
            kind={kind}
            weekPressed={trash ? weekOnly : undefined}
            onWeek={() => {
              if (!trash) {
                location.hash = weekRemovalsRoute;
                return;
              }
              history.replaceState(null, "", "#" + (weekOnly ? "/trash" : weekRemovalsRoute));
              setWeekOnly(!weekOnly);
              setFilters((f) => ({ ...f, page: 1 }));
            }}
          />
          {/* 全职/实习, 已删除, date and search. */}
          <ListToolbar
            totals={stale ? <span className="text-warning">部分来源待更新</span> : null}
            filters={<>{kindFilter}{navigation}{!trash && (
              <>
              <WeeklySummary kind={kind} place={place} onChange={(location) => {
                localStorage.setItem(locationKey, location);
                setPlace(location);
                setFilters(f => ({ ...f, page: 1 }));
              }}/>
              <Button size="sm" variant="secondary" aria-label="排除公司" onPress={() => { setExcludedCompanies(filters.exclude_companies); setExclusionsOpen(true); }}>
                排除公司
                {filters.exclude_companies && <span className="view-count">{splitCompanies(filters.exclude_companies).length}</span>}
              </Button>
              </>
            )}</>}
            date={!trash && <DateWindowFilter value={filters.added_date} onChange={v => filter("added_date", v)}/>}
            query={query} onQuery={setQuery}
            action={!trash && <BatchButton query={listQuery}
              disabled={busy || saving || !data?.jobs.length || query !== filters.text || !!error}
              notify={setBatchNotice}/>}
          />
          {!data && !error && <PageSpinner label="正在读取岗位" />}
          {data?.jobs.length === 0 && (
            <ListState
              title={trash ? (weekOnly ? "本周没有自动删除的岗位" : "没有已删除的岗位") : "当前筛选下没有岗位"}
              hint={!trash && (filters.text || filters.added_date || filters.exclude_companies) ? "换个关键词、时间范围或排除的公司试试。" : undefined}
            />
          )}
          {!!data?.jobs.length && (
            <JobTable
              data={data}
              trash={trash}
              kind={kind}
              saving={saving}
              restore={restore}
              keep={keep}
              submission={submission}
              undoSubmission={undoSubmission}
              open={open}
            />
          )}

          <ListPagination page={filters.page} pages={Math.max(1, Math.ceil((data?.total || 0) / 50))} busy={busy} onPage={page => setFilters(f => ({ ...f, page }))}/>

        </>
      }
      {error && (
        <p role="alert" className="py-4 text-danger">
          {error}
        </p>
      )}
      {(notice || batchNotice) && (
        <Alert
          className="fixed bottom-6 left-4 right-4 z-50 mx-auto max-w-xl"
          role="status"
        >
          <Alert.Content>
            {batchNotice && <Alert.Description>{batchNotice}</Alert.Description>}
            {notice && <Alert.Description>{notice}</Alert.Description>}
          </Alert.Content>
          {undo && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={saving}
              onPress={() => undoSubmission(undo)}
            >
              撤销
            </Button>
          )}
        </Alert>
      )}
      <Modal.Backdrop isOpen={exclusionsOpen} onOpenChange={setExclusionsOpen}>
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-sm">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>排除公司</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <TextField
                value={excludedCompanies}
                onChange={setExcludedCompanies}
              >
                <Label>公司名称</Label>
                <Input placeholder="例如 TikTok, Amazon" variant="secondary" />
              </TextField>
              <p className="mt-2 text-xs text-muted">多家公司用逗号分隔。</p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={() => setExcludedCompanies("")}>
                清空
              </Button>
              <Button
                variant="secondary"
                onPress={() => setExclusionsOpen(false)}
              >
                取消
              </Button>
              <Button
                onPress={() => {
                  filter(
                    "exclude_companies",
                    splitCompanies(excludedCompanies).join(", "),
                  );
                  setExclusionsOpen(false);
                }}
              >
                保存
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      <Modal.Backdrop
        isOpen={!!action}
        onOpenChange={(open) => {
          if (!open && !saving) setAction(null);
        }}
      >
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-md">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>删除岗位</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="mb-4">
                {action?.job.company} · {action?.job.title}
              </p>
              <TextField isRequired value={detail} onChange={setDetail}>
                <Label>删除原因</Label>
                <TextArea variant="secondary" autoFocus />
              </TextField>
              <p className="mt-3 text-sm text-muted">
                岗位移到“已删除”，随时可以恢复。以后同步不会带回。
              </p>
              {actionError && (
                <p className="mt-3 text-danger" role="alert">
                  {actionError}
                </p>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button
                variant="secondary"
                isDisabled={saving}
                onPress={() => setAction(null)}
              >
                取消
              </Button>
              <Button
                variant={action?.type === "trash" ? "danger-soft" : "primary"}
                isDisabled={!detail.trim() || saving}
                isPending={saving}
                onPress={confirm}
              >
                确认
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </section>
  );
}
createRoot(document.getElementById("root")!).render(
  <SiteApp Board={JobsBoard} />,
);
