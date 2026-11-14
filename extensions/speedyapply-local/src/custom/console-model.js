// Ordering and progress for the answer console. Pure functions over the
// worker's tab snapshot; the page documents stay the only source of answers.
import { statusGroup, statusLabels } from "./status-catalog.js";
import { outsideIssues, issueQuestion } from "./completion-issues.js";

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
export const pendingItems = (row) =>
  reviewItems(row).filter((item) => item.reviewState === "pending");
export const answerable = (item) => !!item?.editor && !item.editor.disabled;
// Drafts of the final checklist are read on the page's confirmation, not
// answered one by one.
export const isSummary = (item) =>
  String(item?.id || "").startsWith("summary-");
// Questions answered here: pending, with an editor.
export const answerItems = (row) =>
  pendingItems(row).filter((item) => item.editor && !isSummary(item));
export const draftItems = (row) => pendingItems(row).filter(isSummary);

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
      counts.questions += answerItems(row).length;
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

// A confirmation whose next step submits the application. It answers only a
// pointer click, never Enter or a key press on its button.
export const isSubmit = (row) =>
  row?.review?.data?.action === "submit" ||
  row?.status?.phase === "ready-submit";

// For a short time after an item or a confirmation becomes current, digits and
// Enter are ignored, so a key meant for the previous item cannot act on it.
export const ARM_MS = 600;
export const isArmed = (since, now, delay = ARM_MS) =>
  !Number.isFinite(since) || now - since >= delay;

// ---------------------------------------------------------------------------
// The queue. One thing at a time, grouped by page: the page's questions, then
// what only the website can settle, then its one confirmation. Pages keep the
// order in which the console first saw them; the console's own memory (first
// seen order, deferrals) is local and never reaches a page.

/**
 * @typedef {{order:number[], seen:Record<string,string[]>, deferred:Record<string,number>, deferredPages:number[], profiles:Record<string,string>, seq:number}} QueueMemory
 */
/** @returns {QueueMemory} */
export const createQueueMemory = () => ({
  order: [],
  seen: {},
  deferred: {},
  deferredPages: [],
  profiles: {},
  seq: 0,
});
const reviewKey = (row) => `${row.tabId}:${row.review?.id}`;

/** Remember first-seen pages, questions and Profiles. @returns {QueueMemory} */
export function observeRows(memory, rows) {
  const next = {
    ...memory,
    order: [...memory.order],
    seen: { ...memory.seen },
    profiles: { ...memory.profiles },
  };
  let changed = false;
  for (const row of orderPages(rows)) {
    if (!next.order.includes(row.tabId)) {
      next.order.push(row.tabId);
      next.profiles[row.tabId] = String(row.profileId || "");
      changed = true;
    }
    if (!row.review?.data) continue;
    const key = reviewKey(row);
    // Only the current review of a tab keeps its numbering.
    for (const old of Object.keys(next.seen))
      if (old.startsWith(row.tabId + ":") && old !== key) {
        delete next.seen[old];
        changed = true;
      }
    const seen = next.seen[key] || [];
    const added = answerItems(row)
      .map((item) => item.id)
      .filter((id) => !seen.includes(id));
    if (added.length) {
      next.seen[key] = [...seen, ...added];
      changed = true;
    }
  }
  return changed ? next : memory;
}

/** Forget closed tabs. @returns {QueueMemory} */
export function forgetTabs(memory, tabIds = []) {
  const gone = tabIds.filter((id) => memory.order.includes(id));
  if (!gone.length) return memory;
  const keep = (key) => !gone.some((id) => key.startsWith(id + ":"));
  const pick = (record) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => keep(key)));
  return {
    ...memory,
    order: memory.order.filter((id) => !gone.includes(id)),
    seen: pick(memory.seen),
    deferred: Object.fromEntries(
      Object.entries(memory.deferred).filter(([key]) =>
        keep(key.split(":").slice(1).join(":")),
      ),
    ),
    deferredPages: memory.deferredPages.filter((id) => !gone.includes(id)),
    profiles: Object.fromEntries(
      Object.entries(memory.profiles).filter(
        ([id]) => !gone.includes(Number(id)),
      ),
    ),
  };
}

// 稍后处理: a question moves behind the rest of its page; anything the website
// must settle moves its whole page behind the other pages.
/** @returns {QueueMemory} */
export function deferItem(memory, item) {
  if (item.kind === "answer")
    return {
      ...memory,
      seq: memory.seq + 1,
      deferred: { ...memory.deferred, [item.key]: memory.seq + 1 },
    };
  return {
    ...memory,
    deferredPages: [
      ...memory.deferredPages.filter((id) => id !== item.tabId),
      item.tabId,
    ],
  };
}

