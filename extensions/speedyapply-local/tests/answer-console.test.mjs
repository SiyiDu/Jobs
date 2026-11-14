import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { readModule } from "./helpers/module-source.mjs";
import { nativePackage } from "./helpers/native-package.mjs";
import {
  ARM_MS,
  buildQueue,
  consoleSummary,
  createQueueMemory,
  deferItem,
  filterOptions,
  forgetTabs,
  isArmed,
  isSubmit,
  itemChange,
  jobLabel,
  keyIndex,
  nextItem,
  observeRows,
  optionKey,
  orderPages,
  pageGroup,
  pageItems,
  pageProgress,
  preparationKey,
  shouldPrepare,
  snapshotItem,
} from "../src/custom/console-model.js";
import { createConsoleController } from "../src/custom/console-controller.js";
import { statusGroup } from "../src/custom/status-catalog.js";
import { JobsBrand } from "../src/custom/brand.js";

const editor = (extra = {}) => ({
  kind: "buttons",
  options: [
    { value: "Yes", label: "Yes" },
    { value: "No", label: "No" },
  ],
  value: null,
  version: 1,
  valid: false,
  disabled: false,
  ...extra,
});
const reviewRow = (tabId, items, extra = {}) => ({
  tabId,
  windowId: 1,
  index: tabId,
  url: "https://fixture.test/" + tabId,
  status: { id: "s" + tabId, text: "等待审核", phase: "ai-review" },
  reviewPending: true,
  review: { id: "r" + tabId, documentId: "d" + tabId, data: { items } },
  ...extra,
});
const statusRow = (tabId, phase) => ({
  tabId,
  windowId: 1,
  index: tabId,
  url: "https://fixture.test/" + tabId,
  status: { id: "s" + tabId, text: phase, phase, canFill: true },
  review: null,
  reviewPending: false,
});

test("pages are grouped by what the person must do and ordered by urgency", () => {
  const rows = [
    statusRow(1, "confirmed"),
    statusRow(2, "in-progress"),
    statusRow(3, "complete-required"),
    reviewRow(4, [{ id: "0", reviewState: "pending", editor: editor() }]),
    statusRow(5, "page-complete"),
    statusRow(6, "stopped-user_input"),
    statusRow(7, "idle"),
    { ...statusRow(8, "ai-review"), reviewPending: true },
  ];
  assert.deepEqual(rows.map(pageGroup), [
    "submitted",
    "working",
    "attention",
    "attention",
    "ready",
    "attention",
    "idle",
    "attention",
  ]);
  assert.deepEqual(
    orderPages(rows).map((row) => row.tabId),
    [4, 8, 3, 6, 5, 2, 7, 1],
  );
  assert.deepEqual(consoleSummary(rows), {
    pages: 2,
    questions: 1,
    error: 0,
    attention: 2,
    ready: 1,
    submitted: 1,
    working: 1,
    total: 8,
  });
});

test("submission outcomes and progress reports keep their own group", () => {
  const groups = Object.fromEntries(
    [
      "submitting",
      "checking",
      "uploading-resume",
      "submission-error",
      "submission-unconfirmed",
      "resume-upload-failed",
      "message",
      "applied-synced",
      "autofill-off",
    ].map((phase) => [phase, pageGroup(statusRow(1, phase))]),
  );
  assert.deepEqual(groups, {
    submitting: "working",
    checking: "working",
    "uploading-resume": "working",
    "submission-error": "error",
    "submission-unconfirmed": "attention",
    "resume-upload-failed": "error",
    message: "attention",
    "applied-synced": "submitted",
    "autofill-off": "idle",
  });
});

const pageRow = (tabId, items, data = {}, extra = {}) => ({
  ...reviewRow(tabId, items),
  review: {
    id: "r" + tabId,
    documentId: "d" + tabId,
    data: { items, canConfirm: true, ...data },
  },
  company: "Company " + tabId,
  jobTitle: "Role " + tabId,
  profileName: "Synthetic",
  profileId: "p1",
  operator: "person",
  ...extra,
});
const ask = (id, extra = {}) => ({
  id,
  fieldId: "f" + id,
  question: "Question " + id,
  answer: "",
  reviewState: "pending",
  editor: editor(),
  ...extra,
});
const keys = (queue) => queue.map((item) => item.key);

