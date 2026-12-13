import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readRuntime } from "./helpers/runtime-source.mjs";
import { createOperatorState } from "../src/custom/operator-state.js";

test("a replaced body retains the same review editor and disposal never resurrects it", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  const w = dom.window;
  w.chrome = { runtime: { getURL: (path) => path } };
  w.eval(await readRuntime("src/custom/page-review.js"));
  const operator = createOperatorState();
  operator.update({ mode: "agent", epoch: "one" });
  let mounts = 0;
  const page = w.createPageReview({
    operator,
    claim: async () => {},
    loadView: async () => () => ({
      attach(host, container) {
        mounts++;
        container.textContent = "Uncommitted editor draft";
      },
      show() {},
      expand() {},
    }),
  });
  page.show({ id: "review", items: [] }, async () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  const host = w.document.querySelector("[data-jobs-operator]");
  w.document.body.replaceWith(w.document.createElement("body"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(w.document.querySelector("[data-jobs-operator]"), host);
  assert.match(host.shadowRoot.textContent, /Uncommitted editor draft/);
  assert.equal(mounts, 1);
  page.dispose();
  w.document.body.append(w.document.createElement("div"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(w.document.querySelector("[data-jobs-operator]"), null);
  w.close();
});

test("reloaded page review retires its predecessor and disables a legacy handle", async (t) => {
  const dom = new JSDOM(
    '<body><aside data-jobs-operator="true"></aside></body>',
    { runScripts: "outside-only" },
  );
  const w = dom.window;
  t.after(() => w.close());
  w.chrome = { runtime: { getURL: (path) => path } };
  w.eval(await readRuntime("src/custom/page-review.js"));
  const options = { operator: createOperatorState(), claim: async () => {} };
  const active = () =>
    w.document.querySelector('aside[data-jobs-operator="true"]');
  const legacy = active();
  const firstReview = w.createPageReview(options);
  const first = active();
  const replacement = w.createPageReview(options);
  const second = active();
  await Promise.resolve();
  assert.equal(legacy.getAttribute("aria-hidden"), "true");
  assert.equal(legacy.style.display, "none");
  assert.equal(first.isConnected, false);
  assert.notEqual(second, first);
  assert.equal(
    w.document.querySelectorAll('aside[data-jobs-operator="true"]').length,
    1,
  );
  firstReview.dispose();
  replacement.dispose();
});

test("page and panel share one editor; reads never claim control and writes cannot learn", async () => {
  const dom = new JSDOM("<body><form><input value='existing'></form></body>", {
    url: "https://jobs.ashbyhq.com/example/role",
    runScripts: "outside-only",
  });
  const { document } = dom.window;
  dom.window.chrome = {
    runtime: {
      id: "fixture",
      getURL: (path) => "chrome-extension://fixture/" + path,
    },
  };
  dom.window.eval(await readRuntime("src/custom/page-review.js"));
  const { createPageReview } = dom.window;
  const operator = createOperatorState(),
    claims = [],
    actions = [];
  operator.update({ mode: "person", epoch: "initial" });
  const page = createPageReview({
    operator,
    claim: async (mode) => {
      claims.push(mode);
      operator.update({ mode, epoch: "agent-" + claims.length });
    },
  });
  const data = {
    id: "review-1",
    title: "补答",
    status: "检查后继续",
    canConfirm: true,
    items: [
      {
        id: "field-1",
        question: "Synthetic preference",
        answer: "Draft",
        source: "AI",
        reason: "Synthetic AI rationale retained for review",
        reviewState: "ready",
        canTranslate: true,
      },
    ],
  };
  try {
    page.status(
      { id: "status", text: "Ready", canFill: true },
      async (action) => {
        actions.push(action);
        return { ok: true };
      },
    );
    page.show(data, async (action) => {
      actions.push(action);
      return { ok: true };
    });
    const host = document.querySelector("[data-jobs-operator]");
    assert.equal(host.shadowRoot.querySelector(".review").hidden, true);
    // Person mode is a corner mark; browser-tool operators find it by name.
    assert.equal(
      host.shadowRoot.querySelector("button").getAttribute("aria-label"),
      "AI 接手",
    );
    assert.equal(claims.length, 0, "a status read never changes ownership");
    await host.shadowRoot.querySelector("button").onclick({ isTrusted: true });
    assert.equal(operator.read().mode, "page-tool");
    assert.equal(operator.canLearn(), false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const review = host.shadowRoot.querySelector("#jobs-ai-review").shadowRoot;
    assert.equal(
      review.querySelector(".evidence").textContent,
      data.items[0].reason,
    );
    assert.equal(
      review.querySelector("link").getAttribute("href"),
      "chrome-extension://fixture/custom/popup.css",
    );
    const before = claims.length;
    const summary = review.querySelector('[data-group="ready"] summary');
    summary.onclick({ isTrusted: false });
    assert.deepEqual(actions, []);
    summary.onclick({ isTrusted: true });
    assert.equal(actions.pop(), "translate");
    assert.equal(
      claims.length,
      before,
      "reading translations never claims control",
    );
    review.querySelector("#confirm").onclick({ isTrusted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(actions, ["confirm"]);
    assert(claims.every((mode) => mode === "page-tool"));
    page.show(null);
    const prepare = [...host.shadowRoot.querySelectorAll("button")].find(
      (button) => button.textContent === "准备本页回答",
    );
    assert.equal(prepare.hidden, false);
    await prepare.onclick({ isTrusted: true });
    assert.deepEqual(actions, ["confirm", "draft"]);
    operator.update({ mode: "person", epoch: "hand-back" });
    await prepare.onclick({ isTrusted: true });
    assert.deepEqual(actions, ["confirm", "draft"]);
    assert.equal(host.shadowRoot.querySelector("#jobs-ai-review"), null);
    assert.equal(document.querySelector("form input").value, "existing");
  } finally {
    page.dispose();
    dom.window.close();
  }
});
