import { jobHref } from "../job-board-model";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Button, Chip, Dropdown, Label } from "@heroui/react";
import { PageSpinner } from "../ListState";
import { ApplicationEditor, RecordEditor } from "./application-editors";
import { store, useManagement } from "./store";
import {
  appRows,
  displayStage,
  displayStatuses,
  statuses,
  exportCSV,
  progressLabel,
  type AppRow,
  type Application,
  type ProgressReview,
} from "./model";
import { ProgressReviews } from "./ProgressReviews";
import { useAppliedPreferences } from "../view-preferences";
const ApplicationFlow = lazy(() =>
  import("./ApplicationFlow").then((m) => ({ default: m.ApplicationFlow })),
);
import { dateLabel } from "./application-format";
import { Dialog, download, Field } from "./components";
import {
  appliedKinds,
  defaultProfile,
  snapshotState,
  type ProfileTag,
} from "./profile-choice";
import { JobList } from "../JobList";
import { useApplicationCounts } from "../application-counts";
import { SummaryStrip } from "../SummaryStrip";
import { KindFilter } from "../JobWorkspace";
import { ActionMenu, ListToolbar, ListPagination } from "../ListControls";

type AppliedProps = {
  kind: ProfileTag;
  kinds: ProfileTag[];
  setKind: (kind: ProfileTag) => void;
  onTotal?: (value: number) => void;
};
export function AppliedView(props: AppliedProps) {
  const { docs } = useManagement();
  const all: Application[] = docs.appliedList?.value || [];
  // History is never hidden: a kind with records keeps its filter even
  // when no Profile carries that tag any more.
  const { shown, kind } = appliedKinds(props.kinds, all, props.kind);
  return <AppliedRecords key={kind} {...props} kind={kind} shown={shown} />;
}

function useAppliedRows(kind: AppliedProps["kind"], onTotal: AppliedProps["onTotal"]) {
  const { docs, profiles, applicationsLoading } = useManagement();
  const all: Application[] = docs.appliedList?.value || [];
  const { counts, failed } = useApplicationCounts(kind);
  const [{ query, status, from, to, page, unclassified }, preferences] =
    useAppliedPreferences(kind);
  const known = useMemo(() => all.filter((r) => r.kind === kind), [all, kind]);
  const unknown = useMemo(
    () => all.filter((r) => !r.kind || r.kind === "unknown"),
    [all],
  );
  const scoped = unclassified ? unknown : known;
  const reviews: ProgressReview[] = docs.applicationProgressReview?.value || [];
  useEffect(() => {
    if (!applicationsLoading) onTotal?.(known.length);
  }, [applicationsLoading, known.length, onTotal]);
  const setPage = (page: number) => preferences({ page });
  const [flow, setFlow] = useState<{ label: string; ids: string[] } | null>(
    null,
  );
  const rows = useMemo(
    () =>
      appRows(scoped)
        .filter(
          (r) =>
            `${r.job?.title || r.jobTitle} ${r.job?.company || r.companyName}`
              .toLowerCase()
              .includes(query.trim().toLowerCase()) &&
            (status === "all" || (r.progress?.stage || r.status) === status) &&
            (!from || +new Date(r.date) >= +new Date(from + "T00:00:00")) &&
            (!to || +new Date(r.date) <= +new Date(to + "T23:59:59.999")),
        )
        .sort((a, b) => +new Date(b.date) - +new Date(a.date)),
    [scoped, query, status, from, to],
  );
  const visible = flow
    ? rows.filter((r) => flow.ids.includes(r.id || r.key))
    : rows;
  const pages = Math.max(1, Math.ceil(visible.length / 30)),
    active = Math.min(page, pages);
  return {
    profiles, applicationsLoading, all, counts, failed, query, status, from, to,
    unclassified, preferences, unknown, scoped, reviews, setPage, flow, setFlow,
    rows, visible, pages, active,
  };
}

