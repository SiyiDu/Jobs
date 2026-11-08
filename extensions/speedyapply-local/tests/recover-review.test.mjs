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

test("recovery discards stale optional blank cards while retaining answers and real blockers", () => {
  const states = [
    ["optional", { required: false, filled: false }],
    ["answer", { required: false, filled: true }],
    ["required", { required: true, filled: false }],
    ["invalid", { required: false, filled: false, invalid: true }],
    ["unknown", { required: false, filled: false, requiredKnown: false }],
  ];
  const { document } = new JSDOM(
    states
      .map(
        ([id]) =>
          `<input id="${id}" data-jobs-ai-review="missing" data-jobs-review-pending>`,
      )
      .join(""),
  ).window;
  const rows = states.map(([id, field]) => ({
    node: document.getElementById(id),
    public: { requiredKnown: true, invalid: false, ...field },
  }));
  const added = [];
  recoverReview({ scan: () => rows }, (row) => added.push(row.node.id));
  assert.deepEqual(added, ["answer", "required", "invalid", "unknown"]);
  assert.equal(
    document.getElementById("optional").hasAttribute("data-jobs-ai-review"),
    false,
  );
  assert.equal(
    document
      .getElementById("optional")
      .hasAttribute("data-jobs-review-pending"),
    false,
  );
});
