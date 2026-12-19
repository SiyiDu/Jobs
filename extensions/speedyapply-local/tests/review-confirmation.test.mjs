import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readRuntime } from "./helpers/runtime-source.mjs";

const code = await readRuntime("src/custom/review-view.js");
function fixture(t, act) {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  dom.window.chrome = { runtime: { id: "fixture" } };
  dom.window.eval(code);
  const view = dom.window.createReviewView();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  view.attach(host, host, () => host.remove());
  const data = {
    id: "review-1",
    title: "Review",
    action: "submit",
    items: [],
    canConfirm: true,
  };
  view.show(data, act);
  const shadow = () =>
    dom.window.document.querySelector("#jobs-ai-review")?.shadowRoot;
  return {
    view,
    data,
    shadow,
    button: () => shadow().querySelector("#confirm"),
    status: () => shadow().querySelector("#status").textContent,
    click: () =>
      shadow().querySelector("#confirm").onclick({ isTrusted: true }),
  };
}

test("draft sources are separate safe links and disappear after an edit", (t) => {
  const act = async () => ({ ok: true });
  const h = fixture(t, act);
  const row = {
    id: "summary-0",
    question: "Why?",
    answer: "A draft",
    reviewState: "pending",
    source: "提交前核对的草稿",
  };
  const sourceUrls = [
    "https://example.org/product",
    "javascript:alert(1)",
    "https://user@example.org",
    "not a URL",
  ];
  h.view.show({ ...h.data, items: [{ ...row, sourceUrls }] }, act);
  const links = h.shadow().querySelectorAll(".draft-sources a");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, sourceUrls[0]);
  assert.equal(links[0].rel, "noopener noreferrer");
  assert.equal(h.shadow().querySelector(".answer").textContent, row.answer);
  h.view.show({ ...h.data, items: [{ ...row, answer: "Edited" }] }, act);
  assert.equal(h.shadow().querySelector(".draft-sources"), null);
});

test("a rejected confirmation response shows the error and releases the grey button", async (t) => {
  let calls = 0;
  const h = fixture(t, async () => {
    calls++;
    return { error: "申请页面未响应，请检查后重试" };
  });
  h.click();
  await new Promise(setImmediate);
  assert.equal(h.button().disabled, false);
  assert.match(h.status(), /申请页面未响应/);
  assert.equal(calls, 1, "an error never retries confirmation automatically");
});

for (const failure of ["rejected message", "negative acknowledgement"])
  test(`confirmation recovers from ${failure} without a presentation update`, async (t) => {
    let calls = 0;
    const h = fixture(t, async () => {
      calls++;
      if (calls > 1) return { ok: true };
      if (failure === "rejected message") throw Error("Message channel closed");
      return { ok: false };
    });
    h.click();
    await new Promise(setImmediate);
    assert.equal(h.button().disabled, false);
    assert.match(h.status(), /确认.*(?:失败|未完成)/);
    assert.equal(calls, 1);
    h.click();
    await new Promise(setImmediate);
    assert.equal(calls, 2, "only another explicit click retries");
    assert.equal(
      h.button().disabled,
      true,
      "an accepted confirmation waits for the page update",
    );
  });

test("a pending confirmation stays locked through stale ready renders and sends only once", async (t) => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const act = async () => {
    calls++;
    return gate.promise;
  };
  const h = fixture(t, act);
  h.click();
  assert.equal(h.button().disabled, true);
  assert.match(h.status(), /正在确认答案/);
  h.view.show(h.data, act);
  h.click();
  assert.equal(calls, 1);
  gate.resolve({ ok: true });
  await new Promise(setImmediate);
  h.click();
  assert.equal(
    calls,
    1,
    "a successful acknowledgement cannot resend while the card is retiring",
  );
});

for (const replacement of ["another review", "disposed review"])
  test(`a late confirmation error cannot overwrite ${replacement}`, async (t) => {
    const gate = Promise.withResolvers(),
      h = fixture(t, () => gate.promise);
    h.click();
    h.view.show(
      replacement === "another review"
        ? { ...h.data, id: "review-2", status: "新的复查" }
        : null,
      async () => ({ ok: true }),
    );
    gate.resolve({ error: "旧请求失败" });
    await new Promise(setImmediate);
    if (replacement === "another review") {
      assert.equal(h.status(), "新的复查");
      assert.equal(h.button().disabled, false);
    } else assert.equal(h.shadow(), undefined);
  });

test("以后所有公司都这样答 is off by default, goes with the row's answer and alone resends the page answer", async (t) => {
  const calls = [],
    act = async (action, id, payload) => {
      calls.push([action, id, payload && { ...payload }]);
      return { ok: true };
    },
    h = fixture(t, act),
    editor = {
      kind: "buttons",
      options: [
        { value: "Yes", label: "Yes" },
        { value: "No", label: "No" },
      ],
      value: "Yes",
      version: 1,
      schemaVersion: 1,
      valid: true,
      disabled: false,
    },
    row = (patch = {}) => ({
      id: "q1",
      question: "Willing to relocate?",
      answer: "是",
      source: "依据档案",
      reviewState: "pending",
      editor: { ...editor, ...patch },
    }),
    settle = () => new Promise(setImmediate);
  h.view.show({ ...h.data, items: [row()] }, act);
  const choice = () => h.shadow().querySelector(".scope-choice button"),
    pressed = () => choice().getAttribute("aria-pressed");
  assert.equal(pressed(), "false");
  assert.equal(choice().textContent, "以后所有公司都这样答");
  h.shadow().querySelectorAll(".choice")[1].onclick({ isTrusted: true });
  await settle();
  choice().onclick({ isTrusted: false });
  await settle();
  assert.equal(calls.length, 1, "only the person's change counts");
  assert.equal(pressed(), "false");
  choice().onclick({ isTrusted: true });
  assert.equal(pressed(), "true");
  await settle();
  // The page acknowledges the choice; confirmation sends nothing more.
  h.view.show({ ...h.data, items: [row({ scope: "global" })] }, act);
  h.click();
  await settle();
  h.shadow().querySelectorAll(".choice")[0].onclick({ isTrusted: true });
  await settle();
  choice().onclick({ isTrusted: true });
  assert.equal(pressed(), "false");
  await settle();
  assert.deepEqual(calls, [
    ["answer", "q1", { value: "No", version: 1 }],
    [
      "answer",
      "q1",
      {
        value: "Yes",
        version: 1,
        acceptCurrent: true,
        scopeOnly: true,
        scope: "global",
      },
    ],
    ["confirm", undefined, { action: "submit" }],
    ["answer", "q1", { value: "Yes", version: 1, scope: "global" }],
    // A scope change alone never accepts the page's answer (scopeOnly).
    [
      "answer",
      "q1",
      { value: "Yes", version: 1, acceptCurrent: true, scopeOnly: true },
    ],
  ]);
});