function AppliedRecords({
  kind,
  shown,
  setKind,
  onTotal,
}: AppliedProps & { shown: ProfileTag[] }) {
  const list = useAppliedRows(kind, onTotal);
  const {
    profiles, applicationsLoading, counts, failed, query, status, from, to,
    unclassified, preferences, unknown, scoped, reviews, setPage, flow, setFlow,
    visible, pages, active,
  } = list;
  const [dialog, setDialog] = useState<AppliedDialog | null>(null);
  const progressOptions = {
    all: "全部进展",
    ...statuses,
    applied: "等待回复",
    phone_screen: "HR 面试",
  };
  // Where the listed records stand now, by the stage the server displays.
  const standing = (stages: string[]) =>
    applicationsLoading
      ? undefined
      : scoped.filter((r) => stages.includes(displayStage(r))).length;
  const hint = failed ? "投递数暂时不可用" : undefined;
  return (
    <section aria-label="已投递">
      <SummaryStrip
        label="投递统计"
        items={[
          { title: "今日投递", value: failed ? null : counts?.today, hint },
          { title: "本周投递", value: failed ? null : counts?.week, hint },
          { title: displayStatuses.assessment, value: standing(["assessment"]) },
          { title: displayStatuses.interview, value: standing(["interview"]) },
          { title: displayStatuses.offer, value: standing(["offer", "accepted"]) },
        ]}
      />
      <ListToolbar
        totals={
          unclassified ? (
            <span className="text-muted">未分类 {unknown.length} 条</span>
          ) : null
        }
        filters={
          <>
            {shown.length > 1 && (
              <KindFilter
                kind={kind}
                onChange={(value) => {
                  setKind(value);
                  setFlow(null);
                }}
              />
            )}
            {(unknown.length > 0 || unclassified) && (
              <Button
                size="sm"
                variant={unclassified ? "primary" : "secondary"}
                onPress={() => {
                  preferences({ unclassified: !unclassified, page: 1 });
                  setFlow(null);
                }}
              >
                {unclassified
                  ? "返回" + (kind === "newgrad" ? "全职" : "实习")
                  : `未分类 · ${unknown.length}`}
              </Button>
            )}
            {reviews.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => setDialog({ type: "reviews" })}
              >
                待确认进展 · {reviews.length}
              </Button>
            )}
            <Dropdown>
              <Button size="sm" variant="secondary" aria-label="筛选投递进展">
                {progressOptions[status as keyof typeof progressOptions] ||
                  "进展"}
              </Button>
              <Dropdown.Popover>
                <Dropdown.Menu
                  aria-label="投递进展"
                  selectionMode="single"
                  selectedKeys={[status]}
                  onAction={(key) => {
                    preferences({ status: String(key), page: 1 });
                    setFlow(null);
                    setPage(1);
                  }}
                >
                  {Object.entries(progressOptions).map(([key, label]) => (
                    <Dropdown.Item key={key} id={key} textValue={label}>
                      <Label>{label}</Label>
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
            {flow && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => setFlow(null)}
                aria-label={`清除图表筛选：${flow.label}`}
              >
                {flow.label} ×
              </Button>
            )}
          </>
        }
        date={
          <Button
            size="sm"
            variant="secondary"
            onPress={() => setDialog({ type: "date" })}
          >
            {from || to
              ? `${from ? dateLabel(from) : "…"}–${to ? dateLabel(to) : "…"}`
              : "投递日期"}
          </Button>
        }
        query={query}
        onQuery={(value) => {
          preferences({ query: value, page: 1 });
          setFlow(null);
          setPage(1);
        }}
        searchLabel="搜索投递"
        menu={[
          {
            id: "add",
            label: "手动补录",
            disabled: unclassified,
            onAction: () => setDialog({ type: "add" }),
          },
          {
            id: "export",
            label: "导出 CSV",
            disabled: !scoped.length,
            onAction: () =>
              download(
                `applications-${unclassified ? "unclassified" : kind}.csv`,
                exportCSV(scoped),
                "text/csv;charset=utf-8",
              ),
          },
          {
            id: "flow",
            label: "投递进展图",
            onAction: () => setDialog({ type: "flow" }),
          },
        ]}
      />
      <JobList
        label="投递记录"
        dateLabel="投递时间"
        extraLabel="进展"
        loading={applicationsLoading}
        empty={scoped.length ? "没有符合筛选的投递" : "暂无投递记录"}
        emptyHint={
          scoped.length ? "换个进展、日期或关键词试试。" : undefined
        }
        rows={visible.slice((active - 1) * 30, active * 30).map((r) => ({
          id: r.key,
          company: r.job?.company || r.companyName,
          title: r.job?.title || r.jobTitle,
          locations: r.job?.locations || [],
          date: dateLabel(r.date),
          badge: (
            <>
              {r.submission?.label && (
                <Chip
                  size="sm"
                  variant="soft"
                  className="job-badge"
                  color={
                    r.submission.confirmed
                      ? "success"
                      : r.submission.error
                        ? "warning"
                        : "default"
                  }
                >
                  {r.submission.label}
                </Chip>
              )}
              {!r.job && (
                <Chip size="sm" variant="soft" className="job-badge">
                  外部投递
                </Chip>
              )}
              <ProfileUsed row={r} profiles={profiles} />
            </>
          ),
          extra: (
            <Chip size="sm" variant="soft">
              {progressLabel(r)}
            </Chip>
          ),
          onOpen: () => setDialog({ type: "view", row: r }),
          actions: (
            <ActionMenu
              label={`${r.job?.title || r.jobTitle}的操作`}
              items={[
                {
                  id: "edit",
                  label: "编辑",
                  onAction: () => setDialog({ type: "edit", row: r }),
                },
                {
                  id: "delete",
                  label: "删除",
                  danger: true,
                  onAction: () => setDialog({ type: "delete", row: r }),
                },
              ]}
            />
          ),
        }))}
      />
      <ListPagination page={active} pages={pages} onPage={setPage} />
      {dialog && <RecordDialog dialog={dialog} close={() => setDialog(null)} kind={kind} list={list} />}
    </section>
  );
}

