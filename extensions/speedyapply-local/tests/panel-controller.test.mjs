import test from "node:test";
import assert from "node:assert/strict";
import { createPanelController } from "../src/custom/panel-controller.js";
import { event } from "./helpers/panel-worker.mjs";
import { popupPage, until } from "./helpers/popup-page.mjs";
const tick = () => new Promise((r) => setImmediate(r));
test("a missing page report is described as unavailable status, not an unstarted application", async () => {
  const views = [];
  const api = {
    runtime: {
      id: "jobs",
      onMessage: event(),
      sendMessage: async () => ({ status: null, review: null }),
    },
    tabs: {
      query: async () => [{ id: 1, windowId: 7 }],
      onActivated: event(),
      onUpdated: event(),
    },
  };
  const controller = createPanelController(api, (view) => views.push(view));
  await controller.start();
  assert.equal(views.at(-1).text, "暂未收到本页状态");
  controller.dispose();
});
test("loading is shown as loading and completion re-reads progress without another panel notification", async () => {
  const views = [];
  let result = { loading: true, status: null, review: null };
  const api = {
    runtime: {
      id: "jobs",
      onMessage: event(),
      sendMessage: async () => result,
    },
    tabs: {
      query: async () => [{ id: 1, windowId: 7 }],
      onActivated: event(),
      onUpdated: event(),
    },
  };
  const controller = createPanelController(api, (view) => views.push(view));
  await controller.start();
  assert.equal(views.at(-1).text, "正在加载申请页面…");
  result = { loading: false, status: { text: "正在准备回答" }, review: null };
  api.tabs.onUpdated.emit(1, { status: "complete" });
  await tick();
  assert.equal(views.at(-1).text, "正在准备回答");
  assert.equal(
    views.some((view) => view.text === "暂未收到本页状态"),
    false,
  );
  controller.dispose();
});

test("the side panel sends a whole code only when the user chooses to fill it", async (t) => {
  const sent = [];
  const h = popupPage(async (message) => {
    if (message.type === "jobs:panel-read")
      return {
        status: {
          id: "fixture-page",
          phase: "email-verification",
          text: "等待邮箱验证码",
          verification: { id: "fixture-challenge", length: 8 },
        },
      };
    if (message.type === "jobs:panel-status-action") {
      sent.push(message);
      return { ok: true };
    }
    return {};
  });
  t.after(h.close);
  const doc = h.w.document;
  const selector = ".panel-verification input";
  await until(() => doc.querySelector(selector));
  const input = doc.querySelector(selector);
  const button = doc.querySelector('.panel-verification button[type="submit"]');
  assert.equal(button.disabled, true);
  const setter = Object.getOwnPropertyDescriptor(
    h.w.HTMLInputElement.prototype,
    "value",
  ).set;
  setter.call(input, "aB2dE5g8");
  input.dispatchEvent(new h.w.Event("input", { bubbles: true }));
  await until(() => !button.disabled);
  assert.equal(sent.length, 0);
  button.click();
  await until(() =>
    doc.body.textContent.includes("验证码已填入，请在原网页提交。"),
  );
  assert.equal(input.value, "");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, "fill-verification");
  assert.equal(sent[0].verificationId, "fixture-challenge");
  assert.equal(sent[0].code, "aB2dE5g8");
});
test("panel follows its window, discards late snapshots and refuses actions captured before switching tabs", async () => {
  let tab = { id: 1, windowId: 7 },
    pending;
  const views = [],
    sent = [];
  const api = {
    runtime: {
      id: "jobs",
      onMessage: event(),
      sendMessage: async (message) => {
        sent.push(message);
        if (pending) return pending.promise;
        return {
          status: { text: "Page " + tab.id },
          review: {
            id: "review-" + tab.id,
            documentId: "doc-" + tab.id,
            data: { items: [] },
          },
        };
      },
    },
    tabs: {
      query: async () => [tab],
      onActivated: event(),
      onUpdated: event(),
    },
  };
  const controller = createPanelController(api, (view) => views.push(view));
  await controller.start();
  const old = views.at(-1);
  api.tabs.onActivated.emit({ tabId: 5, windowId: 9 });
  await tick();
  assert.equal(views.at(-1), old);
  pending = Promise.withResolvers();
  api.runtime.onMessage.emit(
    { type: "jobs:panel-changed", tabId: 1 },
    { id: "jobs" },
  );
  const delayed = pending;
  pending = null;
  tab = { id: 2, windowId: 7 };
  api.tabs.onActivated.emit({ tabId: 2, windowId: 7 });
  await tick();
  delayed.resolve({ status: { text: "OLD" } });
  await tick();
  assert.equal(views.at(-1).text, "Page 2");
  assert((await old.act("confirm")).error);
  await views.at(-1).act("answer", "0", { version: 3, value: "X" });
  assert.equal(sent.at(-1).tabId, 2);
  assert.equal(sent.at(-1).documentId, "doc-2");
  controller.dispose();
});

test("HeroUI side panel places status and review together and clears the previous job on activation", async () => {
  const h = popupPage(async (message) => {
    if (message.type === "jobs:panel-read")
      return message.tabId === 12
        ? {
            status: { text: "正在填写回答" },
            review: {
              id: "fixture-review",
              documentId: "fixture-doc",
              data: {
                id: "fixture-review",
                title: "需要你补充",
                canConfirm: true,
                items: [
                  {
                    id: "0",
                    question: "Synthetic question",
                    answer: "待补充",
                    reason: "Synthetic AI rationale for reviewers only",
                    evidence: [{ profilePath: "synthetic.profile.path" }],
                    editor: { kind: "text", value: "", version: 1 },
                  },
                ],
              },
            },
          }
        : {};
    if (message.type === "jobs:popup-profile")
      return { data: { available: false } };
    return { error: "无匹配岗位" };
  });
  try {
    await until(
      () =>
        h.w.document.querySelector("#jobs-ai-review") &&
        h.w.document.querySelector("#jobs-panel-status")?.textContent ===
          "还差 1 项",
    );
    // A live review states what is left, not the page's older progress text.
    assert(h.w.document.body.textContent.includes("需要你处理"));
    const host = h.w.document.querySelector("#jobs-ai-review");
    assert(host.closest("#jobs-panel-review"));
    assert.equal(host.style.position, "");
    assert(host.shadowRoot.querySelector(".button--primary"));
    assert(host.shadowRoot.querySelector('link[href="custom/popup.css"]'));
    assert.equal(host.shadowRoot.querySelector(".evidence"), null);
    assert.equal(
      host.shadowRoot.textContent.includes("Synthetic AI rationale"),
      false,
    );
    assert.equal(
      host.shadowRoot.textContent.includes("synthetic.profile.path"),
      false,
    );
    h.activate({
      id: 13,
      title: "Another role",
      url: "https://example.test/second",
    });
    await until(() => !h.w.document.querySelector("#jobs-ai-review"));
    await until(() => !h.w.document.body.textContent.includes("还差 1 项"));
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});