test("the queue groups each page: its questions, then the website's items, then one confirmation", () => {
  const first = pageRow(
    1,
    [
      ask("0"),
      ask("1", { editor: undefined }),
      ask("summary-0", { editor: undefined }),
      ask("2"),
      ask("3", { reviewState: "ready" }),
    ],
    {
      blockers: [
        { fieldId: "f9", question: "Upload a file", reason: "required-empty" },
      ],
    },
  );
  const rows = [
    first,
    statusRow(2, "complete-required"),
    statusRow(3, "in-progress"),
    statusRow(4, "idle"),
    statusRow(5, "submission-error"),
  ];
  let memory = observeRows(createQueueMemory(), rows);
  const queue = buildQueue(rows, memory);
  assert.deepEqual(keys(queue), [
    "answer:1:r1:0",
    "answer:1:r1:2",
    "web:1:r1:field:f9",
    "web:1:r1:item:1",
    "confirm:1:r1",
    "status:5:submission-error",
    "status:2:complete-required",
  ]);
  assert.deepEqual(
    queue.slice(0, 2).map((item) => [item.n, item.m]),
    [
      [1, 2],
      [2, 2],
    ],
  );
  const confirm = queue[4];
  assert.equal(confirm.open.length, 4);
  assert.deepEqual(confirm.drafts, ["summary-0"]);
  assert.equal(confirm.company, "Company 1");
  assert.equal(confirm.title, "Role 1");
  assert.equal(confirm.profileName, "Synthetic");

  // A conditional question joins the end of its page; numbering stays, and a
  // page seen later stays behind the pages seen first.
  const grown = pageRow(
    1,
    [ask("0"), ask("4"), ask("2"), ask("1", { editor: undefined })],
    { blockers: first.review.data.blockers },
  );
  const later = rows.slice(1).concat(pageRow(6, [ask("0")]));
  memory = observeRows(memory, [grown, ...later]);
  const next = buildQueue([grown, ...later], memory);
  assert.deepEqual(keys(next).slice(0, 3), [
    "answer:1:r1:0",
    "answer:1:r1:2",
    "answer:1:r1:4",
  ]);
  assert.deepEqual(
    next.slice(0, 3).map((item) => `${item.n}/${item.m}`),
    ["1/3", "2/3", "3/3"],
  );
  assert.deepEqual(
    [...new Set(next.map((item) => item.tabId))],
    [1, 5, 2, 6],
    "first-seen page order",
  );
  assert.equal(next.filter((item) => item.kind === "confirm").at(-1).tabId, 6);
  assert.strictEqual(observeRows(memory, [grown, ...later]), memory);
});

test("稍后处理 moves a question behind its page and a website item's page behind the others", () => {
  const rows = [
    pageRow(1, [ask("0"), ask("1"), ask("2", { editor: undefined })]),
    pageRow(2, [ask("0")]),
  ];
  let memory = observeRows(createQueueMemory(), rows);
  const queue = buildQueue(rows, memory);
  memory = deferItem(memory, queue[0]);
  assert.deepEqual(keys(buildQueue(rows, memory)).slice(0, 4), [
    "answer:1:r1:1",
    "web:1:r1:item:2",
    "answer:1:r1:0",
    "confirm:1:r1",
  ]);
  memory = deferItem(
    memory,
    queue.find((item) => item.kind === "web"),
  );
  assert.deepEqual(
    [...new Set(buildQueue(rows, memory).map((item) => item.tabId))],
    [2, 1],
  );
  const forgotten = forgetTabs(memory, [1]);
  assert.deepEqual(forgotten.order, [2]);
  assert.deepEqual(forgotten.deferredPages, []);
  assert.deepEqual(Object.keys(forgotten.deferred), []);
  assert.deepEqual(Object.keys(forgotten.seen), ["2:r2"]);
});

