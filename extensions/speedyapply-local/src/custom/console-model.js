import { pendingReviewItem } from "./completion-issues.js";
// Ordering and progress for the answer console. Pure functions over the
// worker's tab snapshot; the page documents stay the only source of answers.
import { statusGroup, statusLabels, waitingGroups } from "./status-catalog.js";

// A page with answers to confirm here leads the "needs you" group.
export const hasReview = (row) => !!(row.review?.data || row.reviewPending);

/** @returns {"error"|"attention"|"ready"|"working"|"submitted"|"idle"} */
export function pageGroup(row) {
  return hasReview(row) ? "attention" : statusGroup(row.status?.phase || "");
}

export const groupLabels = statusLabels;
const rank = {
  error: 1,
  attention: 2,
  ready: 3,
  working: 4,
  idle: 5,
  submitted: 6,
};
const pageRank = (row) => (hasReview(row) ? 0 : rank[pageGroup(row)]);

export function orderPages(rows) {
  return [...rows].sort(
    (a, b) =>
      pageRank(a) - pageRank(b) || a.windowId - b.windowId || a.index - b.index,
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
  const counts = {
    pages: 0,
    questions: 0,
    error: 0,
    attention: 0,
    ready: 0,
    submitted: 0,
    working: 0,
    total: rows.length,
  };
  for (const row of rows) {
    const group = pageGroup(row);
    if (hasReview(row)) {
      counts.pages++;
      counts.questions += pendingItems(row).length;
    } else if (group in counts) counts[group]++;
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

// After a refresh keep the person on the same page when it still needs
// them; otherwise move to the first page that does.
export function choosePage(rows, selected) {
  const ordered = orderPages(rows);
  const current = ordered.find((row) => row.tabId === selected);
  if (current && waitingGroups.includes(pageGroup(current)))
    return current.tabId;
  const next = ordered.find(hasReview);
  return next?.tabId ?? current?.tabId ?? ordered[0]?.tabId ?? null;
}
