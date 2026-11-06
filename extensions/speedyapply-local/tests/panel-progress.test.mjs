import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { event } from "./helpers/panel-worker.mjs";

const bundle = (
  await build({
    stdin: {
      contents:
        'import React from "react"; import {createRoot} from "react-dom/client"; import {PanelProgress} from "./src/custom/panel-progress.jsx"; window.mountPanel = () => { const root = createRoot(document.getElementById("root")); root.render(React.createElement(PanelProgress)); return () => root.unmount(); };',
      resolveDir: new URL("../", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  })
).outputFiles[0].text;

test("the real sidebar renders named required and invalid fields, then removes resolved review blockers", async (t) => {
  const w = new JSDOM('<div id="root"></div>', {
    url: "chrome-extension://jobs/popup.html",
    runScripts: "outside-only",
  }).window;
  const changed = event();
  const missing = {
    fieldId: "one",
    question: "Application privacy acknowledgement",
    reason: "required-empty",
  };
  let result = {
    status: {
      id: "status",
      text: "请检查必填或校验提示",
      blockers: [
        missing,
        { fieldId: "two", question: "Email address", reason: "invalid" },
      ],
    },
  };
  const commands = [];
  w.chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: changed,
      sendMessage: async (message) => {
        if (message.type !== "jobs:panel-read") {
          commands.push(message);
          return { error: "定位失败测试" };
        }
        return result;
      },
    },
    tabs: {
      query: async () => [{ id: 1, windowId: 1 }],
      onActivated: event(),
      onUpdated: event(),
    },
  };
  w.eval(
    "globalThis.CSS ||= {escape: value=>String(value), supports:()=>false}; globalThis.matchMedia ||= ()=>({matches:false,addEventListener(){},removeEventListener(){}}); globalThis.ResizeObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.IntersectionObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.requestAnimationFrame ||= callback=>setTimeout(callback,0); globalThis.cancelAnimationFrame ||= clearTimeout; HTMLElement.prototype.getAnimations ||= ()=>[]; HTMLElement.prototype.scrollIntoView ||= ()=>{};",
  );
  w.eval(bundle);
  const unmount = w.mountPanel();
  t.after(() => {
    unmount();
    w.close();
  });
  async function until(check) {
    for (let i = 0; i < 100 && !check(); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert(check(), "sidebar did not update");
  }
  await until(
    () =>
      w.document.querySelectorAll('ul[aria-label="待完成项"] li').length === 2,
  );
  const list = w.document.querySelector('ul[aria-label="待完成项"]');
  assert.match(list.textContent, /Application privacy acknowledgement必填未答/);
  assert.match(list.textContent, /Email address网页校验未通过/);
  list.querySelector("button").click();
  await until(() => commands.length === 1);
  assert.equal(commands[0].action, "locate");
  assert.equal(commands[0].fieldId, "one");
  await until(
    () =>
      w.document.querySelector('[role="alert"]')?.textContent ===
      "定位失败测试",
  );
  // The translated, editable question belongs in the review once. Keep only
  // blockers outside that card in the progress area, using field identity.
  result = {
    status: result.status,
    review: {
      id: "review",
      data: {
        id: "review",
        title: "检查回答",
        status: "还有 1 项待补",
        canConfirm: true,
        blockers: result.status.blockers,
        items: [
          {
            id: "0",
            fieldId: "one",
            question: "申请隐私确认",
            originalQuestion: missing.question,
            answer: "待补充",
            reviewState: "pending",
            editor: { kind: "text", value: "", version: 1 },
          },
        ],
      },
    },
  };
  changed.emit({ type: "jobs:panel-changed", tabId: 1 }, { id: "jobs" });
  // With a live review the card lists the page's other items itself, once.
  const outside = () =>
    w.document
      .querySelector("#jobs-ai-review")
      ?.shadowRoot.querySelectorAll('ul[aria-label="待完成项"] li') || [];
  // The imperative review and React's surrounding status commit separately.
  // Observe both surfaces before asserting their combined state.
  await until(
    () =>
      outside().length === 1 &&
      !w.document.querySelector('ul[aria-label="待完成项"]') &&
      w.document.querySelector("#jobs-panel-status").textContent ===
        "还差 2 项",
  );
  assert.equal(
    Boolean(w.document.querySelector('ul[aria-label="待完成项"]')),
    false,
  );
  assert.equal(outside()[0].textContent.includes(missing.question), false);
  assert.match(outside()[0].textContent, /Email address网页校验未通过/);
  outside()[0].querySelector("button").click();
  await until(() => commands.length === 2);
  assert.equal(commands[1].type, "jobs:review-action");
  assert.equal(commands[1].action, "locate");
  assert.equal(commands[1].itemId, "two");
  await until(
    () =>
      outside()[0].querySelector('[role="alert"]').textContent ===
      "定位失败测试",
  );
  assert.equal(
    w.document.querySelector("#jobs-panel-status").textContent,
    "还差 2 项",
  );
  const review = w.document.querySelector("#jobs-ai-review").shadowRoot;
  assert.equal(review.querySelectorAll(".review-row").length, 1);
  assert.equal(review.querySelector(".question").textContent, "申请隐私确认");
  assert(
    review.querySelector("input"),
    "the editable answer remains immediately below the compact progress card",
  );
  // A live review is fresher than the preceding stored status. Its empty list
  // must clear the old warning as soon as the missing answer is written.
  result = {
    status: result.status,
    review: {
      id: "review",
      data: {
        id: "review",
        title: "检查回答",
        status: "已答完",
        canConfirm: false,
        items: [],
        blockers: [],
      },
    },
  };
  changed.emit({ type: "jobs:panel-changed", tabId: 1 }, { id: "jobs" });
  await until(
    () =>
      outside().length === 0 &&
      !w.document.querySelector('ul[aria-label="待完成项"]'),
  );
  assert.equal(
    Boolean(w.document.querySelector('ul[aria-label="待完成项"]')),
    false,
  );
});

test("one sidebar button starts, pauses and continues the page's application", async (t) => {
  const w = new JSDOM('<div id="root"></div>', {
    url: "chrome-extension://jobs/popup.html",
    runScripts: "outside-only",
  }).window;
  const changed = event();
  let status = { id: "status", phase: "ready-to-start", run: "ready" };
  const commands = [];
  w.chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: changed,
      sendMessage: async (message) => {
        if (message.type === "jobs:panel-read") return { status };
        commands.push(message);
        return { ok: true };
      },
    },
    tabs: {
      query: async () => [{ id: 1, windowId: 1 }],
      onActivated: event(),
      onUpdated: event(),
    },
  };
  w.eval(
    "globalThis.CSS ||= {escape: value=>String(value), supports:()=>false}; globalThis.matchMedia ||= ()=>({matches:false,addEventListener(){},removeEventListener(){}}); globalThis.ResizeObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.IntersectionObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.requestAnimationFrame ||= callback=>setTimeout(callback,0); globalThis.cancelAnimationFrame ||= clearTimeout; HTMLElement.prototype.getAnimations ||= ()=>[]; HTMLElement.prototype.scrollIntoView ||= ()=>{};",
  );
  w.eval(bundle);
  const unmount = w.mountPanel();
  t.after(() => {
    unmount();
    w.close();
  });
  async function until(check) {
    for (let i = 0; i < 100 && !check(); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert(check(), "sidebar did not update");
  }
  const labels = () =>
    [...w.document.querySelectorAll(".panel-actions button")].map(
      (button) => button.textContent,
    );
  const show = async (next, expected) => {
    status = { id: "status", ...next };
    changed.emit({ type: "jobs:panel-changed", tabId: 1 }, { id: "jobs" });
    await until(() => labels().join() === expected.join());
  };
  await until(() => labels().join() === "开始");
  w.document.querySelector(".panel-actions button").click();
  await until(() => commands.length === 1);
  assert.equal(commands[0].action, "start");
  await show({ phase: "ready-next", run: "started", canFill: true }, [
    "暂停",
    "准备本页回答",
  ]);
  await show({ phase: "paused", run: "paused" }, ["继续"]);
  w.document.querySelector(".panel-actions button").click();
  await until(() => commands.length === 2);
  assert.equal(commands[1].action, "resume");
  await show(
    { phase: "own-credentials", run: "started", canRetrySignIn: true },
    ["暂停", "改用默认账号并登录"],
  );
  [...w.document.querySelectorAll(".panel-actions button")]
    .find((node) => node.textContent === "改用默认账号并登录")
    .click();
  await until(() => commands.length === 3);
  assert.equal(commands[2].action, "retry-sign-in");
  await show(
    { phase: "ready-sign-in", run: "started", canRetrySignIn: false },
    ["暂停"],
  );
  await show({ phase: "confirmed", run: "started" }, []);
  await show({ phase: "idle" }, []);
});