/** The items one page contributes to the queue, in order. */
export function pageItems(row, memory = createQueueMemory()) {
  const job = jobLabel(row);
  const base = {
    tabId: row.tabId,
    company: job.company,
    title: job.title,
    profileName: String(row.profileName || ""),
    profileId: String(row.profileId || ""),
  };
  const data = row.review?.data;
  if (!data) {
    // Without a review, a page that waits for the person (sign-in,
    // verification, a paused or stopped run, a filled page to check) is one
    // thing to do on the website.
    if (
      row.reviewPending ||
      !["attention", "ready", "error"].includes(pageGroup(row))
    )
      return [];
    const phase = row.status?.phase || "";
    return [
      {
        ...base,
        kind: "status",
        key: `status:${row.tabId}:${phase}`,
        phase,
        text: row.status?.text || "",
      },
    ];
  }
  const reviewId = row.review.id,
    items = reviewItems(row),
    seen = memory.seen[reviewKey(row)] || [];
  const answers = answerItems(row);
  const numbered = [
    ...seen,
    ...answers.map((item) => item.id).filter((id) => !seen.includes(id)),
  ];
  const position = (item) => numbered.indexOf(item.id);
  const asAnswer = (item) => ({
    ...base,
    kind: "answer",
    key: `answer:${row.tabId}:${reviewId}:${item.id}`,
    reviewId,
    itemId: item.id,
    n: position(item) + 1,
    m: numbered.length,
  });
  const ordered = [...answers]
    .sort((a, b) => position(a) - position(b))
    .map(asAnswer);
  const now = ordered.filter((item) => !memory.deferred[item.key]);
  const later = ordered
    .filter((item) => memory.deferred[item.key])
    .sort((a, b) => memory.deferred[a.key] - memory.deferred[b.key]);
  const web = [
    ...outsideIssues(data.blockers, items).map((issue) => ({
      ...base,
      kind: "web",
      key: `web:${row.tabId}:${reviewId}:field:${issue.fieldId}`,
      reviewId,
      fieldId: issue.fieldId,
      text: issueQuestion(issue),
      reason: issue.reason,
    })),
    ...pendingItems(row)
      .filter((item) => !item.editor && !isSummary(item))
      .map((item) => ({
        ...base,
        kind: "web",
        key: `web:${row.tabId}:${reviewId}:item:${item.id}`,
        reviewId,
        itemId: item.id,
        text: item.question,
        reason: "",
      })),
  ];
  const open = [...now, ...web, ...later];
  return [
    ...open,
    {
      ...base,
      kind: "confirm",
      key: `confirm:${row.tabId}:${reviewId}`,
      reviewId,
      action: data.action || "",
      submit: isSubmit(row),
      open: open.map((item) => item.key),
      // Questions the person put off with 稍后处理; Enter does not lead back
      // to them from the confirmation.
      deferred: later.map((item) => item.key),
      drafts: draftItems(row).map((item) => item.id),
    },
  ];
}

/** Every open page's items: pages in first-seen order, deferred pages last. */
export function buildQueue(rows, memory = createQueueMemory()) {
  const byTab = new Map(rows.map((row) => [row.tabId, row]));
  const known = memory.order.filter((id) => byTab.has(id));
  const fresh = orderPages(rows)
    .map((row) => row.tabId)
    .filter((id) => !known.includes(id));
  const pages = [...known, ...fresh];
  const deferred = memory.deferredPages.filter((id) => pages.includes(id));
  return [...pages.filter((id) => !deferred.includes(id)), ...deferred].flatMap(
    (id) => pageItems(byTab.get(id), memory),
  );
}

// The item after `key` once it is done or skipped. `before` is the queue as
// the person last saw it: what came after the item there, or what is new, on
// the same page first, then later pages, then from the top. With leavePage the
// rest of that page is skipped (a confirmed or deferred page).
export function nextItem(queue, before, key, { leavePage = false } = {}) {
  const at = before.findIndex((item) => item.key === key);
  const tabId = (before[at] || queue.find((item) => item.key === key))?.tabId;
  const passed = new Set(before.slice(0, at + 1).map((item) => item.key));
  passed.add(key);
  const open = queue.filter((item) => !passed.has(item.key));
  const pages = [...new Set(before.map((item) => item.tabId))];
  const page = pages.indexOf(tabId);
  const later = (item) => {
    const index = pages.indexOf(item.tabId);
    return index < 0 || index > page;
  };
  return (
    (!leavePage && open.find((item) => item.tabId === tabId)) ||
    open.find((item) => item.tabId !== tabId && later(item)) ||
    open.find((item) => item.tabId !== tabId) ||
    open[0] ||
    queue.find((item) => item.key !== key && item.tabId !== tabId) ||
    queue.find((item) => item.key !== key) ||
    null
  );
}

