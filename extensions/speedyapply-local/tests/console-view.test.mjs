import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// The real answer console, mounted in a container that is not the page's own
// root, driven by synthetic tabs through a fake extension API.
const bundle = (
  await build({
    stdin: {
      contents:
        'import React from "react"; import {createRoot} from "react-dom/client"; import {ConsoleApp} from "./src/custom/console.jsx"; window.mountConsole = () => { const root = createRoot(document.getElementById("console-test")); root.render(React.createElement(ConsoleApp)); return () => root.unmount(); };',
      resolveDir: new URL("../", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  })
).outputFiles[0].text;

const event = () => {
  const handlers = new Set();
  return {
    addListener: (fn) => handlers.add(fn),
    removeListener: (fn) => handlers.delete(fn),
    emit: (...args) => [...handlers].forEach((fn) => fn(...args)),
  };
};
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
const ask = (id, extra = {}) => ({
  id,
  fieldId: "f" + id,
  question: "Synthetic question " + id,
  answer: "待你确认",
  source: "待你确认",
  reviewState: "pending",
  editor: editor(),
  ...extra,
});
const page = (tabId, items, data = {}) => ({
  tabId,
  windowId: 1,
  index: tabId,
  url: `https://fixture.test/job/${tabId}`,
  title: "Fixture",
  jobTitle: "Synthetic role " + tabId,
  company: "Fixture company " + tabId,
  profileName: "Synthetic Profile",
  profileId: "p1",
  operator: "person",
  status: { id: "s" + tabId, phase: "ai-review", text: "等待审核" },
  reviewPending: true,
  review: {
    id: "r" + tabId,
    documentId: "d" + tabId,
    data: {
      id: "r" + tabId,
      title: "检查回答",
      status: "",
      canConfirm: true,
      action: "fill",
      items,
      ...data,
    },
  },
});

function mount(t, initial, act = () => ({ ok: true })) {
  const w = new JSDOM('<div id="console-test"></div>', {
    url: "chrome-extension://jobs/console.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  }).window;
  const state = { rows: initial, commands: [] };
  const changed = event();
  w.chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: changed,
      sendMessage: async (message) => {
        if (message.type === "jobs:console-read")
          return { data: { tabs: structuredClone(state.rows) } };
        state.commands.push(message);
        return act(message, state);
      },
    },
    tabs: { onRemoved: event(), onUpdated: event() },
  };
  w.eval(
    "globalThis.CSS ||= {escape: value=>String(value), supports:()=>false}; globalThis.matchMedia ||= ()=>({matches:false,addEventListener(){},removeEventListener(){}}); globalThis.ResizeObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.IntersectionObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.requestAnimationFrame ||= callback=>setTimeout(callback,0); globalThis.cancelAnimationFrame ||= clearTimeout; HTMLElement.prototype.getAnimations ||= ()=>[]; HTMLElement.prototype.scrollIntoView ||= ()=>{};",
  );
  // The arming window is measured with Date.now; tests move it forward.
  const realNow = w.Date.now.bind(w.Date);
  let skew = 0;
  w.Date.now = () => realNow() + skew;
  w.eval(bundle);
  const unmount = w.mountConsole();
  t.after(() => {
    unmount();
    w.close();
  });
  const doc = w.document;
  const card = () => doc.querySelector(".console-card");
  return {
    w,
    doc,
    state,
    card,
    text: () => card()?.textContent || "",
    // Rows change on the worker, then the page announces it.
    update(rows) {
      state.rows = rows;
      changed.emit({ type: "jobs:panel-changed" }, { id: "jobs" });
    },
    pass: () => (skew += 1000),
    key(key, target = doc.body) {
      target.dispatchEvent(
        new w.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
      target.dispatchEvent(
        new w.KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }),
      );
    },
    button: (label) =>
      [...doc.querySelectorAll("button")].find((value) =>
        value.textContent.includes(label),
      ),
    sent: (action) =>
      state.commands.filter(
        (value) =>
          value.type === "jobs:review-action" &&
          (!action || value.action === action),
      ),
  };
}
async function until(check, message = "the console did not update") {
  for (let i = 0; i < 150 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert(check(), message);
}
// Long enough for effects to attach their key listeners, well inside the
// arming window.
const settle = () => new Promise((resolve) => setTimeout(resolve, 250));
const notice = (c) => c.doc.querySelector(".console-notice")?.textContent || "";

test("refreshes and a page that briefly disappears keep the current item and the focus", async (t) => {
  const c = mount(t, [page(1, [ask("0"), ask("1")]), page(2, [ask("0")])]);
  await until(() => c.text().includes("Synthetic question 0"));
  assert.match(c.text(), /Synthetic role 1/);
  assert.match(c.text(), /本页第 1\/2 题/);
  assert.equal(
    c.doc.activeElement,
    c.doc.body,
    "the first item is shown without taking focus",
  );
  const locate = c.button("在网页中查看");
  locate.focus();
  // Another page gains questions and sorts first; the current item stays.
  c.update([
    page(2, [ask("0"), ask("1"), ask("2")]),
    page(1, [ask("0"), ask("1")]),
  ]);
  await settle();
  assert.match(c.text(), /Synthetic role 1/);
  assert.match(c.text(), /Synthetic question 0/);
  // The page reloads: its records are cleared for a moment.
  c.update([page(2, [ask("0")])]);
  await until(() => c.text().includes("页面正在加载…"));
  assert.match(c.text(), /Synthetic role 1/);
  assert.match(c.text(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, locate, "focus stays where it was");
  c.update([page(2, [ask("0")]), page(1, [ask("0"), ask("1")])]);
  await until(() => !c.text().includes("页面正在加载…"));
  assert.match(c.text(), /Synthetic role 1/);
  assert.match(c.text(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, locate);
  assert.equal(c.sent().length, 0, "nothing was sent to any page");
  // The page list shows progress and never selects.
  const list = c.doc.querySelector('nav[aria-label="投递进度"]');
  assert.match(list.textContent, /待答 2 题/);
  assert.equal(list.querySelectorAll("button").length, 0);
  assert.equal(
    list
      .querySelector('[aria-current="true"]')
      .textContent.includes("Synthetic role 1"),
    true,
  );
});

test("keys pressed right after an item appears are ignored", async (t) => {
  const c = mount(t, [page(1, [ask("0")])]);
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.key("1");
  c.key("Enter");
  await settle();
  assert.equal(c.sent().length, 0);
  c.pass();
  c.key("1");
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.value, "Yes");
  assert.equal(c.sent("answer")[0].payload.scope, undefined);
});

test("Enter after the last answer never submits; only a pointer click on the named button does", async (t) => {
  const submitPage = (items) => page(1, items, { action: "submit" });
  const c = mount(t, [submitPage([ask("0")])], (message, state) => {
    if (message.action === "answer")
      state.rows = [
        submitPage([
          ask("0", {
            reviewState: "ready",
            answer: "是",
            source: "你的回答",
            editor: editor({ value: "Yes", valid: true }),
          }),
        ]),
      ];
    return { ok: true };
  });
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.pass();
  c.key("1");
  await until(() => c.card()?.dataset.kind === "confirm");
  await until(() => !!c.button("确认并提交"));
  await settle();
  // Enter right after the last answer, and Enter later, never submit.
  c.key("Enter");
  await settle();
  assert.equal(notice(c), "", "inside the arming window Enter does nothing");
  c.pass();
  c.key("Enter");
  await until(() => /提交只能用鼠标点击/.test(notice(c)));
  assert.equal(c.sent("confirm").length, 0);
  const facts = c.doc.querySelector('[aria-label="将要提交"]').textContent;
  assert.match(facts, /Fixture company 1/);
  assert.match(facts, /Synthetic role 1/);
  assert.match(facts, /Synthetic Profile/);
  const submit = c.button("确认并提交");
  submit.focus();
  c.key("Enter", submit);
  c.key(" ", submit);
  await settle();
  assert.equal(
    c.sent("confirm").length,
    0,
    "a key press on the button is ignored",
  );
  submit.click();
  await until(() => c.sent("confirm").length === 1);
});

test("a confirmation that meets new questions says so and leads to them", async (t) => {
  const c = mount(t, [page(1, [], { action: "next" })], (message, state) => {
    if (message.action !== "confirm") return { ok: true };
    state.rows = [page(1, [ask("7")], { action: "next" })];
    return { ok: false, added: 1 };
  });
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  c.pass();
  c.key("Enter");
  await until(() => c.text().includes("网页新出现 1 道题"));
  assert.equal(c.sent("confirm").length, 1, "no retry");
  c.update(c.state.rows);
  await settle();
  c.pass();
  c.key("Enter");
  await until(() => c.text().includes("Synthetic question 7"));
  assert.equal(c.sent("confirm").length, 1);
});

test("the scope control is off by default and sends a global answer only when chosen", async (t) => {
  const c = mount(t, [page(1, [ask("0")])]);
  await until(() => c.text().includes("以后所有公司都这样答"));
  const box = c.doc.querySelector(".console-scope input");
  assert.equal(box.checked, false);
  box.click();
  await until(() => box.checked);
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, "global");
  assert.equal(c.sent("answer")[0].payload.value, "No");
});

const footerButton = (c) => c.doc.querySelector(".console-card-footer button");
const typeText = (c, value) => {
  const input = c.doc.querySelector(".console-card input[type=text]");
  Object.getOwnPropertyDescriptor(
    c.w.HTMLInputElement.prototype,
    "value",
  ).set.call(input, value);
  input.dispatchEvent(new c.w.Event("input", { bubbles: true }));
};
const textAsk = (id, extra = {}) =>
  ask(id, {
    answer: "待补充",
    editor: {
      kind: "text",
      inputType: "text",
      value: "",
      version: 1,
      valid: false,
      disabled: false,
    },
    ...extra,
  });

test("an optional question the AI left blank can stay blank, so the submit can be confirmed here", async (t) => {
  // Regression: only typed text or a valid page answer settled an item, so an
  // optional blank left 确认并提交 disabled with nothing to do here.
  const blank = textAsk("0", { answer: "无需填写", canKeepBlank: true });
  const settledPage = page(
    1,
    [{ ...blank, reviewState: "ready", canKeepBlank: undefined }],
    { action: "submit" },
  );
  const c = mount(
    t,
    [page(1, [blank], { action: "submit" })],
    (message, state) => {
      if (message.action === "answer") state.rows = [settledPage];
      return { ok: true };
    },
  );
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.button("保持留空").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.acceptCurrent, true);
  await until(() => c.card()?.dataset.kind === "confirm");
  await until(() => !footerButton(c).disabled);
  footerButton(c).click();
  await until(() => c.sent("confirm").length === 1);
});

test("a submit held by items on the web page says to settle them there", async (t) => {
  const gone = ask("0", { editor: undefined, answer: "待补充" });
  const c = mount(t, [page(1, [gone], { action: "submit" })]);
  await until(() => c.card());
  c.button("稍后处理")?.click();
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  assert.equal(footerButton(c).disabled, true);
  assert.match(c.text(), /还有 1 项要在网页处理：点「在网页中查看」/);
  assert.doesNotMatch(c.text(), /处理完才能提交；稍后处理/);
});

test("a submit waits for every open item, deferred ones too; Enter never loops back to a deferred question", async (t) => {
  // An AI answer still to confirm, put off with 稍后处理.
  const filled = ask("0", {
    answer: "否",
    editor: editor({ value: "No", valid: true }),
  });
  const c = mount(t, [page(1, [filled], { action: "submit" })]);
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.button("稍后处理").click();
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  const button = footerButton(c);
  assert.match(button.textContent, /确认并提交/);
  assert.equal(button.disabled, true, "nothing is submitted with open items");
  assert.match(c.text(), /还有 1 项未处理，处理完才能提交/);
  button.click();
  await settle();
  assert.equal(c.sent("confirm").length, 0);
  // Enter on this confirmation does not go back to the deferred question.
  c.pass();
  c.key("Enter");
  await settle();
  assert.equal(c.card()?.dataset.kind, "confirm");
});

test("another confirmation names the unchecked items it accepts and sends the step it showed", async (t) => {
  const filled = ask("0", {
    answer: "否",
    editor: editor({ value: "No", valid: true }),
  });
  const c = mount(t, [page(1, [filled], { action: "next" })]);
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.button("稍后处理").click();
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  c.pass();
  c.key("Enter");
  await until(() => /已稍后处理/.test(notice(c)));
  assert.equal(c.card()?.dataset.kind, "confirm", "Enter stays here");
  assert.equal(c.sent("confirm").length, 0);
  const button = footerButton(c);
  assert.match(button.textContent, /确认网页当前答案（还有 1 项未核对）/);
  assert.match(c.text(), /未核对的题会按网页当前答案确认/);
  button.click();
  await until(() => c.sent("confirm").length === 1);
  assert.deepEqual(JSON.parse(JSON.stringify(c.sent("confirm")[0].payload)), {
    action: "next",
  });
});

test("confirming never writes text left in another question; the card lists it", async (t) => {
  const c = mount(t, [page(1, [textAsk("0")], { action: "next" })]);
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  typeText(c, "Half-typed synthetic text");
  await settle();
  c.button("稍后处理").click();
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  const unsent = c.doc.querySelector('[aria-label="尚未填入的输入"]');
  assert.match(unsent.textContent, /尚未填入的输入 · 1 项/);
  assert.match(unsent.textContent, /Half-typed synthetic text/);
  footerButton(c).click();
  await until(() => c.sent("confirm").length === 1);
  assert.equal(c.sent("answer").length, 0, "the draft was not written");
});

test("a text draft follows its question when a reloaded page recovers the review under a new id", async (t) => {
  const c = mount(t, [page(1, [textAsk("0"), ask("1")])]);
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  typeText(c, "Synthetic draft kept");
  await settle();
  // The page reloads: its recovered review has a new id and item ids.
  const reloaded = page(1, [
    textAsk("9", { fieldId: "f0", question: "Synthetic question 0" }),
    ask("1"),
  ]);
  reloaded.review.id = "r1-recovered";
  c.update([reloaded]);
  await until(() => c.text().includes("这一页的题目已更新") || !!notice(c));
  c.pass();
  // Acknowledge the change and come back to the recovered question.
  c.key("Enter");
  await settle();
  await until(() => c.text().includes("Synthetic question 0"));
  const input = c.doc.querySelector(".console-card input[type=text]");
  assert.equal(input?.value, "Synthetic draft kept");
});

test("an answered question whose follow-up vanishes in the same render shows that change instead of a bare placeholder", async (t) => {
  let release;
  const c = mount(
    t,
    [page(1, [ask("0"), ask("1")], { action: "next" })],
    (message, state) => {
      if (message.action !== "answer") return { ok: true };
      state.rows = [
        page(
          1,
          [
            ask("0", {
              reviewState: "ready",
              answer: "否",
              source: "你的回答",
              editor: editor({ value: "No", valid: true }),
            }),
          ],
          { action: "next" },
        ),
      ];
      return new Promise((resolve) => (release = () => resolve({ ok: true })));
    },
  );
  const original = c.w.chrome.runtime.sendMessage;
  c.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:console-read" && release) {
      const done = release;
      release = null;
      done();
    }
    return original(message);
  };
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  c.pass();
  c.key("2");
  await until(() => c.sent("answer").length === 1);
  c.update(c.state.rows);
  await settle();
  await settle();
  assert(c.card(), "a card is shown");
  c.pass();
  c.key("Enter");
  await until(() => c.card()?.dataset.kind === "confirm");
});

