import test from "node:test";
import assert from "node:assert/strict";
import { createRunState } from "../src/custom/run-state.js";
const root = { ownerDocument: { defaultView: { AbortController } } };
test("cancellation cannot erase an attempted navigation or authorize a replay", () => {
  const { flow, controller } = createRunState(root);
  flow.move("verifying");
  flow.move("checking");
  flow.navigate("submit");
  controller.abort("pagehide");
  assert.equal(flow.snapshot().navigation, "submit");
  assert.throws(() => flow.navigate("submit"));
});
