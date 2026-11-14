import { Fragment, type ReactNode } from "react";
import { KPIGroup } from "@agile-avocation/ui-pro";

export type SummaryItem = {
  title: string;
  // Unknown while loading or when the last read failed.
  value: number | null | undefined;
  hint?: string;
  action?: ReactNode;
};

// A row of figures in the Pro KPI layout. The KPI component itself also
// carries a chart that would bring the chart library into the page, so only
// its styles are used.
export function SummaryStrip({
  label,
  items,
}: {
  label: string;
  items: SummaryItem[];
}) {
  return (
    <KPIGroup className="summary-strip" aria-label={label}>
      {items.map((item, index) => (
        <Fragment key={item.title}>
          {index > 0 && <KPIGroup.Separator />}
          <div className="kpi" data-slot="kpi" title={item.hint}>
            <div className="kpi__header">
              <span className="kpi__title">{item.title}</span>
            </div>
            <div className="kpi__content">
              <span className="kpi__value tabular-nums">
                {typeof item.value === "number"
                  ? item.value.toLocaleString()
                  : "—"}
              </span>
              {item.action}
            </div>
          </div>
        </Fragment>
      ))}
    </KPIGroup>
  );
}
