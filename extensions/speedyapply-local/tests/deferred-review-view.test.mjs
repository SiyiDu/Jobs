import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { createOperatorState } from "../src/custom/operator-state.js";

const pageSource = await fixtureSource(["page-review"]);
const gate = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function fixture(loadView, child = false) {
  const top = new JSDOM("<body><iframe></iframe></body>", {
    url: "https://fixture.test/apply",
    runScripts: "outside-only",
  }).window;
  const w = child ? top.document.querySelector("iframe").contentWindow : top;
  w.chrome = {
    runtime: { getURL: (path) => "chrome-extension://fixture/" + path },
  };
  w.eval(pageSource);
  const operator = createOperatorState();
  operator.update({ mode: "person", epoch: "person" });
  const page = w.createPageReview({
    operator,
    loadView,
    claim: async () => operator.update({ mode: "page-tool", epoch: "claim" }),
  });
  return {
    w,
    operator,
    page,
    close: () => {
      page.dispose();
      top.close();
    },
  };
}
const data = (id) => ({ id, items: [], canConfirm: true });
function viewRecorder() {
  const calls = [],
    renders = [];
  return {
    calls,
    renders,
    create: () => {
      calls.push("create");
      return {
        attach: () => calls.push("attach"),
        expand: () => calls.push("expand"),
        show: (value, action) => renders.push({ value, action }),
      };
    },
  };
}
test("late UI loading renders only the latest review and stale callbacks never target its successor", async () => {
  const pending = gate(),
    view = viewRecorder(),
    actions = [];
  let loads = 0;
  const h = fixture(() => {
    loads++;
    return pending.promise;
  });
  try {
    h.page.show(data("old"), () => actions.push("old"));
    await turn();
    assert.equal(loads, 0, "person review uses the side panel");
    h.operator.update({ mode: "page-tool", epoch: "agent" });
    await turn();
    h.page.show(data("latest"), () => actions.push("latest"));
    pending.resolve(view.create);
    await turn();
    assert.equal(loads, 1);
    assert.equal(view.renders.at(-1).value.id, "latest");
    assert(!view.renders.some((render) => render.value?.id === "old"));
    const stale = view.renders.at(-1).action;
    h.page.show(data("successor"), () => actions.push("successor"));
    assert((await stale("confirm")).error);
    assert.deepEqual(actions, []);
    await view.renders.at(-1).action("confirm");
    assert.deepEqual(actions, ["successor"]);
  } finally {
    h.close();
  }
});
test("failed UI loading leaves the review guarded and an explicit retry can mount it", async () => {
  const view = viewRecorder();
  let attempts = 0;
  const h = fixture(async () => {
    if (++attempts === 1) throw Error("Module unavailable");
    return view.create;
  });
  try {
    h.operator.update({ mode: "page-tool", epoch: "agent" });
    h.page.show(data("review"), () => {});
    await turn();
    const toggle = h.w.document
      .querySelector("[data-jobs-operator]")
      .shadowRoot.querySelector("button");
    assert.equal(toggle.textContent, "重试补答");
    assert.equal(attempts, 1);
    h.page.status({ id: "status", text: "waiting" });
    await turn();
    assert.equal(attempts, 1);
    await toggle.onclick({ isTrusted: true });
    await turn();
    assert.equal(attempts, 2);
    assert.equal(view.renders.at(-1).value.id, "review");
  } finally {
    h.close();
  }
});
