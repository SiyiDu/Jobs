import test from "node:test";
import assert from "node:assert/strict";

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
