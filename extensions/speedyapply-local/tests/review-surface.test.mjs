import { panelWorker } from "./helpers/panel-worker.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const settle = async (check) => {
  for (let n = 0; n < 100; n++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail("Review did not reach side panel");
};

test("navigation clears status/review and old review actions cannot target a new document", async () => {
  let commands = 0;
  const h = panelWorker({
    send: async (_tab, message) => {
      if (message.type !== "jobs:page-status") commands++;
      return { ok: true };
    },
  });
  await h.call(
    { type: "jobs:panel-status", id: "status", text: "等待审核" },
    h.page,
  );
  await h.call(
    {
      type: "jobs:review-present",
      id: "review",
      data: { id: "review", items: [] },
    },
    h.page,
  );
  h.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  await settle(() => Object.keys(h.storage).length === 0);
  assert(
    (
      await h.call({
        type: "jobs:review-action",
        tabId: 1,
        id: "review",
        documentId: "top-doc",
        action: "confirm",
      })
    ).error,
  );
  assert.equal(commands, 0);
  assert.equal(
    (await h.call({ type: "jobs:panel-read", tabId: 1 })).status,
    null,
  );
});

test("AI page actions share document routing and reject person mode, other frames and stale routes", async () => {
  const sent = [];
  const h = panelWorker({
    send: async (tab, message, target) => {
      sent.push({ tab, message, target });
      return { ok: true };
    },
  });
  const review = { id: "review", items: [] };
  await h.call(
    { type: "jobs:review-present", id: review.id, data: review },
    { ...h.page, frameId: 2, documentId: "form-doc" },
  );
  const message = {
    type: "jobs:review-page-action",
    id: "review",
    documentId: "form-doc",
    action: "confirm",
  };
  assert((await h.call(message, h.page)).error);
  h.local["jobsOperator:1"] = { mode: "page-tool", epoch: "ai", since: 1 };
  assert((await h.call(message, { ...h.page, frameId: 2 })).error);
  assert((await h.call({ ...message, documentId: "old-doc" }, h.page)).error);
  assert.equal((await h.call(message, h.page)).ok, true);
  assert.equal(sent.at(-1).target.documentId, "form-doc");
  assert.equal(sent.at(-1).message.type, "jobs:review-command");
  await h.call(
    { type: "jobs:panel-status", id: "status", text: "Ready", canFill: true },
    { ...h.page, frameId: 2, documentId: "form-doc" },
  );
  assert.equal(
    (
      await h.call(
        {
          type: "jobs:page-status-action",
          id: "status",
          documentId: "form-doc",
          action: "draft",
        },
        h.page,
      )
    ).ok,
    true,
  );
  assert.equal(sent.at(-1).target.documentId, "form-doc");
  assert.equal(sent.at(-1).message.action, "draft");
  h.local["jobsOperator:1"] = { mode: "person", epoch: "back", since: 2 };
  assert((await h.call(message, h.page)).error);
});

test("defer follows the same application across reloads without storing answers or changing the run", async () => {
  const h = panelWorker();
  const read = async () =>
    (await h.call({ type: "jobs:console-read" })).data.tabs[0];
  const mark = {
    type: "jobs:console-defer",
    tabId: 1,
    queueId: "run-a",
    deferred: true,
  };
  const run = { id: "run-a", state: "started" };
  h.local["jobsApplicationRun:1"] = run;
  await h.call(
    {
      type: "jobs:review-present",
      id: "review",
      data: {
        id: "review",
        items: [{ answer: "private answer" }],
        blockers: [{ reason: "required-empty", why: "unsupported_control" }],
      },
    },
    h.page,
  );
  const first = await read();
  assert.equal(first.pendingCount, 1);
  assert.match(first.issue, /控件/);
  assert(!JSON.stringify([first, h.storage]).includes("private answer"));
  assert((await h.call(mark, h.page)).error);
  h.tabs.set(2, { id: 2, windowId: 5, url: "https://example.test/next" });
  h.storage["jobsPanel:2:status"] = {
    phase: "ready-next",
    documentId: "next",
    url: h.tabs.get(2).url,
  };
  assert.equal((await h.call(mark)).data.next.tabId, 2);
  const parked = await h.call({ ...mark, tabId: 2, queueId: "next" });
  assert.equal(parked.data.next, null);
  h.tabs.delete(2);
  h.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  await settle(() => !h.storage["jobsPanel:1:review"]);
  h.tabs.get(1).url += "?step=2";
  await h.call(
    {
      type: "jobs:panel-status",
      id: "status",
      phase: "ready-next",
      text: "next",
    },
    { ...h.page, documentId: "doc2" },
  );
  assert.equal((await read()).deferred, true);
  await h.call({ ...mark, deferred: false });
  assert.equal((await read()).deferred, false);
  await h.call(mark);
  assert.deepEqual(h.local["jobsApplicationRun:1"], {
    id: "run-a",
    state: "started",
  });
  h.local["jobsApplicationRun:1"] = { id: "run-b" };
  assert.equal((await read()).deferred, false);
  assert((await h.call(mark)).error);
  h.chrome.tabs.onRemoved.emit(1);
  await settle(() => !h.storage["jobsPanel:1:deferred"]);
});
