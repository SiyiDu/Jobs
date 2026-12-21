import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

test("an unchecked required ARIA box blocks continuation until corrected", async (t) => {
  const w = new JSDOM(
    `<form><label>Application acknowledgement*
      <span role="checkbox" aria-label="Application acknowledgement" aria-checked="false" aria-required="true" tabindex="0"></span>
    </label></form><button id="next">Continue</button>`,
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
                value: false,
                source: "ai",
                questionZh: "申请确认",
                answerZh: "不同意",
                reasonZh: "测试回答",
              }),
            ),
          },
        };
      },
    },
  };
  mountReviewPanel(w);
  w.eval(pageSource);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });

  const root = w.document.querySelector("form"),
    node = root.querySelector("[role=checkbox]");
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
  });
  assert.equal(result, false);
  assert.equal(clicks, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].formDocument.fields[0].answer, "");
  assert.equal(w.JobsAIReview.canAutoConfirm(root), false);
  // A real correction uses the normal review writer, then continuation works.
  const state = w.JobsAIReview.remoteState(root);
  const answer = await w.JobsAIReview.remoteAnswer(
    root,
    state.id,
    state.items[0].itemId,
    { version: state.items[0].version, value: true },
    () => true,
  );
  assert.equal(answer.ok, true);
  assert.equal(await w.JobsAIReview.confirm(), true);
  assert.equal(clicks, 1);
});