test("after the last page is confirmed its confirmation is not shown again", async (t) => {
  const c = mount(t, [page(1, [], { action: "next" })]);
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  c.pass();
  c.key("Enter");
  await until(() => c.sent("confirm").length === 1);
  await settle();
  // The page has not refreshed yet and still reports its confirmation.
  assert.notEqual(c.card()?.dataset.kind, "confirm");
  assert.match(c.doc.querySelector(".console-main").textContent, /暂时没有/);
});

test("the scope control starts from the choice the page holds", async (t) => {
  const c = mount(t, [
    page(1, [ask("0", { editor: editor({ scope: "global" }) })]),
  ]);
  await until(() => c.text().includes("以后所有公司都这样答"));
  const box = c.doc.querySelector(".console-scope input");
  assert.equal(box.checked, true);
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, "global");
});

test("a replaced draft list needs a new read before Enter confirms it", async (t) => {
  const draftsPage = (answer) =>
    page(1, [ask("summary-1", { answer, source: "提交前核对的草稿" })], {
      action: "next",
    });
  const c = mount(t, [draftsPage("First synthetic draft")]);
  await until(() => c.card()?.dataset.kind === "confirm");
  await settle();
  const read = () => c.button("我已读完草稿");
  assert(read(), "the draft summary asks to be read");
  read().click();
  await until(() => !!c.button("已读完草稿"));
  c.update([draftsPage("Second synthetic draft")]);
  await until(() => !!c.button("我已读完草稿"));
  c.pass();
  c.key("Enter");
  await until(() => /请先读完草稿/.test(notice(c)));
  assert.equal(c.sent("confirm").length, 0);
});

