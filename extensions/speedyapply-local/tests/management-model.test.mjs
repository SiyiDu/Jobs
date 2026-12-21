import { JobsManagementModel as m } from "../src/custom/management-model.js";
import test from "node:test";
import assert from "node:assert/strict";

const responseKey = "jobsResponses:00000000-0000-4000-8000-000000000001";

test("conflicting edits and deletion of remotely modified responses stop without overwriting", () => {
  const a = { key: "a", response: "before" };
  assert.throws(
    () =>
      m.merge(
        responseKey,
        [a],
        [{ ...a, response: "local" }],
        [{ ...a, response: "remote" }],
      ),
    /两处修改/,
  );
  assert.throws(
    () => m.merge(responseKey, [a], [], [{ ...a, response: "remote" }]),
    /两处修改/,
  );
});
