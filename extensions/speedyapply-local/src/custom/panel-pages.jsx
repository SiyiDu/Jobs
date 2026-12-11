import React, { useState } from "react";
import { Button, Chip } from "@heroui/react";
import { jobLabel, orderPages, pageGroup } from "./console-model.js";
import { statusColors, statusLabels, waitingGroups } from "./status-catalog.js";

async function focus(row) {
  await chrome.windows.update(row.windowId, { focused: true }).catch(() => {});
  await chrome.tabs.update(row.tabId, { active: true }).catch(() => {});
}

// Keep reviews, errors and manual steps together in the console's priority order.
export function OtherPages({ rows, current }) {
  if (current == null) return null;
  const others = orderPages(rows.filter((row) => row.tabId !== current));
  if (!others.length) return null;
  const groups = Object.groupBy(others, (row) => {
    const group = pageGroup(row);
    return waitingGroups.includes(group) ? "waiting" : group;
  });
  return (
    <section className="panel-pages" aria-label="其他投递页">
      <p className="panel-group-title">
        其他投递页{groups.waiting && ` · ${groups.waiting.length} 页待处理`}
      </p>
      {Object.entries(groups).map(([group, pages]) => (
        <PageGroup key={group} group={group} pages={pages} />
      ))}
    </section>
  );
}

function PageGroup({ group, pages }) {
  const [expanded, setExpanded] = useState(false);
  const waiting = group === "waiting";
  return (
    <>
      {!waiting && (
        <Button
          size="sm"
          variant="ghost"
          fullWidth
          className="panel-pages-toggle"
          aria-expanded={expanded}
          onPress={() => setExpanded((open) => !open)}
        >
          <span>
            {statusLabels[group]} · {pages.length} 页
          </span>
          <span className="popup-hint">{expanded ? "收起" : "展开"}</span>
        </Button>
      )}
      {(waiting || expanded) && (
        <ul>
          {pages.map((row) => {
            const group = pageGroup(row),
              job = jobLabel(row);
            return (
              <li key={row.tabId}>
                <button
                  type="button"
                  className="panel-page"
                  title={[job.title, job.company].filter(Boolean).join(" · ")}
                  onClick={() => void focus(row)}
                >
                  <span className="panel-page-title">
                    {job.title}
                    {job.company && (
                      <span className="popup-hint"> · {job.company}</span>
                    )}
                  </span>
                  <span className="panel-page-meta">
                    <Chip size="sm" variant="soft" color={statusColors[group]}>
                      {statusLabels[group]}
                    </Chip>
                    <span className="popup-hint">{row.status?.text || ""}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
