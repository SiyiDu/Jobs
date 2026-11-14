import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Segment } from "@agile-avocation/ui-pro";
import { Alert, Button } from "@heroui/react";
import { PageSpinner } from "./ListState";
const AppliedView = lazy(() =>
  import("./manage/AppliedView").then((m) => ({ default: m.AppliedView })),
);
import { useManagement } from "./manage/store";
import { appliedKinds } from "./manage/profile-choice";
import { api } from "./job-board-model";
import { readBoardPosition } from "./view-preferences";
export type JobKind = "newgrad" | "internship";
export type BoardProps = {
  kind: JobKind;
  trash: boolean;
  // The 已删除 switch between the job list and its deleted roles.
  navigation: ReactNode;
  // 全职/实习, shown only when the person has Profiles of both kinds.
  kindFilter?: ReactNode;
  query: string;
  setQuery: (value: string) => void;
  onTotal?: (value: number) => void;
};
export function readKind(): JobKind {
  const value =
    new URLSearchParams(location.search).get("kind") ||
    localStorage.getItem("radar-kind");
  return value === "internship" || location.pathname === "/internships"
    ? "internship"
    : "newgrad";
}
export function KindFilter({
  kind,
  onChange,
}: {
  kind: JobKind;
  onChange: (kind: JobKind) => void;
}) {
  return (
    <Segment
      aria-label="岗位类型"
      size="sm"
      selectedKey={kind}
      onSelectionChange={(v) => {
        if (v === "newgrad" || v === "internship") onChange(v);
      }}
    >
      <Segment.Item id="newgrad">全职</Segment.Item>
      <Segment.Item id="internship">实习</Segment.Item>
    </Segment>
  );
}
// Counts per kind and view ("newgradjobs", "internshipapplied", …), shown in
// the site navigation and on the 已删除 switch.
export type ViewCounts = Record<string, number>;
export function JobWorkspace({
  Board,
  kind,
  kinds,
  chosenKind,
  setKind,
  route,
  counts,
  setCounts,
}: {
  Board: ComponentType<BoardProps>;
  kind: JobKind;
  kinds: JobKind[];
  chosenKind: JobKind;
  setKind: (kind: JobKind) => void;
  route: string;
  counts: ViewCounts;
  setCounts: Dispatch<SetStateAction<ViewCounts>>;
}) {
  const { error, loading, docs } = useManagement();
  // The kind the 已投递 view shows (the person's last choice when it has a
  // Profile or records); its count reads the same kind.
  const applied = appliedKinds(
    kinds,
    docs.appliedList?.value || [],
    chosenKind,
  ).kind;
  const view =
    route === "/applied" || route === "/applications"
      ? "applied"
      : route === "/trash"
        ? "trash"
        : "jobs";
  const activeView = useRef(view);
  activeView.current = view;
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.hidden) return;
      for (const view of ["jobs", "trash"]) {
        if (activeView.current === view) continue;
        void api(
          `/api/jobs?kind=${kind}&view=${view}&status=${view === "jobs" ? "unsubmitted" : ""}&page=1&page_size=1`,
          { signal: controller.signal },
        )
          .then((data) =>
            setCounts((current) => ({ ...current, [kind + view]: data.total })),
          )
          .catch(() => {});
      }
      void api("/api/application-overview", { signal: controller.signal })
        .then((data) => {
          for (const each of ["newgrad", "internship"]) {
            const values = data.highest_stage_counts?.[each];
            if (values)
              setCounts((current) => ({
                ...current,
                [each + "applied"]: Object.values(values).reduce<number>(
                  (total, value) => total + Number(value),
                  0,
                ),
              }));
          }
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("jobs:applications-changed", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("jobs:applications-changed", refresh);
    };
  }, [kind, setCounts]);
  const onTotal = useCallback(
    (total: number) => {
      const key = (view === "applied" ? applied : kind) + view;
      setCounts((current) =>
        current[key] === total ? current : { ...current, [key]: total },
      );
    },
    [kind, view, applied, setCounts],
  );
  const deleted = (
    <Button
      size="sm"
      variant="secondary"
      aria-label="已删除"
      aria-pressed={view === "trash"}
      onPress={() => {
        location.hash = view === "trash" ? "/" : "/trash";
      }}
    >
      已删除
      <span className="view-count">
        {counts[kind + "trash"]?.toLocaleString() ?? "—"}
      </span>
    </Button>
  );
  return (
    <div className="space-y-5">
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      {!loading && !kinds.length && view !== "applied" && (
        <Alert status="warning">
          <Alert.Content>
            <Alert.Description>
              还没有标为全职或实习的资料。设好标签后，投递会自动选用资料。
            </Alert.Description>
          </Alert.Content>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              location.hash = "/profile";
            }}
          >
            打开资料
          </Button>
        </Alert>
      )}
      {view === "applied" ? (
        <Suspense fallback={<PageSpinner label="正在读取投递记录" />}>
          <AppliedView
            kind={chosenKind}
            kinds={kinds}
            setKind={setKind}
            onTotal={onTotal}
          />
        </Suspense>
      ) : (
        <BoardView
          Board={Board}
          key={`${view}:${kind}`}
          kind={kind}
          trash={view === "trash"}
          navigation={deleted}
          kindFilter={
            kinds.length > 1 && <KindFilter kind={kind} onChange={setKind} />
          }
          onTotal={onTotal}
        />
      )}
    </div>
  );
}

function BoardView({
  Board,
  ...props
}: { Board: ComponentType<BoardProps> } & Omit<
  BoardProps,
  "query" | "setQuery"
>) {
  const [query, setQuery] = useState(
    () => readBoardPosition(props.kind, props.trash ? "trash" : "jobs").query,
  );
  return <Board {...props} query={query} setQuery={setQuery} />;
}