// What the person saw of an item, to tell when it changes under them.
export function snapshotItem(item, row) {
  const entry = reviewItems(row).find((value) => value.id === item.itemId);
  return {
    key: item.key,
    kind: item.kind,
    tabId: item.tabId,
    reviewId: item.reviewId || "",
    itemId: item.itemId || "",
    version: entry?.editor?.version ?? null,
    value: JSON.stringify(entry?.editor?.value ?? null),
    source: entry?.source || "",
    open: item.open || [],
    submit: !!item.submit,
  };
}

// Why the current item no longer is what the person saw, or null. `live` is
// the item in the current queue (absent when it is gone); `row` its page.
export function itemChange(seen, live, row) {
  if (!live) {
    if (!row) return { gone: true, text: "页面已关闭" };
    if (seen.kind === "status")
      return {
        gone: true,
        text: hasReview(row)
          ? "这一页有题目要你回答"
          : row.status?.text
            ? `这一页的状态已变化：${row.status.text}`
            : "这一页的状态已变化",
      };
    if (!row.review?.data)
      return { gone: true, text: "这一页已不需要在这里处理" };
    if (row.review.id !== seen.reviewId)
      return { gone: true, text: "这一页的题目已更新" };
    if (seen.kind === "answer") {
      const entry = reviewItems(row).find((item) => item.id === seen.itemId);
      return {
        gone: true,
        text: entry ? "这道题已在网页上处理好" : "这道题已不在网页上",
      };
    }
    return { gone: true, text: "这一项已在网页上处理好" };
  }
  if (live.kind === "confirm") {
    const added = live.open.filter((key) => !seen.open.includes(key)).length;
    if (added)
      return { gone: false, toPage: true, text: `网页新出现 ${added} 道题` };
    if (live.submit && !seen.submit)
      return {
        gone: false,
        text: "下一步会提交申请，请核对后用鼠标点击确认",
      };
    return null;
  }
  if (live.kind === "answer") {
    const now = snapshotItem(live, row);
    if (now.source === "已手动修改" && seen.source !== "已手动修改")
      return { gone: false, text: "你已在网页修改这道题，请核对网页当前答案" };
    if (now.version !== seen.version || now.value !== seen.value)
      return { gone: false, text: "这道题在网页上已变化，请按当前内容作答" };
  }
  return null;
}

// The page list shows progress only.
/** @returns {{kind:string, text:string}|null} */
export function pageProgress(row) {
  if (row.review?.data) {
    const answers = answerItems(row).length;
    if (answers) return { kind: "answer", text: `待答 ${answers} 题` };
    return pageItems(row).some((item) => item.kind === "web")
      ? { kind: "web", text: "要去网页" }
      : { kind: "confirm", text: "待确认" };
  }
  if (row.reviewPending) return { kind: "working", text: "处理中" };
  const phase = row.status?.phase || "";
  if (phase === "submission-unconfirmed")
    return { kind: "unconfirmed", text: "提交未确认" };
  const group = statusGroup(phase);
  if (group === "submitted") return { kind: "submitted", text: "已提交" };
  if (group === "error") return { kind: "error", text: "出错" };
  if (group === "working") return { kind: "working", text: "处理中" };
  if (group === "attention" || group === "ready")
    return { kind: "web", text: "要去网页" };
  return null;
}
export const progressColors = Object.freeze({
  answer: "warning",
  web: "warning",
  confirm: "accent",
  working: "default",
  error: "danger",
  unconfirmed: "warning",
  submitted: "success",
});

// The console prepares answers by itself only for a page stopped because
// required answers are missing: a started run the person operates, with the
// Profile it was first seen with and not one they picked by hand. A paused,
// taken-over, stopped or re-bound page never starts by itself. Each status
// occurrence is prepared at most once.
export function shouldPrepare(row, firstProfileId) {
  return (
    !hasReview(row) &&
    row.status?.phase === "complete-required" &&
    row.status.canFill === true &&
    row.status.run === "started" &&
    // The page itself remembers that the person took it over (a stopped
    // review, a field they edited); its later validation phases keep that.
    row.status.manual !== true &&
    // A Profile the person picked by hand in the side panel re-bound the page.
    row.profileSource !== "manual" &&
    row.operator === "person" &&
    !!row.profileId &&
    row.profileId === firstProfileId
  );
}
export const preparationKey = (row) =>
  `${row.tabId}:${row.status?.id || ""}:${row.status?.phase || ""}:${row.url}`;
