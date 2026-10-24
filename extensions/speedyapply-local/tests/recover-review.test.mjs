import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { recoverReview } from "../src/custom/recover-review.js";

test("recovery after a restart keeps settled answers settled", () => {
  const { document } = new JSDOM(
    '<input id="a" data-jobs-ai-review="filled"><input id="b" data-jobs-ai-review="confirm"><input id="c" data-jobs-ai-review="">',
  ).window;
  const rows = ["a", "b", "c"].map((id) => ({
    node: document.getElementById(id),
    public: { required: true, filled: true },
  }));
  const added = [];
  recoverReview({ scan: () => rows }, (row, options) =>
    added.push([row.node.id, options.needsConfirmation]),
  );
  assert.deepEqual(added, [
    ["a", false],
    ["b", true],
    ["c", true],
  ]);
});