for (const action of ["submit", "next"])
  test(`a click on the ${action} confirmation waits for the drafts to be read`, async (t) => {
    // Regression: only Enter checked the read mark; a click confirmed (and
    // submitted) with the drafts unread.
    const c = mount(t, [
      page(
        1,
        [
          ask("summary-0", {
            answer: "Synthetic draft",
            source: "提交前核对的草稿",
          }),
        ],
        {
          action,
        },
      ),
    ]);
    await until(() => c.card()?.dataset.kind === "confirm");
    await settle();
    const button = footerButton(c);
    assert.equal(button.disabled, true, "unread drafts hold the confirmation");
    assert.match(c.text(), /读完草稿并点「我已读完草稿」后/);
    button.click();
    await settle();
    assert.equal(c.sent("confirm").length, 0);
    c.button("我已读完草稿").click();
    await until(() => !footerButton(c).disabled);
    footerButton(c).click();
    await until(() => c.sent("confirm").length === 1);
    assert.equal(c.sent("confirm")[0].payload.action, action);
  });

test("automatic preparation is announced only when it produced reviews, and not repeated after the console reopens", async (t) => {
  const stored = {};
  const waiting = {
    ...page(1, []),
    review: null,
    reviewPending: false,
    status: {
      id: "s1",
      phase: "complete-required",
      text: "还有必填项",
      canFill: true,
      run: "started",
    },
  };
  const open = () => {
    const c = mount(t, [waiting], (message) =>
      message.type === "jobs:panel-status-action"
        ? { ok: true, pendingReview: false }
        : { ok: true },
    );
    c.w.chrome.storage = {
      session: {
        get: async (key) => ({ [key]: stored[key] }),
        set: async (value) => Object.assign(stored, value),
      },
    };
    return c;
  };
  const prepared = (c) =>
    c.state.commands.filter((m) => m.type === "jobs:panel-status-action");
  const first = open();
  await until(() => prepared(first).length === 1);
  await settle();
  assert.equal(notice(first), "", "a preparation without reviews says nothing");
  const again = open();
  await settle();
  await settle();
  assert.equal(prepared(again).length, 0, "the reopened console remembers it");
});

