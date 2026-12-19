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

import { reviewSelection } from "../src/custom/automatic-flow.js";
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
