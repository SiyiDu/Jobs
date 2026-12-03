import test from "node:test";
import assert from "node:assert/strict";
import {
  readyPhase,
  retainRunFailure,
  stoppedPhases,
} from "../src/custom/automatic-field-policy.js";
import { createFlow } from "../src/custom/automatic-flow.js";

// The phase and the navigation latch are the only inputs to the guards.
// Replay one shortest path to each reachable pair, then exercise every command.
test("every reachable fill phase preserves terminal states and the navigation latch", () => {
  const phases = [
    "created",
    "verifying",
    "filling",
    "scanning",
    "resolving",
    "writing",
    "review",
    "checking",
    "complete",
    "blocked",
    "cancelled",
    "navigation-attempted",
  ];
  const terminal = new Set([
    "complete",
    "blocked",
    "cancelled",
    "navigation-attempted",
  ]);
  const commands = [
    ...phases.map((phase) => ["move", phase]),
    ["navigate", "submit"],
    ["navigate", "next"],
    ["navigate", "fill"],
    ["block"],
    ["cancel"],
  ];
  const seen = new Set(["created/null"]),
    paths = [[]];
  for (const path of paths) {
    for (const command of commands) {
      const flow = createFlow();
      for (const [method, argument] of path) flow[method](argument);
      const before = flow.snapshot();
      const [method, argument] = command;
      let rejected = false;
      try {
        flow[method](argument);
      } catch (error) {
        assert.match(
          error.message,
          /Invalid fill transition|cannot be replayed/,
        );
        rejected = true;
      }
      const after = flow.snapshot();
      const context = JSON.stringify([...path, command]);
      if (method === "navigate") {
        const allowed =
          before.state === "checking" && ["next", "submit"].includes(argument);
        assert.equal(!rejected, allowed, context);
        if (allowed) assert.equal(after.navigation, argument, context);
      }
      if (rejected || terminal.has(before.state))
        assert.deepEqual(after, before, context);
      assert.equal(
        after.state === "navigation-attempted",
        after.navigation !== null,
        context,
      );
      if (after.navigation !== before.navigation)
        assert.equal(method, "navigate", context);
      const key = after.state + "/" + after.navigation;
      if (!seen.has(key)) {
        paths.push([...path, command]);
        seen.add(key);
      }
    }
  }
  assert.deepEqual(
    seen,
    new Set([
      ...phases
        .filter((p) => p !== "navigation-attempted")
        .map((p) => p + "/null"),
      "navigation-attempted/next",
      "navigation-attempted/submit",
    ]),
  );
});

test("the journal keeps the latest 80 transitions across every terminal exit", () => {
  for (const count of [0, 38, 39, 40, 81]) {
    for (const end of [
      (f) => f.cancel(),
      (f) => f.block(),
      (f) => f.move("complete"),
      (f) => f.navigate("next"),
      (f) => f.navigate("submit"),
    ]) {
      const events = [];
      const flow = createFlow((from, to) => events.push({ from, to }));
      flow.move("verifying");
      flow.move("checking");
      for (let cycle = 0; cycle < count; cycle++) {
        flow.move("review");
        flow.move("checking");
      }
      end(flow);
      const expected = events.slice(-80);
      assert.deepEqual(flow.snapshot().history, expected);
      flow.snapshot().history[0].to = "modified";
      assert.deepEqual(flow.snapshot().history, expected);
    }
  }
});

test("every passive completion preserves a held failure and names only the pending action", () => {
  const ready = [
    ["submit", "ready-submit"],
    ["next", "ready-next"],
    ["update-profile", "review-icims-profile-update"],
    ["register-profile", "review-icims-profile-registration"],
    [undefined, "page-complete"],
  ];
  for (const [stopBefore, message] of ready) {
    for (const action of ["fill", "next", "submit"]) {
      assert.equal(
        readyPhase({ action, stopBefore }),
        action === "fill" ? message : "page-complete",
      );
      for (const phase of [
        "plugin-error",
        "profile-unavailable",
        "review-unconfirmed",
        "submission-unconfirmed",
        "previously-confirmed",
      ]) {
        const run = { action, stopBefore, phase };
        assert.equal(readyPhase(run), phase);
        assert.equal(retainRunFailure(run, message), phase);
        assert.equal(retainRunFailure(run, "autofill-complete"), phase);
        assert.equal(retainRunFailure(run, "form-error"), "form-error");
      }
    }
    assert(stoppedPhases.has(message));
  }
});
