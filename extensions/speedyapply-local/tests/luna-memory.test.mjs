import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const memoryCode = await formSource([
  "manual-answer",
  "workday-controls",
  "job-match",
]);
function setup(enabled = true) {
  const dom = new JSDOM(
    "<form><label>Why this team?<textarea></textarea></label></form>",
    {
      url: "https://jobs.ashbyhq.com/fixture/role/application",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    saved = [],
    ports = [],
    states = [],
    errors = [],
    node = w.document.querySelector("textarea");
  w.chrome = {
    runtime: {
      connect() {
        const port = {
          onMessage: {
            addListener(fn) {
              port.receive = fn;
            },
          },
          onDisconnect: {
            addListener(fn) {
              port.lost = fn;
            },
          },
          postMessage(msg) {
            port.request = msg;
          },
          disconnect() {
            port.disconnected = true;
          },
        };
        ports.push(port);
        return port;
      },
    },
  };
  w.eval(memoryCode);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  w.JobsAnswerMemory.start(w.document, enabled, (rows) => saved.push(...rows));
  w.testNode = node;
  w.setState = (state) => states.push(state);
  w.setError = (error) => errors.push(error);
  w.generate = () =>
    w.JobsManualAnswer.start(node, {
      prompt: "Why this team?",
      additionalContext: "",
      onState: w.setState,
      onError: w.setError,
      onComplete: () => {},
    });
  return {
    w,
    node,
    saved,
    ports,
    states,
    errors,
    generate: () => w.generate(),
    close: () => dom.window.close(),
  };
}

test("actual Luna error restores prior text and never learns the partial answer or error message", () => {
  const h = setup();
  try {
    h.node.value = "Original";
    h.generate();
    const port = h.ports[0];
    port.receive({ type: "STREAM_UPDATE", text: "Partial" });
    port.receive({ type: "STREAM_ERROR", error: "需要你确认：缺少个人事实" });
    assert.equal(h.node.value, "Original");
    assert.equal(h.saved.length, 0);
    assert.equal(h.states.at(-1), "error");
    assert.equal(h.errors.at(-1), "需要你确认：缺少个人事实");
    assert(port.disconnected);
  } finally {
    h.close();
  }
});

test("late success and failure cannot overwrite text edited while Generate Answer is pending", async () => {
  for (const type of ["STREAM_UPDATE", "STREAM_ERROR", "STREAM_END"]) {
    const h = setup();
    try {
      h.node.value = "Original";
      h.generate();
      const port = h.ports[0];
      h.node.value = "User correction";
      h.node.dispatchEvent(new h.w.Event("input", { bubbles: true }));
      await port.receive({
        type,
        text: "Old model answer",
        error: "Old error",
        source: "suggestion",
      });
      assert.equal(h.node.value, "User correction");
      assert.equal(h.saved.length, 0);
      assert(port.disconnected);
    } finally {
      h.close();
    }
  }
});

test("a final generated answer follows the retained textarea but never writes a second time", async (t) => {
  const h = setup();
  t.after(h.close);
  h.generate();
  const port = h.ports[0];
  await port.receive({ type: "STREAM_UPDATE", text: "Final draft" });
  let writes = 0;
  h.node.addEventListener(
    "focusout",
    () => {
      const next = h.node.cloneNode(true);
      next.value = h.node.value;
      next.addEventListener("input", () => writes++);
      h.node.replaceWith(next);
    },
    { once: true },
  );
  await port.receive({ type: "STREAM_END", source: "suggestion" });
  const next = h.w.document.querySelector("textarea");
  assert.notEqual(next, h.node);
  assert.equal(next.getAttribute("data-jobs-answer-source"), "suggestion");
  assert.equal(h.states.at(-1), "finished");
  assert.equal(writes, 0);
});
