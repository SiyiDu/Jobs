import test from "node:test";
import assert from "node:assert/strict";

import { createConsoleController } from "../src/custom/console-controller.js";
import { createPanelController } from "../src/custom/panel-controller.js";
import { event } from "./helpers/panel-worker.mjs";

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

test("only the initiating surface follows validated answers in quick order, until the person moves", async (t) => {
  const current = reviewRow(1, [{}]);
  const rows = [current, reviewRow(2, [{}]), statusRow(3, "ready-submit")];
  const api = fakeApi((message) => {
    if (message.type === "jobs:panel-read") return current;
    if (message.type === "jobs:console-read") return { data: { tabs: rows } };
    return { ok: true };
  });
  api.storage = { local: { get: async () => ({}) }, onChanged: event() };
  api.tabs.query = async () => [{ id: 1, windowId: 1 }];
  api.tabs.onActivated = event();
  const opened = [];
  let view;
  const panel = createPanelController(
    api,
    (next) => (view = next),
    (row) => opened.push(["panel", row.tabId]),
  );
  const desk = createConsoleController(
    api,
    () => {},
    (row) => opened.push(["desk", row.tabId]),
  );
  t.after(() => {
    desk.dispose();
    panel.dispose();
  });
  await Promise.all([panel.start(), desk.start()]);
  const answer = () =>
    view.act("answer", "0", {
      version: 1,
      value: "No",
      continueAction: "next",
    });
  const complete = (switchId) =>
    api.listeners.message.forEach((fn) =>
      fn(
        { type: "jobs:review-advanced", id: "r1", switchId },
        { id: "jobs", tab: { id: 1 }, documentId: "d1" },
      ),
    );
  await answer();
  assert.equal(api.sent.at(-1).payload.switchId, undefined);
  api.storage.onChanged.emit(
    {
      settings: {
        newValue: { autofillSettings: { autoSwitchQuickPage: true } },
      },
    },
    "local",
  );
  await answer();
  const first = api.sent.at(-1).payload.switchId;
  assert.ok(first);
  assert.deepEqual(opened, [], "writing the answer alone never switches");
  complete(first);
  complete(first);
  await new Promise(setImmediate);
  assert.deepEqual(opened, [["panel", 3]]);
  await desk.act(current, "confirm", undefined, { action: "next" });
  complete(api.sent.at(-1).payload.switchId);
  await new Promise(setImmediate);
  assert.deepEqual(opened, [
    ["panel", 3],
    ["desk", 3],
  ]);
  await answer();
  complete(api.sent.at(-1).payload.switchId);
  api.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
  await new Promise(setImmediate);
  assert.equal(
    opened.length,
    2,
    "manual navigation wins while the queue is loading",
  );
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

test("quick queue prioritizes submit and next, then short reviews, excluding mixed failures and deferred tabs", async () => {
  const { orderPages, nextQuickPage, queueGroup, consoleSummary } =
    await import("../src/custom/console-model.js");
  const blocked = reviewRow(1, [{}]);
  blocked.review.data.blockers = [
    { reason: "required-empty", why: "unsupported_control" },
  ];
  const rows = [
    blocked,
    { ...statusRow(2, "ready-submit"), deferred: true },
    statusRow(3, "resume-upload-failed"),
    statusRow(4, "in-progress"),
    reviewRow(5, [{}, {}]),
    reviewRow(6, [{}]),
    statusRow(7, "ready-next"),
    statusRow(8, "ready-submit"),
    statusRow(9, "human-verification"),
    { ...statusRow(10, "confirmed"), deferred: true },
  ];
  assert.deepEqual(
    orderPages(rows).map((row) => row.tabId),
    [8, 7, 6, 5, 9, 4, 1, 3, 2, 10],
  );
  assert.equal(queueGroup(blocked), "check");
  assert.equal(nextQuickPage(rows, 8).tabId, 7);
  assert.equal(nextQuickPage(rows.slice(0, 4), 1), undefined);
  assert.deepEqual(consoleSummary(rows), { quick: 5, check: 2, questions: 3 });
});

test("AI ownership takes priority over reviews, errors and deferral until handback", async () => {
  const { queueGroup, nextQuickPage, consoleSummary } =
    await import("../src/custom/console-model.js");
  const review = reviewRow(1, [{}], { operator: "agent" });
  const error = {
    ...statusRow(2, "resume-upload-failed"),
    operator: "page-tool",
  };
  const deferred = {
    ...statusRow(3, "ready-submit"),
    operator: "agent",
    deferred: true,
  };
  const rows = [
    review,
    error,
    deferred,
    statusRow(4, "ai-thinking"),
    statusRow(5, "human-verification"),
  ];
  assert.deepEqual(rows.map(queueGroup), [
    "agent",
    "agent",
    "agent",
    "working",
    "quick",
  ]);
  assert.deepEqual(consoleSummary(rows), { quick: 1, check: 0, questions: 0 });
  assert.equal(nextQuickPage(rows, 5), undefined);
  for (const row of rows) row.operator = "person";
  assert.deepEqual(rows.map(queueGroup), [
    "quick",
    "check",
    "deferred",
    "working",
    "quick",
  ]);
  assert.equal(nextQuickPage(rows, 5).tabId, 1);
});