test("the next item follows the person's own completion: same page first, then later pages", () => {
  const rows = [
    pageRow(1, [ask("0"), ask("1")]),
    pageRow(2, [ask("0")]),
    statusRow(3, "complete-required"),
  ];
  const memory = observeRows(createQueueMemory(), rows);
  const before = buildQueue(rows, memory);
  assert.equal(nextItem(before, before, "answer:1:r1:0").key, "answer:1:r1:1");
  // After the last answer the page's confirmation is next, never skipped.
  const answered = [
    pageRow(1, [ask("0", { reviewState: "ready" }), ask("1")]),
    ...rows.slice(1),
  ];
  const after = buildQueue(answered, memory);
  assert.equal(nextItem(after, before, "answer:1:r1:1").key, "confirm:1:r1");
  // A confirmed page hands over to the next page, not back to its own items.
  assert.equal(
    nextItem(before, before, "confirm:1:r1", { leavePage: true }).key,
    "answer:2:r2:0",
  );
  assert.equal(
    nextItem(before, before, "status:3:complete-required").key,
    "answer:1:r1:0",
    "the end wraps to what is still open",
  );
  assert.equal(nextItem([], before, "answer:1:r1:0"), null);
});

test("a change under the person is reported instead of followed", () => {
  const row = pageRow(1, [ask("0"), ask("1")]);
  const memory = observeRows(createQueueMemory(), [row]);
  const [first, , confirm] = buildQueue([row], memory);
  const seen = snapshotItem(first, row);
  const live = (next) => buildQueue([next], memory)[0];
  assert.equal(itemChange(seen, first, row), null);
  const bumped = pageRow(1, [ask("0", { editor: editor({ version: 2 }) })]);
  assert.match(itemChange(seen, live(bumped), bumped).text, /已变化/);
  const manual = pageRow(1, [ask("0", { source: "已手动修改" })]);
  assert.match(itemChange(seen, live(manual), manual).text, /你已在网页修改/);
  const settled = pageRow(1, [ask("0", { reviewState: "ready" }), ask("1")]);
  assert.deepEqual(itemChange(seen, null, settled), {
    gone: true,
    text: "这道题已在网页上处理好",
  });
  assert.match(
    itemChange(seen, null, pageRow(1, [ask("1")])).text,
    /已不在网页上/,
  );
  const replaced = { ...row, review: { ...row.review, id: "r1-next" } };
  assert.match(itemChange(seen, null, replaced).text, /题目已更新/);
  assert.match(
    itemChange(seen, null, statusRow(1, "in-progress")).text,
    /不需要/,
  );
  assert.equal(itemChange(seen, null, null).text, "页面已关闭");
  // A confirmation that gains questions or turns into a submission says so.
  const seenConfirm = snapshotItem(confirm, row);
  const added = pageRow(1, [ask("0"), ask("1"), ask("5")]);
  const addedConfirm = buildQueue([added], observeRows(memory, [added])).at(-1);
  assert.deepEqual(itemChange(seenConfirm, addedConfirm, added), {
    gone: false,
    toPage: true,
    text: "网页新出现 1 道题",
  });
  const submit = pageRow(1, [ask("0"), ask("1")], { action: "submit" });
  assert.match(
    itemChange(seenConfirm, buildQueue([submit], memory).at(-1), submit).text,
    /提交/,
  );
});

test("submission detection and the arming window", () => {
  assert.equal(isSubmit(pageRow(1, [], { action: "submit" })), true);
  assert.equal(isSubmit(statusRow(1, "ready-submit")), true);
  assert.equal(isSubmit(pageRow(1, [], { action: "next" })), false);
  assert.equal(isSubmit(null), false);
  assert.equal(isArmed(1000, 1000 + ARM_MS - 1), false);
  assert.equal(isArmed(1000, 1000 + ARM_MS), true);
  assert.equal(isArmed(undefined, 5), true);
  assert(ARM_MS >= 500 && ARM_MS <= 800);
});

test("the page list shows progress only and hides idle pages", () => {
  const progress = (row) => pageProgress(row)?.text ?? null;
  assert.deepEqual(
    [
      pageRow(1, [ask("0"), ask("1")]),
      pageRow(2, [ask("0", { editor: undefined })]),
      pageRow(3, [ask("summary-0", { editor: undefined })]),
      { ...statusRow(4, "ai-review"), reviewPending: true },
      statusRow(5, "submission-unconfirmed"),
      statusRow(6, "confirmed"),
      statusRow(7, "submission-error"),
      statusRow(8, "in-progress"),
      statusRow(9, "complete-required"),
      statusRow(10, "profile-unavailable"),
      statusRow(11, "idle"),
    ].map(progress),
    [
      "待答 2 题",
      "要去网页",
      "待确认",
      "处理中",
      "提交未确认",
      "已提交",
      "出错",
      "处理中",
      "要去网页",
      "要去网页",
      null,
    ],
  );
});

