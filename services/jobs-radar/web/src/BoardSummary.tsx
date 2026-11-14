import { Button } from "@heroui/react";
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
