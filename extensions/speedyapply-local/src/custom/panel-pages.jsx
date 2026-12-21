import React, { useState } from "react";
import { Button, Chip } from "@heroui/react";
import {
  jobLabel,
  orderPages,
  pageGroup,
  queueGroup,
  queueLabels,
} from "./console-model.js";

import { statusColors, statusLabels } from "./status-catalog.js";

export async function focusPage(row) {
  await chrome.windows.update(row.windowId, { focused: true }).catch(() => {});
  await chrome.tabs.update(row.tabId, { active: true }).catch(() => {});
}

export function DeferButton({ row, onDeferred, disabled = false }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!row?.queueId || ["idle", "submitted", "agent"].includes(queueGroup(row)))
    return null;
  const label = row.deferred ? "取消搁置" : "搁置并跳到下一个";
  async function toggle() {
    setSaving(true);
    setError("");
    try {
      const deferred = !row.deferred;
      const result = await chrome.runtime.sendMessage({
        type: "jobs:console-defer",
        tabId: row.tabId,
        queueId: row.queueId,
        deferred,
      });
      if (!result?.data?.ok) throw Error(result?.error || "未能更新队列");
      if (deferred) onDeferred(result.data.next);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="tertiary"
        aria-label={label}
        isDisabled={disabled || saving}
        onPress={() => void toggle()}
        aria-description="仅调整队列，不暂停自动投递"
      >
        {label}
      </Button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function QueueGroups({ rows, children }) {
  const groups = Object.groupBy(orderPages(rows), queueGroup);
  return Object.entries(groups).map(([group, pages]) => (
    <PageGroup key={group} group={group} pages={pages}>
      {children}
    </PageGroup>
  ));
}

function PageGroup({ group, pages, children }) {
  const [expanded, setExpanded] = useState(group === "quick");
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        fullWidth
        className="panel-pages-toggle"
        aria-expanded={expanded}
        onPress={() => setExpanded(!expanded)}
      >
        <span>
          {queueLabels[group]} · {pages.length} 页
        </span>
        <span className="popup-hint">{expanded ? "收起" : "展开"}</span>
      </Button>
      {expanded && pages.map(children)}
    </>
  );
}

export function OtherPages({ rows, current }) {
  const others = rows.filter((row) => row.tabId !== current);
  if (current == null || !others.length) return null;
  return (
    <section className="panel-pages" aria-label="其他投递页">
      <p className="panel-group-title">其他投递页</p>
      <QueueGroups rows={others}>
        {(row) => {
          const group = pageGroup(row),
            job = jobLabel(row);
          return (
            <button
              key={row.tabId}
              type="button"
              className="panel-page"
              title={[job.title, job.company].filter(Boolean).join(" · ")}
              onClick={() => void focusPage(row)}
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
                <span className="popup-hint">
                  {row.issue || row.status?.text || ""}
                </span>
              </span>
            </button>
          );
        }}
      </QueueGroups>
    </section>
  );
}
