import test from "node:test";
import assert from "node:assert/strict";
import { reviewAnswer } from "../src/custom/completion-issues.js";
test("all review surfaces preserve version and scope on blanks and accepted values", () => {
  const item = { canKeepBlank: true, editor: { version: 4 } };
  for (const value of ["", []])
    assert.deepEqual(reviewAnswer(item, value, 2, { globalScope: true }), {
      value,
      version: 4,
      acceptCurrent: true,
    });
  assert.deepEqual(
    reviewAnswer(item, "", 2, { scopeOnly: true, globalScope: true }),
    { value: "", version: 2, scopeOnly: true, scope: "global" },
  );
  assert.deepEqual(reviewAnswer(item, "typed", 2, { globalScope: true }), {
    value: "typed",
    version: 2,
    scope: "global",
  });
});

import {
  reviewSelection,
  reviewDisposition,
} from "../src/custom/automatic-flow.js";
test("a replaced, invalid, or changed review row never advances from a stale scan", () => {
  const node = {};
  let rows = [{ node, public: { required: true }, shape: 1 }];
  const review = reviewSelection(
    [node],
    { scan: () => rows, response: () => true },
    { peek: () => ({ card: { shape: 1 } }) },
    (r) => r.shape,
  );
  assert.deepEqual(review.accepted, [node]);
  assert.equal(review.incomplete(), false);
  rows[0].shape = 2;
  assert(review.incomplete());
  assert(!review.incomplete(false));
  rows[0].public.invalid = true;
  assert(review.incomplete(false));
  rows = [];
  assert(review.incomplete());
});

test("review preserves the dialog, newly discovered work and manual handoff in order", () => {
  const state = {
    rows: [{ public: { required: true } }],
    dialog: true,
    blockers: [],
    errors: [],
  };
  const decision = (automatic) =>
    reviewDisposition(
      state,
      () => true,
      true,
      () => false,
      automatic,
    );
  assert.equal(decision(true), "dialog");
  state.dialog = false;
  assert.equal(decision(false), "resume");
  state.rows = [];
  state.errors.push("invalid");
  assert.equal(decision(true), "hold");
  assert.equal(decision(false), "handoff");
  state.errors = [];
  assert.equal(decision(false), "accept");
});
test("approval rechecks ledger ownership before renewing a saved answer", () => {
  const node = {};
  const record = { decider: "ai", card: { shape: 1, reconfirm: { id: 2 } } };
  const review = reviewSelection(
    [node],
    { scan: () => [{ node, public: {} }], response: () => true },
    { peek: () => record },
    () => 1,
  );
  assert.deepEqual(review.renewals(), [{ node, id: 2 }]);
  record.taken = true;
  assert.deepEqual(review.renewals(), []);
});
