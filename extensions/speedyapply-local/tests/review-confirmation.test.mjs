import { uiSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const code = await uiSource(["review-view"]);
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
