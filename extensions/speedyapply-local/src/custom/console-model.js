import {
  pendingReviewItem,
  completionIssueLabel,
} from "./completion-issues.js";
// Ordering and progress for the answer console. Pure functions over the
// worker's tab snapshot; the page documents stay the only source of answers.
import { statusGroup, statusLabels } from "./status-catalog.js";

export const hasReview = (row) => !!(row.review?.data || row.reviewPending);

// The queue orders human attention only. Keep the actual page status for controls.
export function pageGroup(row) {
  const status = statusGroup(row.status?.phase || "");
  return status !== "submitted" && hasReview(row) ? "attention" : status;
}

export const groupLabels = statusLabels;
export const queueLabels = {
  quick: "快速处理",
  working: "处理中",
  agent: "AI 接管中",
  check: "需要排查",
  deferred: "已搁置",
  idle: "未开始",
  submitted: "已提交",
};
const priority = Object.keys(queueLabels);
const checkPhases = new Set([
  "unsupported-fields",
  "review-unconfirmed",
  "form-error",
  "page-save-unconfirmed",
  "resume-save-unconfirmed",
  "submission-unconfirmed",
  "job-unavailable",
  "entry-unavailable",
  "entry-opened",
  "profile-unavailable",
  "sign-in-failed",
  "sign-in-denied",
  "sign-in-attempted",
  "registration-attempted",
  "mail-query-error",
  "mail-error",
  "mail-auth",
  "mail-timeout",
  "mail-binding",
  "mail-account",
]);

// The sidebar reads status-only snapshots. Never copy review text or answers into them.
export function issueHint(blockers) {
  const issue =
    Array.isArray(blockers) &&
    blockers.find(
      (item) =>
        [
          "unsupported_control",
          "control_failure",
          "not_committed",
          "value_lost",
          "page_unconfirmed",
          "write_error",
          "readiness_timeout",
        ].includes(item?.why) ||
        ["unconfirmed", "unreadable"].includes(item?.reason),
    );
  return issue ? completionIssueLabel(issue) || "控件需要检查" : "";
}

export function reviewSummary(data) {
  return {
    count: data.items.filter(pendingReviewItem).length,
    issue: issueHint(data.blockers),
  };
}

export function queueGroup(row) {
  const group = pageGroup(row);
  if (group === "submitted") return group;
  // Ownership is independent of autofill progress and the person's deferred flag.
  if (row.operator === "agent" || row.operator === "page-tool") return "agent";
  if (row.deferred) return "deferred";
  if (group === "idle" || group === "working") return group;
  if (
    group === "error" ||
    statusGroup(row.status?.phase) === "error" ||
    checkPhases.has(row.status?.phase) ||
    row.issue ||
    issueHint(row.review?.data?.blockers)
  )
    return "check";
  return "quick";
}

function quickRank(row) {
  if (hasReview(row)) return 2 + (row.pendingCount ?? pendingItems(row).length);
  if (row.status?.phase === "ready-submit") return 0;
  return pageGroup(row) === "ready" ? 1 : 100;
}

export function orderPages(rows) {
  return [...rows].sort((a, b) => {
    const left = queueGroup(a),
      right = queueGroup(b);
    return (
      priority.indexOf(left) - priority.indexOf(right) ||
      (left === "quick" ? quickRank(a) - quickRank(b) : 0) ||
      a.windowId - b.windowId ||
      a.index - b.index
    );
  });
}

export function nextQuickPage(rows, current) {
  return orderPages(rows).find(
    (row) => row.tabId !== current && queueGroup(row) === "quick",
  );
}

export const reviewItems = (row) => row?.review?.data?.items || [];
// A pending row the person can act on here: it has an editor, or it is a
// draft summary that only needs reading before confirmation.
export const pendingItems = (row) => reviewItems(row).filter(pendingReviewItem);
export const answerable = (item) => !!item?.editor && !item.editor.disabled;

// The next question to show after `currentId`: the first pending editable
// item after it, wrapping once; null when every question is settled.
export function nextQuestion(row, currentId) {
  const items = pendingItems(row);
  const at = items.findIndex((item) => item.id === currentId);
  if (at < 0) return items[0] || null;
  return [...items.slice(at + 1), ...items.slice(0, at)][0] || null;
}

export function consoleSummary(rows) {
  const counts = { quick: 0, check: 0, questions: 0 };
  for (const row of rows) {
    const group = queueGroup(row);
    if (group === "check") counts.check++;
    if (group === "quick") {
      counts.quick++;
      counts.questions += row.pendingCount ?? pendingItems(row).length;
    }
  }
  return counts;
}

// Keys 1-9 then 0 choose the first ten visible options.
export const optionKey = (index) =>
  index < 9 ? String(index + 1) : index === 9 ? "0" : "";
export const keyIndex = (key) =>
  /^[1-9]$/.test(key) ? Number(key) - 1 : key === "0" ? 9 : -1;

export function pageHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
// A short name for a page: the posting's own title, else the tab title
// without a generic "Job Application for … at Employer" wrapper.
export function jobLabel(row) {
  let title = String(row.jobTitle || "").trim(),
    company = String(row.company || "").trim();
  if (!title) {
    // Only the unambiguous wrapper is removed; "A · B" and "A | B" order
    // differs between sites, so those titles stay whole.
    title = String(row.title || "")
      .replace(/^(?:job\s+)?application\s+for\s+|^apply\s+(?:for|to)\s+/i, "")
      .trim();
    const at = title.match(/^(.+)\s+(?:at|@)\s+(.+)$/i);
    if (at) {
      title = at[1];
      company ||= at[2];
    }
  }
  return { title: title || pageHost(row.url) || "投递页面", company };
}
export const pageTitle = (row) => jobLabel(row).title;

// Filter long option lists by every typed word, case-insensitively.
export function filterOptions(options, query) {
  const words = String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return options;
  return options.filter((option) => {
    const label = String(option.label).toLowerCase();
    return words.every((word) => label.includes(word));
  });
}
