import test from "node:test";
import assert from "node:assert/strict";
import {
  navigationAction,
  navigationStep,
} from "../src/custom/autofill-settings.js";

test("automatic next and final submission are independent for every combination", () => {
  for (const autoSubmit of [false, true]) {
    for (const autoClickNextPage of [false, true]) {
      const settings = { autoSubmit, autoClickNextPage };
      assert.equal(
        navigationAction(settings, "next"),
        autoClickNextPage ? "next" : "fill",
      );
      assert.equal(
        navigationAction(settings, "submit"),
        autoSubmit ? "submit" : "fill",
      );
      assert.deepEqual(navigationStep(settings, "next"), {
        action: autoClickNextPage ? "next" : "fill",
        stopBefore: "next",
      });
      assert.deepEqual(navigationStep(settings, "submit"), {
        action: autoSubmit ? "submit" : "fill",
        stopBefore: "submit",
      });
      assert.equal(navigationAction(settings, "unknown"), "fill");
    }
  }
  assert.equal(navigationAction({ autoSubmit: "false" }, "submit"), "fill");
  assert.equal(navigationAction(undefined, "next"), "fill");
  assert.equal(navigationAction(undefined, "submit"), "fill");
});
