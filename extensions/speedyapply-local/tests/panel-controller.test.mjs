import test from "node:test";
import assert from "node:assert/strict";
import { createPanelController } from "../src/custom/panel-controller.js";
import { event } from "./helpers/panel-worker.mjs";
import { popupPage, until } from "./helpers/popup-page.mjs";
const tick = () => new Promise((r) => setImmediate(r));

test("a held section is collapsed by default and offers a fresh check instead of a generic draft", async (t) => {
  const sent = [];
  const h = popupPage(async (message) => {
    if (message.type === "jobs:panel-read")
      return {
        status: {
          id: "waiting-editor",
          run: "started",
          canFill: true,
          phase: "complete-manually",
          text: "请核对 Experience 中已有的工作记录",
          sections: [{ name: "employment", state: "held", done: 1, total: 2 }],
        },
      };
    if (message.type === "jobs:panel-status-action") sent.push(message);
    return { ok: true };
  });
  t.after(h.close);
  const doc = h.w.document;
  await until(() => doc.querySelector(".panel-steps"));
  const details = doc.querySelector(".panel-steps");
  assert.equal(details.open, false);
  details.querySelector("summary").click();
  assert.equal(details.open, true);
  assert.match(details.textContent, /工作经历1\/2 · 需确认/);
  const buttons = [...doc.querySelectorAll(".panel-actions button")];
  assert.ok(!buttons.some((button) => button.textContent === "准备本页回答"));
  buttons.find((button) => button.textContent === "重新检查并继续").click();
  await until(() => sent.length);
  assert.deepEqual(
    sent.map(({ action, id }) => [action, id]),
    [["resume", "waiting-editor"]],
  );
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