type AppliedDialog =
  | { type: "edit" | "delete" | "view"; row: AppRow }
  | { type: "add" | "date" | "flow" | "reviews" };

function RecordDialog({ dialog, close, kind, list }: {
  dialog: AppliedDialog;
  close: () => void;
  kind: AppliedProps["kind"];
  list: ReturnType<typeof useAppliedRows>;
}) {
  const { profiles, all, from, to, preferences, reviews, setPage, setFlow, rows } = list;
  return (
    <>
      {dialog.type === "edit" && (
        <RecordEditor row={dialog.row} onClose={close} />
      )}
      {dialog.type === "add" && (
        <ApplicationEditor
          kind={kind}
          profiles={profiles}
          profileId={defaultProfile(profiles, kind)?.id}
          onClose={close}
        />
      )}
      {dialog.type === "date" && (
        <DateFilter
          from={from}
          to={to}
          onClose={close}
          onApply={(a, b) => {
            preferences({ from: a, to: b, page: 1 });
            setPage(1);
          }}
        />
      )}
      {dialog.type === "flow" && (
        <Dialog title="投递进展" onClose={close} wide>
          <Suspense fallback={<PageSpinner label="正在读取进展图" />}>
            <ApplicationFlow
              rows={rows.map((r) => ({ ...r, id: r.id || r.key }))}
              onSelect={(label, ids) => {
                setFlow(ids ? { label, ids } : null);
                setPage(1);
                close();
              }}
            />
          </Suspense>
        </Dialog>
      )}
      {dialog.type === "reviews" && (
        <ProgressReviews reviews={reviews} applications={all} onClose={close} />
      )}
      {dialog.type === "delete" && (
        <Dialog
          title="删除投递记录"
          danger
          onClose={close}
          saveLabel="删除"
          onSave={async () => {
            await store.mutateApplications([
              {
                action: "delete",
                application_id: dialog.row.id,
                expected_version: dialog.row.version,
              },
            ]);
          }}
        >
          <p>
            删除 {dialog.row.companyName} · {dialog.row.jobTitle} 的投递记录？
          </p>
        </Dialog>
      )}
      {dialog.type === "view" && (
        <Dialog
          title={dialog.row.job?.title || dialog.row.jobTitle}
          onClose={close}
        >
          <p>{dialog.row.job?.company || dialog.row.companyName}</p>
          <p className="text-muted">
            {dialog.row.job?.locations?.join(" · ") || "外部投递"}
          </p>
          <p>
            投递时间：{dateLabel(dialog.row.date)} ·{" "}
            {progressLabel(dialog.row)}
          </p>
          {dialog.row.submission?.label && (
            <p>{dialog.row.submission!.label}</p>
          )}
          {(dialog.row.profileSnapshot?.profileName ||
            dialog.row.profileName) && (
            <p>
              资料：
              <ProfileUsed row={dialog.row} profiles={profiles} plain />
            </p>
          )}
          {jobHref(dialog.row.job?.apply_url || dialog.row.jobLink) && (
            <a
              className="button button--secondary button--sm"
              target="_blank"
              rel="noreferrer"
              href={jobHref(
                dialog.row.job?.apply_url || dialog.row.jobLink,
              )!}
            >
              查看岗位
            </a>
          )}
        </Dialog>
      )}
    </>
  );
}
// The Profile an application was submitted with, as it was then.
function ProfileUsed({
  row,
  profiles,
  plain = false,
}: {
  row: Application;
  profiles: ReturnType<typeof useManagement>["profiles"];
  plain?: boolean;
}) {
  const name = row.profileSnapshot?.profileName || row.profileName;
  if (!name) return null;
  const state = snapshotState(row.profileSnapshot, profiles);
  const text =
    name +
    (row.profileSnapshot?.profileSource === "marked" ? "（推定）" : "") +
    (state === "deleted" ? "（已删除）" : state === "changed" ? "（之后已修改）" : "");
  return plain ? (
    <>{text}</>
  ) : (
    <span className="job-badge job-profile text-muted" title={"使用资料：" + text}>
      {text}
    </span>
  );
}
function DateFilter({
  from,
  to,
  onClose,
  onApply,
}: {
  from: string;
  to: string;
  onClose: () => void;
  onApply: (a: string, b: string) => void;
}) {
  const [a, setA] = useState(from),
    [b, setB] = useState(to);
  return (
    <Dialog
      title="投递日期"
      onClose={onClose}
      saveLabel="应用"
      onSave={async () => {
        if (a && b && a > b) throw Error("开始日期不能晚于结束日期");
        onApply(a, b);
      }}
    >
      <Field type="date" label="从" value={a} onChange={setA} />
      <Field type="date" label="至" value={b} onChange={setB} />
      <Button
        variant="secondary"
        onPress={() => {
          setA("");
          setB("");
        }}
      >
        不限日期
      </Button>
    </Dialog>
  );
}
