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
const textAsk = (id, extra = {}) =>
  ask(id, {
    answer: "待补充",
    editor: editor({ kind: "text", inputType: "text", value: "" }),
    ...extra,
  });
const done = (id, extra = {}) =>
  ask(id, {
    reviewState: "ready",
    answer: "是",
    source: "你的回答",
    editor: editor({ value: "Yes", valid: true }),
    ...extra,
  });
const page = (tabId, items, data = {}, extra = {}) => ({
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
  ...extra,
});
// A page without a review: the run is filling it.
const working = (tabId, extra = {}) =>
  page(
    tabId,
    [],
    {},
    {
      review: null,
      reviewPending: false,
      status: { id: "s" + tabId, phase: "in-progress", text: "正在填写" },
      ...extra,
    },
  );

function mount(t, initial, act = () => ({ ok: true })) {
  const w = new JSDOM('<div id="console-test"></div>', {
    url: "chrome-extension://jobs/console.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  }).window;
  const state = { rows: initial, commands: [] };
  const changed = event(),
    removed = event();
  w.chrome = {
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: changed,
      sendMessage: async (message) => {
        if (message.type === "jobs:console-read")
          return { data: { tabs: structuredClone(state.rows) } };
        state.commands.push(structuredClone(message));
        return act(message, state);
      },
    },
    tabs: { onRemoved: removed, onUpdated: event() },
  };
  w.eval(
    "globalThis.CSS ||= {escape: value=>String(value), supports:()=>false}; globalThis.matchMedia ||= ()=>({matches:false,addEventListener(){},removeEventListener(){}}); globalThis.ResizeObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.IntersectionObserver ||= class {observe(){} unobserve(){} disconnect(){}}; globalThis.requestAnimationFrame ||= callback=>setTimeout(callback,0); globalThis.cancelAnimationFrame ||= clearTimeout; HTMLElement.prototype.getAnimations ||= ()=>[]; HTMLElement.prototype.scrollIntoView ||= ()=>{};",
  );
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
    title: () => card()?.querySelector(".console-card-title")?.textContent,
    text: () => card()?.textContent || "",
    active: () =>
      card()?.querySelector('.console-question[data-active="true"]')
        ?.textContent || "",
    // Rows change on the worker, then the page announces it.
    update(rows) {
      state.rows = rows;
      changed.emit({ type: "jobs:panel-changed" }, { id: "jobs" });
    },
    close(tabId) {
      state.rows = state.rows.filter((row) => row.tabId !== tabId);
      removed.emit(tabId, {});
    },
    key(key, target = doc.body) {
      for (const type of ["keydown", "keyup"])
        target.dispatchEvent(
          new w.KeyboardEvent(type, { key, bubbles: true, cancelable: true }),
        );
    },
    button: (label) =>
      [...doc.querySelectorAll("button")].find((value) =>
        value.textContent.includes(label),
      ),
    listItem: (label) =>
      [...doc.querySelectorAll(".console-list-item")].find((value) =>
        value.textContent.includes(label),
      ),
    footer: () => doc.querySelector(".console-card-footer button"),
    scope: () => doc.querySelector(".console-scope input"),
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
// Long enough for a refresh to land and its effects to run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 250));
const notice = (c) => c.doc.querySelector(".console-notice")?.textContent || "";

test("only expanding the settled section asks its review to translate", async (t) => {
  const c = mount(t, [page(1, [ask("0"), done("1", { canTranslate: true })])]);
  const summary = () => c.doc.querySelector(".console-settled summary");
  await until(summary);
  assert.equal(c.sent().length, 0);
  summary().click();
  await until(() => c.sent("translate").length === 1);
  assert.equal(c.sent("translate")[0].tabId, 1);
  summary().click();
  assert.equal(c.sent().length, 1);
  c.update([page(1, [ask("0"), done("1", { question: "之前的回答" })])]);
  await until(() => c.text().includes("之前的回答"));
  summary().click();
  assert.equal(c.sent().length, 1);
});

test("the console keeps the field description below a translated question", async (t) => {
  const description = "Which session can you attend?";
  const c = mount(t, [
    page(1, [ask("0", { originalQuestion: "Session", description })]),
  ]);
  await until(() => c.active().includes("Synthetic question 0"));
  const heading = c.card().querySelector(".console-question-head");
  assert.equal(
    heading.querySelector(".console-question-original").textContent,
    "Session",
  );
  assert.equal(
    heading.querySelector(".question-description").textContent,
    description,
  );
});

test("a refresh, another page's change and a reload keep the selected page, its question and the focus", async (t) => {
  const first = [textAsk("0"), textAsk("1")];
  const c = mount(t, [page(1, first), working(2)]);
  await until(() => /Synthetic role 1/.test(c.title() || ""));
  assert.match(c.active(), /Synthetic question 0/);
  const jump = c.button("跳到网页");
  jump.focus();
  // A plain refresh.
  c.update([page(1, first), working(2)]);
  await settle();
  // The page settles the active question by itself: it stays active.
  c.update([page(1, [done("0"), textAsk("1")]), working(2)]);
  await settle();
  assert.match(c.title(), /Synthetic role 1/);
  assert.match(c.active(), /Synthetic question 0/);
  // Another page gains a review and sorts first.
  c.update([
    page(2, [ask("5"), ask("6")], {}, { windowId: 0 }),
    page(1, [done("0"), textAsk("1")]),
  ]);
  await until(() => /2 题/.test(c.listItem("Synthetic role 2").textContent));
  assert.match(c.title(), /Synthetic role 1/);
  assert.match(c.active(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, jump, "focus stays where it was");
  // The page reloads: its records are cleared for a moment.
  c.update([page(2, [ask("5"), ask("6")], {}, { windowId: 0 })]);
  await until(() => c.text().includes("页面正在加载…"));
  assert.match(c.title(), /Synthetic role 1/);
  assert.match(c.active(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, jump);
  // It comes back under a new review id.
  const back = page(1, [done("0"), textAsk("1")]);
  back.review.id = back.review.data.id = "r1-reloaded";
  c.update([page(2, [ask("5"), ask("6")], {}, { windowId: 0 }), back]);
  await until(() => !c.text().includes("页面正在加载…"));
  assert.match(c.title(), /Synthetic role 1/);
  assert.match(c.active(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, jump);
  // The active question is gone: the next one is shown, the focus stays.
  c.update([
    page(2, [ask("5"), ask("6")], {}, { windowId: 0 }),
    page(1, [textAsk("1")]),
  ]);
  await until(() => /Synthetic question 1/.test(c.active()));
  assert.equal(c.doc.activeElement, jump, "a vanished question moves no focus");
  assert.equal(c.sent().length, 0, "nothing was sent to any page");
});

test("another page's new review never takes over the page the person reads", async (t) => {
  const c = mount(t, [working(1), working(2)]);
  await until(() => /Synthetic role 1/.test(c.title() || ""));
  // The person tabbed to the other page's entry, which then moves up.
  const item = c.listItem("Synthetic role 2");
  item.focus();
  c.update([page(2, [ask("0")], {}, { windowId: 0 }), working(1)]);
  await until(() => /1 题/.test(c.listItem("Synthetic role 2").textContent));
  await settle();
  assert.match(c.title(), /Synthetic role 1/);
  assert.equal(
    c.listItem("Synthetic role 1").getAttribute("aria-current"),
    "true",
  );
  assert.equal(c.listItem("Synthetic role 2"), item);
  assert.equal(c.doc.activeElement, item, "the moved list entry keeps focus");
  // The person's own choice moves.
  item.click();
  await until(() => /Synthetic role 2/.test(c.title() || ""));
});

test("closing the selected tab moves to another page without taking the focus", async (t) => {
  const c = mount(t, [page(1, [ask("0")]), page(2, [textAsk("0")])]);
  await until(() => /Synthetic role 1/.test(c.title() || ""));
  const refresh = c.button("刷新");
  refresh.focus();
  c.close(1);
  await until(() => /Synthetic role 2/.test(c.title() || ""));
  await settle();
  assert(!c.text().includes("页面正在加载…"));
  assert.match(c.active(), /Synthetic question 0/);
  assert.equal(c.doc.activeElement, refresh);
});

test("Enter and key presses never confirm a submit; a click does and names the step", async (t) => {
  const keyAnswers = [
    {
      fieldId: "f9",
      question: "Synthetic sponsorship question",
      answer: "否",
      source: "依据档案",
      onCard: false,
    },
  ];
  const c = mount(t, [page(1, [done("0")], { action: "submit", keyAnswers })]);
  await until(() => !!c.button("确认并提交"));
  await settle();
  c.key("Enter");
  await until(() => /提交只能用鼠标点击/.test(notice(c)));
  assert.equal(c.sent("confirm").length, 0, "Enter never submits");
  const facts = c.doc.querySelector('[aria-label="将要提交"]').textContent;
  assert.match(facts, /Fixture company 1/);
  assert.match(facts, /Synthetic role 1/);
  assert.match(facts, /Synthetic Profile/);
  const key = c.doc.querySelector('[aria-label="关键答案"]').textContent;
  assert.match(key, /Synthetic sponsorship question\s*→\s*否\s*· 依据档案/);
  const submit = c.footer();
  assert.match(submit.textContent, /确认并提交/);
  assert.doesNotMatch(
    c.doc.querySelector(".console-card-footer").textContent,
    /按 Enter 确认/,
  );
  submit.focus();
  c.key("Enter", submit);
  c.key(" ", submit);
  await settle();
  assert.equal(c.sent("confirm").length, 0, "a key on the button is ignored");
  submit.click();
  await until(() => c.sent("confirm").length === 1);
  assert.deepEqual(c.sent("confirm")[0].payload, {
    action: "submit",
    keyboard: false,
  });
});

test("Enter confirms a page that does not submit and says it came from a key; refusals are shown", async (t) => {
  const replies = [
    { ok: false, added: 2 },
    { error: "下一步会提交申请，请核对后用鼠标点击确认。" },
    { ok: true },
  ];
  const next = (items) =>
    page(1, items, {
      action: "next",
      keyAnswers: [
        {
          fieldId: "f3",
          question: "Synthetic work authorization question",
          answer: "是",
          source: "你的回答",
          onCard: true,
        },
      ],
    });
  const c = mount(t, [next([ask("0")])], (message, state) => {
    if (message.action === "confirm") return replies.shift();
    state.rows = [next([done("0")])];
    return { ok: true };
  });
  await until(() => !!c.button("确认并进入下一页"));
  assert.match(
    c.doc.querySelector('[aria-label="关键答案"]').textContent,
    /Synthetic work authorization question/,
  );
  await settle();
  // The last answer leaves the focus alone; the confirm button never takes it.
  c.key("1");
  await until(() => c.sent("answer").length === 1);
  c.update(c.state.rows);
  await until(() => /确认并进入下一页$/.test(c.footer().textContent));
  await settle();
  assert.notEqual(c.doc.activeElement, c.footer());
  assert.equal(c.doc.activeElement, c.doc.body);
  c.key("Enter");
  await until(() => c.sent("confirm").length === 1);
  assert.deepEqual(c.sent("confirm")[0].payload, {
    action: "next",
    keyboard: true,
  });
  await until(() => notice(c).includes("网页新出现 2 道题"));
  c.key("Enter");
  await until(() => notice(c).includes("下一步会提交申请"));
  c.button("确认并进入下一页").click();
  await until(() => c.sent("confirm").length === 3);
  assert.equal(c.sent("confirm")[2].payload.keyboard, false);
});

test("以后所有公司都这样答 sends a global answer when ticked and then follows the page's choice", async (t) => {
  const c = mount(t, [page(1, [ask("0")])], (message, state) => {
    // The page keeps the answer but shows no all-companies choice.
    if (message.action === "answer")
      state.rows = [page(1, [done("0", { answer: "否" })])];
    return { ok: true };
  });
  await until(() => !!c.scope());
  // With 自动下一题 off the answered question stays the active one.
  c.button("自动下一题：开").click();
  await until(() => !!c.button("自动下一题：关"));
  assert.equal(c.scope().checked, false);
  c.scope().click();
  await until(() => c.scope().checked);
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, "global");
  assert.equal(c.sent("answer")[0].payload.value, "No");
  // The sent tick is dropped; the page's own choice shows again.
  c.update(c.state.rows);
  await until(() => /否/.test(c.active()) && !c.scope().checked);
  c.button("是").click();
  await until(() => c.sent("answer").length === 2);
  assert.equal(c.sent("answer")[1].payload.scope, undefined);
});

test("a local tick yields to the page once the page shows the same choice", async (t) => {
  const c = mount(t, [page(1, [ask("0")])]);
  await until(() => !!c.scope());
  c.scope().click();
  await until(() => c.scope().checked);
  // Another surface makes the same choice, then withdraws it.
  c.update([page(1, [ask("0", { editor: editor({ scope: "global" }) })])]);
  await settle();
  assert.equal(c.scope().checked, true);
  c.update([page(1, [ask("0", { editor: editor({ version: 2 }) })])]);
  await until(() => !c.scope().checked, "the withdrawn choice is shown");
  c.button("否").click();
  await until(() => c.sent("answer").length === 1);
  assert.equal(c.sent("answer")[0].payload.scope, undefined);
});

test("background activity folds while reviews are waiting and stays reachable", async (t) => {
  const c = mount(t, [
    page(1, [textAsk("0")]),
    working(2),
    working(3),
    working(4),
  ]);
  const list = () => c.doc.querySelectorAll(".console-list-item");
  await until(() => list().length === 1);
  c.doc.querySelector(".console-list [aria-expanded]").click();
  await until(() => list().length === 4);
});
