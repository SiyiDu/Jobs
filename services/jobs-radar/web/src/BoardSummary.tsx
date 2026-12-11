import { useEffect, useState } from "react";
import { Button, Input, Label, Modal, TextField } from "@heroui/react";
import { api, type Kind } from "./job-board-model";
import { useApplicationCounts } from "./application-counts";
import { useWeeklyRemovals } from "./WeeklyRemovals";
import { SummaryStrip } from "./SummaryStrip";

// The job board's summary: today's and this week's applications, and this
// week's automatic deletions with the switch that lists them.
export function BoardSummary({
  kind,
  weekPressed,
  onWeek,
}: {
  kind: "newgrad" | "internship";
  // Whether the deleted view lists only this week's automatic deletions;
  // undefined on the job list, where the switch opens them.
  weekPressed?: boolean;
  onWeek: () => void;
}) {
  const { counts, failed } = useApplicationCounts(kind);
  const removed = useWeeklyRemovals(kind);
  const hint = failed ? "投递数暂时不可用" : undefined;
  return (
    <SummaryStrip
      label="投递与删除统计"
      items={[
        { title: "今日投递", value: failed ? null : counts?.today, hint },
        { title: "本周投递", value: failed ? null : counts?.week, hint },
        {
          title: "本周自动删除",
          value: removed,
          action: (
            <Button
              size="sm"
              variant={weekPressed ? "secondary" : "ghost"}
              aria-label="本周自动删除"
              aria-pressed={weekPressed}
              onPress={onWeek}
            >
              {weekPressed ? "看全部" : "查看"}
            </Button>
          ),
        },
      ]}
    />
  );
}

type Week = {
  unique: number;
  source_rows: number;
  destinations: Record<string, number>;
  tiers: { classic: number[]; fit: number[] };
  analysis: Record<string, number>;
  third_reasons: Record<string, number>;
  sources: Record<string, number>;
  health: { stream: string; stale: boolean; last_success: number | null }[];
  oldest_pending: number | null;
};
const breakdown = (rows: Record<string, number>) => Object.entries(rows)
  .sort((a,b) => b[1] - a[1]).map(([k,n]) => k + " " + n).join(" · ") || "无";
const when = (time: number) => new Date(time * 1000).toLocaleString("zh-CN");

export function Ranking({ kind, ranking, place, onChange }: {
  kind: Kind;
  ranking: string;
  place: string;
  onChange: (value: string, location: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useState(place);
  const [data, setData] = useState<Week | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setFailed(false);
    setData(null);
    api("/api/jobs?view=week&kind=" + kind, { signal: request.signal })
      .then(value => { if (!request.signal.aborted) setData(value); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [open, kind]);
  return <>
    <Button size="sm" variant="secondary" aria-label="近七天与排序" onPress={() => { setLocation(place); setOpen(true); }}>
      近 7 天 · {ranking === "fit" ? "职责优先" : "原排序"}
    </Button>
    <Modal.Backdrop isOpen={open} onOpenChange={setOpen}>
      <Modal.Container scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger/>
          <Modal.Header><Modal.Heading>近 7 天收录的{kind === "newgrad" ? "全职" : "实习"}岗位</Modal.Heading></Modal.Header>
          <Modal.Body className="space-y-3 text-sm">
            {data ? <>
              <p>来源记录 {data.source_rows} 条，去重后 {data.unique} 岗。以下统计含被筛选隐藏的岗位。</p>
              <p>{breakdown(data.destinations)}</p>
              <table className="w-full text-left tabular-nums" aria-label="待投岗位分档对照">
                <thead><tr>{["待投", "第一档", "第二档", "第三档"].map(h => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>{(["classic","fit"] as const).map(mode => <tr key={mode}>
                  <th scope="row">{mode === "fit" ? "职责优先" : "原排序"}</th>
                  {data.tiers[mode].map((n,i) => <td key={i}>{n}</td>)}
                </tr>)}</tbody>
              </table>
              <p>待投正文分析 · {breakdown(data.analysis)}</p>
              {data.oldest_pending && <p>最早等待处理的岗位收录于 {when(data.oldest_pending)}</p>}
              <p>按职责排在第三档的原因 · {breakdown(data.third_reasons)}</p>
              <details><summary className="cursor-pointer">来源组合与最近成功时间</summary>
                <p>{breakdown(data.sources)}</p>
                {data.health.map(s => <p key={s.stream}>{s.stream} · {s.last_success ? when(s.last_success) : "暂无记录"}{s.stale && " · 待更新"}</p>)}
              </details>
            </> : <p role="status">{failed ? "近七天统计暂时不可用，仍可调整排序。" : "正在统计…"}</p>}
            <p className="text-muted">原排序优先目标行业的软件岗。职责优先把训练、推理系统、智能体后端和平台开发放在前面。两种排序都保留资格提醒。</p>
            <TextField value={location} onChange={setLocation}>
              <Label>同等条件下优先的地点</Label>
              <Input maxLength={100} placeholder="可留空，按地点文字匹配" variant="secondary"/>
            </TextField>
          </Modal.Body>
          <Modal.Footer>
            {["classic","fit"].map(mode => <Button key={mode} variant={ranking === mode ? "primary" : "secondary"}
              onPress={() => { onChange(mode, location.trim()); setOpen(false); }}>
              {mode === "fit" ? "按职责排序" : "用原排序"}
            </Button>)}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  </>;
}
