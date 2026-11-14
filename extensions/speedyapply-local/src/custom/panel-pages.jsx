import React from "react";
import { Chip } from "@heroui/react";
import { jobLabel, orderPages, pageGroup } from "./console-model.js";
import { statusColors, statusLabels } from "./status-catalog.js";

async function focus(row) {
  await chrome.windows.update(row.windowId, { focused: true }).catch(() => {});
  await chrome.tabs.update(row.tabId, { active: true }).catch(() => {});
}

// Other open applications, most urgent first; a click brings that tab
// forward. The answer console remains the place to work through all of them.
export function OtherPages({ rows, current }) {
  const others = orderPages(rows.filter((row) => row.tabId !== current));
  if (!others.length) return null;
  const shown = others.slice(0, 6);
  return (
    <section className="panel-pages" aria-label="其他投递页">
      <p className="panel-group-title">其他投递页 · {others.length}</p>
      <ul>
        {shown.map((row) => {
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
      {others.length > shown.length && (
        <p className="popup-hint">
          另有 {others.length - shown.length} 页，打开答题台查看全部
        </p>
      )}
    </section>
  );
}