test("the card's confirm keeps 以后所有公司都这样答 as the console last left it", async (t) => {
  // Regression: the card kept the choice it was drawn with, so its confirm
  // withdrew a console choice, or re-applied one withdrawn there.
  const calls = [],
    act = async (action, id, payload) => {
      calls.push([action, id, payload && { ...payload }]);
      return { ok: true };
    },
    h = fixture(t, act),
    row = (scope) => ({
      id: "q1",
      question: "Willing to relocate?",
      answer: "是",
      source: "依据档案",
      reviewState: "pending",
      editor: {
        kind: "buttons",
        options: [
          { value: "Yes", label: "Yes" },
          { value: "No", label: "No" },
        ],
        value: "Yes",
        version: 1,
        schemaVersion: 1,
        valid: true,
        disabled: false,
        ...(scope ? { scope } : {}),
      },
    }),
    settle = () => new Promise(setImmediate),
    pressed = () =>
      h
        .shadow()
        .querySelector(".scope-choice button")
        .getAttribute("aria-pressed");
  h.view.show({ ...h.data, items: [row()] }, act);
  // The console chooses all companies; the card shows it and keeps it.
  h.view.show({ ...h.data, items: [row("global")] }, act);
  assert.equal(pressed(), "true");
  h.click();
  await settle();
  assert.deepEqual(calls, [["confirm", undefined, { action: "submit" }]]);
  // A choice made on the card, then withdrawn in the console, stays withdrawn.
  calls.length = 0;
  h.view.show({ ...h.data, id: "review-2", items: [row()] }, act);
  h.shadow().querySelector(".scope-choice button").onclick({ isTrusted: true });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].scope, "global");
  h.view.show({ ...h.data, id: "review-2", items: [row("global")] }, act);
  h.view.show({ ...h.data, id: "review-2", items: [row()] }, act);
  assert.equal(pressed(), "false");
  h.click();
  await settle();
  assert.deepEqual(calls.slice(1), [
    ["confirm", undefined, { action: "submit" }],
  ]);
});

test("a reopened card shows the choice the page holds; option search rows have none", async (t) => {
  const act = async () => ({ ok: true }),
    h = fixture(t, act),
    items = [
      {
        id: "q1",
        question: "Willing to relocate?",
        answer: "是",
        source: "你的回答",
        reviewState: "ready",
        editor: {
          kind: "text",
          inputType: "text",
          value: "Yes",
          version: 1,
          schemaVersion: 1,
          valid: true,
          scope: "global",
        },
      },
      {
        id: "q2",
        question: "School",
        answer: "待补充",
        source: "待核对",
        reviewState: "pending",
        editor: { kind: "options", value: "" },
      },
    ];
  h.view.show({ ...h.data, items }, act);
  const rowFor = (question) =>
    [...h.shadow().querySelectorAll(".review-row")].find(
      (row) => row.querySelector(".question").textContent === question,
    );
  assert.equal(
    rowFor("Willing to relocate?")
      .querySelector(".scope-choice button")
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(rowFor("School").querySelector(".scope-choice"), null);
});

test("a failed response cannot override a newer page-level confirmation hold", async (t) => {
  const gate = Promise.withResolvers(),
    act = () => gate.promise,
    h = fixture(t, act);
  h.click();
  h.view.show({ ...h.data, canConfirm: false }, act);
  gate.resolve({ error: "申请页面已变化，请检查" });
  await new Promise(setImmediate);
  assert.equal(h.button().disabled, true);
  assert.match(h.status(), /申请页面已变化/);
});

test("saved-answer confirmation shows the employer question and the change beside the answer", (t) => {
  const act = async () => ({ ok: true });
  const h = fixture(t, act);
  const item = {
    id: "one",
    question: "已保存的回答",
    originalQuestion: "Could you legally begin work immediately?",
    source: "待你确认",
    savedAnswerConfirmation: true,
    answer: "是",
    reviewState: "pending",
    reason: "上次确认后，工作许可资料已变动。",
  };
  h.view.show({ ...h.data, items: [item] }, act);
  assert.equal(
    h.shadow().querySelector(".question").textContent,
    item.originalQuestion,
  );
  assert.equal(
    h.shadow().querySelector(".input-hint").textContent,
    item.reason,
  );
  h.view.show(
    {
      ...h.data,
      items: [{ ...item, source: "已保存回答", reviewState: "ready" }],
    },
    act,
  );
  assert.equal(h.shadow().querySelector(".input-hint").textContent, "");
});
