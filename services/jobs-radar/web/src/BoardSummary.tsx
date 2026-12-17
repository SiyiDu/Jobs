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
  tiers: number[];
  analysis: Record<string, number>;
  third_reasons: Record<string, number>;
  sources: Record<string, number>;
  health: { stream: string; stale: boolean; last_success: number | null }[];
  oldest_pending: number | null;
};
const breakdown = (rows: Record<string, number>) => Object.entries(rows)
  .sort((a,b) => b[1] - a[1]).map(([k,n]) => k + " " + n).join(" · ") || "无";
const when = (time: number) => new Date(time * 1000).toLocaleString("zh-CN");

export function WeeklySummary({ kind, place, onChange }: {
  kind: Kind;
  place: string;
  onChange: (location: string) => void;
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
    <Button size="sm" variant="secondary" aria-label="近七天概览" onPress={() => { setLocation(place); setOpen(true); }}>
      近 7 天概览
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
              <p className="font-medium tabular-nums">
                待投分档　第一档 {data.tiers[0]} · 第二档 {data.tiers[1]} · 第三档 {data.tiers[2]}
              </p>
              <p>待投正文分析 · {breakdown(data.analysis)}</p>
              {data.oldest_pending && <p>最早等待处理的岗位收录于 {when(data.oldest_pending)}</p>}
              <p>第三档原因 · {breakdown(data.third_reasons)}</p>
              <details><summary className="cursor-pointer">来源组合与最近成功时间</summary>
                <p>{breakdown(data.sources)}</p>
                {data.health.map(s => <p key={s.stream}>{s.stream} · {s.last_success ? when(s.last_success) : "暂无记录"}{s.stale && " · 待更新"}</p>)}
              </details>
            </> : <p role="status">{failed ? "近七天统计暂时不可用，仍可调整地点偏好。" : "正在统计…"}</p>}
            <div className="space-y-1 text-muted">
              <p>应届和实习岗位按以下顺序排列，同档优先通用软件岗（General Hire）。</p>
              <p>第一档 · 金融科技与支付、消费互联网、量化交易、AI 产品与基础设施公司的软件岗。</p>
              <p>第二档 · 其他软件岗，以及机器学习工程和 ML Infra 岗位。</p>
              <p>第三档 · 研究为主、应届依据不足、有资格或薪资提醒等其余岗位。</p>
            </div>
            <TextField value={location} onChange={setLocation}>
              <Label>同等条件下优先的地点</Label>
              <Input maxLength={100} placeholder="可留空，按地点文字匹配" variant="secondary"/>
            </TextField>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="primary" onPress={() => { onChange(location.trim()); setOpen(false); }}>
              保存地点偏好
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  </>;
}