test("a withdrawal that leaves an all-companies answer on the website says so before the console moves on", async (t) => {
  // Regression: the console went to the next item without the page's notice,
  // so no surface named the answer the website still held.
  const withdrawn =
    "已改为只用于本公司；之前保存的通用回答请到网站「答过的题」删除";
  const c = mount(
    t,
    [
      page(1, [
        ask("0", { editor: editor({ value: "No", scope: "global" }) }),
        ask("1"),
      ]),
    ],
    (message) =>
      message.action === "answer"
        ? { ok: true, notice: withdrawn }
        : { ok: true },
  );
  const box = () => c.doc.querySelector(".console-scope input");
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  assert.equal(box().checked, true);
  box().click();
  await until(() => !box().checked);
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, undefined);
  await until(() => notice(c) === withdrawn, "the notice is shown");
  await until(() => c.text().includes("Synthetic question 1"));
});

test("after its answer is sent the scope control follows the page's choice, so a withdrawn choice is never resent", async (t) => {
  // Regression: the console kept its own tick forever; after the card
  // withdrew 以后所有公司都这样答, the returning item resent scope "global".
  const c = mount(t, [page(1, [ask("0"), ask("1")])], (message, state) => {
    if (message.action === "answer" && message.itemId === "0")
      state.rows = [
        page(1, [
          ask("0", {
            reviewState: "ready",
            answer: "否",
            source: "你的回答",
            editor: editor({ value: "No", valid: true, scope: "global" }),
          }),
          ask("1"),
        ]),
      ];
    return { ok: true };
  });
  const box = () => c.doc.querySelector(".console-scope input");
  await until(() => c.text().includes("Synthetic question 0"));
  box().click();
  await until(() => box().checked);
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, "global");
  await until(() => c.text().includes("Synthetic question 1"));
  // On the card the person withdrew the choice, and the page cleared the
  // answer: the item returns without the choice.
  c.update([page(1, [ask("0", { editor: editor({ version: 2 }) }), ask("1")])]);
  await settle();
  c.pass();
  c.key("ArrowLeft");
  await until(() => c.text().includes("Synthetic question 0"));
  await settle();
  assert.equal(box().checked, false, "the page's choice is shown");
  c.button("是").click();
  await until(() => c.sent("answer").length === 2);
  const [, again] = c.sent("answer");
  assert.equal(again.itemId, "0");
  assert.equal(again.payload.scope, undefined);
});
