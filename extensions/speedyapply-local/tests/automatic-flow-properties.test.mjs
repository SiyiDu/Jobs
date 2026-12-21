import test from "node:test";
import assert from "node:assert/strict";
import { reviewShape } from "../src/custom/automatic-field-policy.js";
import { reviewSelection } from "../src/custom/automatic-flow.js";

test("review checks the current answer without reusing confirmation after a new question", () => {
  const node = {};
  const original = {
    question: "Choice",
    type: "select",
    options: ["A"],
    required: true,
    description: "Choose",
  };
  const card = { shape: reviewShape({ public: original }) };
  for (const [change, answer, expected] of [
    [{}, "A", "accepted"],
    [{ question: "Other" }, "A", "changed"],
    [{ options: ["A", "B"] }, "A", "changed"],
    [{ type: "multi" }, "A", "changed"],
    [{ conditional: "Other" }, "A", "changed"],
    [{ required: false }, "", "optional"],
    [{}, "", "missing"],
    [{ invalid: true }, "A", "invalid"],
  ]) {
    const row = { node, public: { ...original, description: "", ...change } };
    const selection = reviewSelection(
      [node],
      { scan: () => [row], response: () => answer },
      { peek: () => ({ card }) },
      reviewShape,
    );
    const scenario = JSON.stringify({ change, answer });
    const missing = expected === "missing" || expected === "invalid";
    assert.deepEqual(
      selection.accepted,
      expected === "accepted" ? [node] : [],
      scenario,
    );
    assert.equal(selection.incomplete(false), missing, scenario);
    assert.equal(
      selection.incomplete(),
      missing || expected === "changed",
      scenario,
    );
  }
});
