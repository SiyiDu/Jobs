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

test("only a resumed, unchanged blank with verified legacy wait metadata re-enters autofill", () => {
  const reason = "页面一直没有稳定，插件没有写这道题，请手动填写。";
  for (const resume of [true, false]) {
    const doc = new JSDOM("<form></form>").window.document;
    const rows = [],
      context = new Map();
    for (const [id, filled, meta] of [
      ["timeout", false, { reason, recoveryShape: "same", source: "unknown" }],
      [
        "choice",
        false,
        { reason: "请你选择", recoveryShape: "same", source: "unknown" },
      ],
      ["edited", true, { reason, recoveryShape: "same", source: "unknown" }],
      ["unverified", false, { reason, source: "unknown" }],
    ]) {
      const node = doc.createElement("input");
      node.id = id;
      node.setAttribute("data-jobs-ai-review", "needs-input");
      rows.push({ node, public: { required: true, filled } });
      context.set(node, meta);
    }
    const retained = [];
    recoverReview(
      { scan: () => rows },
      (row) => retained.push(row.node.id),
      context,
      resume,
    );
    assert.deepEqual(
      retained,
      resume
        ? ["choice", "edited", "unverified"]
        : ["timeout", "choice", "edited", "unverified"],
    );
    assert.equal(rows[0].node.hasAttribute("data-jobs-ai-review"), !resume);
  }
});