test("a page waiting for a Profile choice is one website item through the shared status catalog", () => {
  const row = { ...statusRow(1, "choose-profile"), profileId: "" };
  assert.equal(statusGroup("choose-profile"), "attention");
  assert.equal(pageProgress(row)?.text, "要去网页");
  const items = pageItems(row);
  assert.deepEqual(
    items.map((item) => [item.kind, item.phase]),
    [["status", "choose-profile"]],
  );
  assert.equal(shouldPrepare(row, ""), false);
});

test("answers are prepared automatically only for a started page the person runs with its first Profile", () => {
  const row = {
    ...statusRow(1, "complete-required"),
    status: {
      id: "s1",
      phase: "complete-required",
      text: "",
      canFill: true,
      run: "started",
    },
    operator: "person",
    profileId: "p1",
  };
  assert.equal(shouldPrepare(row, "p1"), true);
  const change = (status, extra = {}) => ({
    ...row,
    status: { ...row.status, ...status },
    ...extra,
  });
  for (const phase of [
    "paused",
    "complete-manually",
    "manual-account",
    "stopped-user_input",
    "profile-unavailable",
    "choose-profile",
  ])
    assert.equal(shouldPrepare(change({ phase }), "p1"), false, phase);
  assert.equal(shouldPrepare(change({ run: "paused" }), "p1"), false);
  assert.equal(shouldPrepare(change({ canFill: false }), "p1"), false);
  assert.equal(shouldPrepare(change({}, { operator: "agent" }), "p1"), false);
  assert.equal(shouldPrepare(change({}, { profileId: "p2" }), "p1"), false);
  assert.equal(shouldPrepare(change({}, { profileId: "" }), ""), false);
  // A page the person took over keeps saying so through its later
  // validation phases; a Profile chosen by hand re-bound the page.
  assert.equal(shouldPrepare(change({ manual: true }), "p1"), false);
  assert.equal(
    shouldPrepare(change({}, { profileSource: "manual" }), "p1"),
    false,
  );
  assert.equal(
    shouldPrepare(
      change({}, { review: { id: "r", data: { items: [] } } }),
      "p1",
    ),
    false,
  );
  // The first-seen Profile is remembered; a later rebinding does not count.
  let memory = observeRows(createQueueMemory(), [row]);
  memory = observeRows(memory, [{ ...row, profileId: "p2" }]);
  assert.equal(memory.profiles[1], "p1");
  assert.equal(preparationKey(row), preparationKey({ ...row }));
  assert.notEqual(preparationKey(row), preparationKey(change({ id: "s2" })));
});

test("overlapping refreshes share a read; an event storm cannot start concurrent snapshots", async () => {
  let resolveRead;
  const api = fakeApi(
    () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
  );
  const controller = createConsoleController(api, () => {});
  const first = controller.start();
  const second = controller.refresh();
  assert.equal(api.sent.length, 1);
  resolveRead({ data: { tabs: [] } });
  await Promise.all([first, second]);
  controller.dispose();
});

