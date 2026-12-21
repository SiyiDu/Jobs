import { chooseAnswer } from "./helpers/choose-answer.mjs";

import test from "node:test";
import assert from "node:assert/strict";

import { menuFixture } from "./helpers/menu-fixtures.mjs";

test("manual input while a Bamboo menu opens cancels before any option is chosen rather than being ignored as our action", async () => {
  const h = menuFixture("bamboohr", { delay: 45 });
  try {
    const addListener = h.node.addEventListener.bind(h.node);
    let inputListener;
    h.node.addEventListener = (type, listener, ...args) => {
      if (type === "input") inputListener = listener;
      return addListener(type, listener, ...args);
    };
    const result = chooseAnswer(h.node, "Beta");
    await new Promise((resolve) => h.w.setTimeout(resolve, 20));
    assert.equal(typeof inputListener, "function");
    inputListener({ isTrusted: true });
    assert.equal(await result, null);
    assert(!h.trace.some((event) => event.includes(":option:click:")));
  } finally {
    h.close();
  }
});

test("ambiguous options fail and a click alone cannot confirm a choice", async () => {
  const type = "bamboohr";
  const ambiguous = menuFixture(type, { labels: ["Beta", "Beta"] }),
    noCommit = menuFixture(type, { commit: false, nativeBacking: false });
  try {
    assert.equal(await chooseAnswer(ambiguous.node, "Beta"), null);
    assert(!ambiguous.trace.some((value) => value.includes(":option:click:")));
    assert.equal(await chooseAnswer(noCommit.node, "Beta"), null);
    assert(
      noCommit.trace.some((value) => value.includes(":option:click:Beta")),
    );
    assert.equal(noCommit.api.value(noCommit.node), "");
    assert.equal(
      noCommit.api.describe(noCommit.node).commitState,
      "unconfirmed",
    );
    assert.equal(
      noCommit.w.JobsControlFields.completion(
        noCommit.w.JobsControlFields.create(noCommit.doc)
          .scan()
          .find((row) => row.node === noCommit.node).public,
      ),
      "unconfirmed",
    );
  } finally {
    ambiguous.close();
    noCommit.close();
  }
});

test("strict ADP cannot use an unrelated already open popup when its own popup is delayed", async () => {
  const h = menuFixture("adp", { autoOpen: false, waitTimeout: 1000 });
  try {
    h.popup("other", ["Beta"]);
    const pending = chooseAnswer(h.node, "Beta");
    await new Promise((resolve) => h.w.setTimeout(resolve, 0));
    assert(!h.trace.some((value) => value.includes(":option:click:")));
    h.popup("target", ["Alpha", "Beta"]);
    assert.equal(await pending, h.node);
    assert(!h.trace.some((value) => value.startsWith("other:option:")));
  } finally {
    h.close();
  }
});

test("an option probe waits for its own popup to disappear after Escape", async () => {
  const h = menuFixture("adp");
  try {
    const other = h.popup("other", ["Other"]);
    h.node.addEventListener("keyup", (event) => {
      if (event.key !== "Escape") return;
      const popup = h.doc.getElementById("target-menu");
      h.w.setTimeout(() => popup.remove(), 0);
    });
    const options = await h.api.readOptions(h.node);
    assert.equal(options.length, 2);
    assert.equal(h.doc.getElementById("target-menu"), null);
    assert.equal(h.doc.getElementById("other-menu"), other);
  } finally {
    h.close();
  }
});
