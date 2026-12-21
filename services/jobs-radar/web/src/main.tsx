import { useEffect, useRef, useState } from "react";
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
import { DateWindowFilter } from "./DateWindowFilter";
import { BoardSummary, WeeklySummary } from "./BoardSummary";
import { ListState, PageSpinner } from "./ListState";
import { weekRemovalsRoute } from "./WeeklyRemovals";
import { useBoardListing } from "./useBoardListing";
import { useBoardActions } from "./useBoardActions";
import { splitCompanies } from "./job-board-model";

import { BatchButton } from "./BatchButton";
import { JobTable } from "./JobTable";
import { ListToolbar, ListPagination } from "./ListControls";

export function JobsBoard({
  kind,
  trash,
  navigation,
  kindFilter,
  query,
  setQuery,
  onTotal,
}: BoardProps) {
  const {
    data, busy, error, setError, load, listQuery, place, setPlace, locationKey,
    weekOnly, setWeekOnly, filters, setFilters, filter, stale,
  } = useBoardListing({ kind, trash, query, onTotal });
  const {
    action, setAction, detail, setDetail, actionError, saving, notice, undo,
    open, keep, restore, submission, undoSubmission, confirm,
  } = useBoardActions(kind, load, setError);
  const [exclusionsOpen, setExclusionsOpen] = useState(false);
  const [batchNotice, setBatchNotice] = useState("");
  const [excludedCompanies, setExcludedCompanies] = useState("");
  const actionRef = useRef(action);
  actionRef.current = action;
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
    if (!batchNotice) return;
    const timer = setTimeout(() => setBatchNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [batchNotice]);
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
            action={!trash && <BatchButton query={listQuery} date={filters.added_date}
              editing={query !== filters.text || saving}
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