test("duplicate answer gestures send once and transport errors remain visible", async () => {
  let finish;
  const api = fakeApi(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = createConsoleController(api, () => {});
  const row = reviewRow(4, []),
    payload = { version: 1, value: "No" };
  const first = controller.act(row, "answer", "0", payload);
  const second = controller.act(row, "answer", "0", payload);
  assert.equal(api.sent.length, 1);
  finish({ ok: true });
  await Promise.all([first, second]);
  controller.dispose();
  const broken = createConsoleController(
    fakeApi(() => {
      throw Error("Tab closed");
    }),
    () => {},
  );
  assert.match(
    (await broken.act(row, "answer", "0", payload)).error,
    /Tab closed/,
  );
  broken.dispose();
});

test("option shortcuts and filtering", () => {
  assert.deepEqual([0, 8, 9, 10].map(optionKey), ["1", "9", "0", ""]);
  assert.deepEqual(["1", "9", "0", "a"].map(keyIndex), [0, 8, 9, -1]);
  const options = ["United States", "United Kingdom", "Canada"].map(
    (label) => ({ value: label, label }),
  );
  assert.deepEqual(
    filterOptions(options, "united KING").map((option) => option.label),
    ["United Kingdom"],
  );
  assert.equal(filterOptions(options, "  ").length, 3);
});

function fakeApi(reply) {
  const listeners = { message: [], removed: [], updated: [] };
  const sent = [];
  return {
    sent,
    listeners,
    runtime: {
      id: "jobs",
      sendMessage: async (message) => {
        sent.push(message);
        return reply(message);
      },
      onMessage: {
        addListener: (fn) => listeners.message.push(fn),
        removeListener: (fn) =>
          listeners.message.splice(listeners.message.indexOf(fn), 1),
      },
    },
    tabs: {
      onRemoved: {
        addListener: (fn) => listeners.removed.push(fn),
        removeListener() {},
      },
      onUpdated: {
        addListener: (fn) => listeners.updated.push(fn),
        removeListener() {},
      },
    },
  };
}

test("the controller routes answers to the page document that showed them and refreshes on page announcements", async () => {
  const row = reviewRow(4, []);
  let reads = 0;
  const api = fakeApi((message) => {
    if (message.type === "jobs:console-read") {
      reads++;
      return { data: { tabs: [row] } };
    }
    return { ok: true };
  });
  const views = [];
  const controller = createConsoleController(api, (view) => views.push(view));
  await controller.start();
  assert.equal(views.at(-1).rows[0].tabId, 4);
  await controller.act(row, "answer", "0", { value: "No", version: 1 });
  assert.deepEqual(api.sent.at(-1), {
    type: "jobs:review-action",
    tabId: 4,
    id: "r4",
    documentId: "d4",
    action: "answer",
    itemId: "0",
    payload: { value: "No", version: 1 },
  });
  await controller.focus(row, "0");
  assert.deepEqual(api.sent.at(-1), {
    type: "jobs:console-focus",
    tabId: 4,
    itemId: "0",
    reviewId: "r4",
    documentId: "d4",
  });
  await controller.focus(statusRow(5, "complete-required"));
  assert.deepEqual(api.sent.at(-1), { type: "jobs:console-focus", tabId: 5 });
  assert.match(
    (await controller.act(statusRow(6, "idle"), "confirm")).error,
    /没有待确认/,
  );
  assert.match(
    (await controller.prepare({ ...statusRow(7, "idle"), status: null })).error,
    /不能准备/,
  );
  const before = reads;
  api.listeners.message[0](
    { type: "jobs:panel-changed", tabId: 4 },
    { id: "jobs" },
  );
  api.listeners.message[0]({ type: "jobs:panel-changed" }, { id: "other" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert(reads > before);
  controller.dispose();
  assert.equal(api.listeners.message.length, 0);
});

async function worker({ tabs, session = {}, operator = "person" }) {
  const sent = [],
    focused = [],
    created = [],
    handlers = {};
  const source = await readModule(
    new URL("../src/custom/console-background.js", import.meta.url),
    "utf8",
  );
  const panelState = await readModule(
    new URL("../src/custom/panel-state.js", import.meta.url),
    "utf8",
  );
  const chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: { addListener: (fn) => (handlers.message = fn) },
      sendMessage: async () => {},
    },
    commands: { onCommand: { addListener: (fn) => (handlers.command = fn) } },
    storage: {
      session: {
        get: async (keys) =>
          Object.fromEntries(
            [keys]
              .flat()
              .filter((key) => key in session)
              .map((key) => [key, session[key]]),
          ),
      },
    },
    tabs: {
      query: async () => tabs,
      get: async (id) => tabs.find((tab) => tab.id === id),
      update: async (id, change) => focused.push(["tab", id, change]),
      create: async (value) => {
        created.push(value);
        return { id: 99 };
      },
      sendMessage: async (tabId, message, target) => {
        sent.push([tabId, message, target]);
        if (message.type === "jobs:review-read")
          return { data: { id: message.id, items: [{ id: "0" }] } };
        return { ok: true };
      },
    },
    windows: {
      update: async (id, change) => focused.push(["window", id, change]),
    },
  };
  const context = vm.createContext({
    chrome,
    URL,
    setTimeout,
    clearTimeout,
    readOperator: async () => ({ mode: operator }),
  });
  vm.runInContext(panelState, context);
  vm.runInContext(source, context);
  const message = (value, sender) =>
    new Promise((resolve) => handlers.message(value, sender, resolve));
  return { sent, focused, created, handlers, message, chrome };
}
const plain = (value) => JSON.parse(JSON.stringify(value));
const consoleSender = {
  id: "jobs",
  frameId: 0,
  url: "chrome-extension://jobs/console.html",
  tab: { id: 50, windowId: 1 },
};
const panelSender = { id: "jobs", url: "chrome-extension://jobs/popup.html" };
const pageTab = (id, url) => ({ id, windowId: 1, index: id, url, title: "T" });

test("simultaneous console entry gestures create one console tab", async () => {
  const h = await worker({ tabs: [] });
  await Promise.all(
    Array.from({ length: 3 }, () =>
      h.message({ type: "jobs:console-open" }, panelSender),
    ),
  );
  assert.equal(h.created.length, 1);
});

test("the worker lists only live application records and reads review bodies only for the console", async () => {
  const live = "https://fixture.wd1.myworkdayjobs.com/x/job/A_R1/apply";
  const h = await worker({
    tabs: [
      pageTab(1, live),
      pageTab(2, "https://fixture.test/stale"),
      pageTab(3, "https://fixture.test/none"),
      pageTab(4, "chrome-extension://jobs/console.html"),
    ],
    session: {
      "jobsPanel:1:review": { id: "r1", documentId: "d1", url: live },
      "jobsPanel:1:status": {
        id: "s1",
        url: live,
        text: "等待审核",
        phase: "ai-review",
        run: "started",
      },
      job_1: { title: "Engineer", description: "long", appUrl: live },
      "jobsPanel:2:status": {
        id: "s2",
        url: "https://fixture.test/old",
        text: "x",
      },
    },
  });
  const full = await h.message({ type: "jobs:console-read" }, consoleSender);
  assert.equal(full.data.tabs.length, 1);
  const [row] = full.data.tabs;
  assert.equal(row.tabId, 1);
  assert.equal(row.jobTitle, "Engineer");
  assert.equal(row.status.phase, "ai-review");
  assert.equal(row.status.run, "started");
  assert.equal(row.profileId, "", "no Profile is bound to the fixture tab");
  assert.equal(row.profileName, "");
  assert.equal(row.review.data.id, "r1");
  assert.equal(row.description, undefined, "no posting text leaves the worker");
  assert.deepEqual(plain(h.sent[0][2]), { documentId: "d1" });
  const counts = await h.message({ type: "jobs:console-read" }, panelSender);
  assert.equal(counts.data.tabs[0].review, null);
  assert.equal(counts.data.tabs[0].reviewPending, true);
  assert.equal(h.sent.length, 1, "the side panel count reads no answers");
  for (const sender of [
    { id: "other", frameId: 0, url: "chrome-extension://jobs/console.html" },
    { id: "jobs", frameId: 0, url: live, tab: { id: 1 } },
    { id: "jobs", frameId: 2, url: "chrome-extension://jobs/console.html" },
  ])
    assert((await h.message({ type: "jobs:console-read" }, sender)).error);
});

test("focus brings the existing tab forward and locates only a current review", async () => {
  const live = "https://jobs.lever.co/fixture/abc/apply";
  const h = await worker({
    tabs: [pageTab(7, live)],
    session: {
      "jobsPanel:7:review": { id: "r7", documentId: "d7", url: live },
    },
  });
  const located = await h.message(
    {
      type: "jobs:console-focus",
      tabId: 7,
      itemId: "3",
      reviewId: "r7",
      documentId: "d7",
    },
    consoleSender,
  );
  assert.equal(located.data.located, true);
  assert.deepEqual(plain(h.focused), [
    ["window", 1, { focused: true }],
    ["tab", 7, { active: true }],
  ]);
  assert.deepEqual(plain(h.sent.at(-1)), [
    7,
    { type: "jobs:review-command", id: "r7", action: "locate", itemId: "3" },
    { documentId: "d7" },
  ]);
  const stale = await h.message(
    {
      type: "jobs:console-focus",
      tabId: 7,
      itemId: "3",
      reviewId: "old",
      documentId: "d7",
    },
    consoleSender,
  );
  assert.equal(stale.data.located, false);
  assert.match(stale.data.error, /题目已变化/);
  assert.equal(h.sent.length, 1);
  assert(
    (await h.message({ type: "jobs:console-focus", tabId: 7 }, panelSender))
      .error,
  );
});

test("an unresponsive document times out without hiding the other reviews", async () => {
  const tabs = Array.from({ length: 6 }, (_, i) =>
    pageTab(i + 1, `https://fixture.test/job/${i + 1}`),
  );
  const session = Object.fromEntries(
    tabs.map((tab) => [
      `jobsPanel:${tab.id}:review`,
      { id: `r${tab.id}`, documentId: `d${tab.id}`, url: tab.url },
    ]),
  );
  const h = await worker({ tabs, session });
  let active = 0,
    peak = 0;
  h.chrome.tabs.sendMessage = async (id, message) => {
    active++;
    peak = Math.max(peak, active);
    if (id === 1) return new Promise(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return { data: { id: message.id, items: [] } };
  };
  const result = await h.message({ type: "jobs:console-read" }, consoleSender);
  assert.equal(result.data.tabs.length, 6);
  assert.equal(result.data.tabs.filter((row) => row.review).length, 5);
  assert.equal(
    result.data.tabs.find((row) => row.tabId === 1).reviewPending,
    true,
  );
  assert(peak <= 4);
});

test("the console opens once from the side panel, the website bridge or the keyboard command", async () => {
  const h = await worker({ tabs: [] });
  await h.message({ type: "jobs:console-open" }, panelSender);
  assert.deepEqual(plain(h.created), [
    { url: "chrome-extension://jobs/console.html" },
  ]);
  const site = {
    id: "jobs",
    frameId: 0,
    url: JobsBrand.origin + "/#/jobs",
    tab: { id: 3, windowId: 2 },
  };
  await h.message({ type: "jobs:console-open" }, site);
  assert.deepEqual(plain(h.created.at(-1)), {
    url: "chrome-extension://jobs/console.html",
    windowId: 2,
  });
  assert(
    (
      await h.message(
        { type: "jobs:console-open" },
        { ...site, url: "https://evil.test/" },
      )
    ).error,
  );
  const existing = await worker({
    tabs: [
      { ...pageTab(9, "chrome-extension://jobs/console.html"), windowId: 4 },
    ],
  });
  existing.handlers.command("open-console", { windowId: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(existing.created.length, 0);
  assert.deepEqual(plain(existing.focused), [
    ["window", 4, { focused: true }],
    ["tab", 9, { active: true }],
  ]);
});

test("the package ships the console page and its keyboard command", async () => {
  const result = await nativePackage();
  const manifest = JSON.parse(
    await fs.readFile(result.stage + "/manifest.json", "utf8"),
  );
  assert.equal(
    manifest.commands["open-console"].suggested_key.default,
    "Alt+Shift+J",
  );
  for (const file of ["console.html", "custom/console.js", "custom/popup.css"])
    await fs.access(result.stage + "/" + file);
});

test("page names prefer the posting title and unwrap generic tab titles", () => {
  assert.deepEqual(
    { ...jobLabel({ jobTitle: "Data Engineer Intern", company: "Acme" }) },
    { title: "Data Engineer Intern", company: "Acme" },
  );
  assert.deepEqual(
    {
      ...jobLabel({
        title: "Job Application for Analytics Engineer Intern at Example Co",
      }),
    },
    { title: "Analytics Engineer Intern", company: "Example Co" },
  );
  assert.equal(
    jobLabel({ title: "Example · Developer Tools Engineer" }).title,
    "Example · Developer Tools Engineer",
  );
  assert.deepEqual(
    { ...jobLabel({ title: "Developer Intern - Winter 2027 @ 1Password" }) },
    { title: "Developer Intern - Winter 2027", company: "1Password" },
  );
  assert.equal(
    jobLabel({ url: "https://jobs.example.test/1" }).title,
    "jobs.example.test",
  );
});
