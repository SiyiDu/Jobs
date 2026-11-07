import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";

const sources = await Promise.all(
  [
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "workday-controls",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);

async function fixture(
  t,
  { required = true, custom = false, value = false } = {},
) {
  const input = custom
    ? `<span role="checkbox" aria-label="Application acknowledgement" aria-checked="false" aria-required="${required}" tabindex="0"></span>`
    : `<input type="checkbox" aria-required="${required}">`;
  const w = new JSDOM(
    `<form><label>Application acknowledgement${required ? "*" : ""}${input}</label></form><button id="next">Continue</button>`,
    {
      url: "https://fixture.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  let clicks = 0;
  const requests = [],
    profile = { profileName: "Fixture" };
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile, tabId: 1 } };
        if (message.type !== "jobs:auto-answers") return {};
        requests.push(message);
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                kind: "answer",
                value,
                source: "ai",
                questionZh: "申请确认",
                answerZh: value ? "同意" : "不同意",
                reasonZh: "测试回答",
              }),
            ),
          },
        };
      },
    },
  };
  sources.forEach((source) => w.eval(source));
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  mountReviewPanel(w);
  const root = w.document.querySelector("form"),
    node = root.querySelector("input,[role=checkbox]");
  if (custom)
    node.onclick = () =>
      node.setAttribute(
        "aria-checked",
        String(node.getAttribute("aria-checked") !== "true"),
      );
  w.document.querySelector("#next").onclick = () => clicks++;
  const result = await w.JobsAutomatic.advance({
    root,
    profile,
    action: "next",
    selector: "#next",
    fill: !required
      ? async () => {
          const written = await w.JobsFormPipeline.write(
            node,
            { value },
            { decider: "binding:preference" },
          );
          assert.equal(written.ok, true);
        }
      : undefined,
  });
  return {
    w,
    root,
    node,
    result,
    requests,
    clicks: () => clicks,
    panel: () => w.document.querySelector("#jobs-ai-review")?.shadowRoot,
  };
}

for (const custom of [false, true]) {
  test(`${custom ? "ARIA" : "native"} required unchecked answer remains pending and names the missing requirement`, async (t) => {
    const f = await fixture(t, { custom });
    assert.equal(
      f.result,
      false,
      JSON.stringify({
        requests: f.requests,
        fields: f.w.JobsControlFields.create(f.w.document, () => f.root)
          .scan()
          .map((row) => row.public),
      }),
    );
    assert.equal(f.clicks(), 0);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].formDocument.fields[0].answer, "");
    assert.equal(f.requests[0].formContext[0].answer, "");
    assert.match(f.panel().textContent, /必填未答/);
    assert.doesNotMatch(f.panel().textContent, /已填 · 1/);
    assert.equal(f.w.JobsAIReview.canAutoConfirm(f.root), false);
    // A real correction uses the normal review writer, then continuation works.
    const state = f.w.JobsAIReview.remoteState(f.root);
    const answer = await f.w.JobsAIReview.remoteAnswer(
      f.root,
      state.id,
      state.items[0].itemId,
      { version: state.items[0].version, value: true },
      () => true,
    );
    assert.equal(answer.ok, true);
    assert.doesNotMatch(f.panel().textContent, /必填未答/);
    assert.equal(await f.w.JobsAIReview.confirm(), true);
    assert.equal(f.clicks(), 1);
  });
}

test("an optional checkbox can be answered false and continue", async (t) => {
  const f = await fixture(t, { required: false });
  assert.equal(f.result, true);
  assert.equal(f.clicks(), 1);
  assert.equal(f.w.JobsFormPipeline.outcome(f.node).by, "binding");
  assert.equal(f.node.checked, false);
});

test("a positive required checkbox answer is written and continues automatically", async (t) => {
  const f = await fixture(t, { value: true });
  assert.equal(f.result, true);
  assert.equal(f.node.checked, true);
  assert.equal(f.clicks(), 1);
});
