import test from "node:test";
import assert from "node:assert/strict";
import { extraProfileAnswer } from "../src/custom/profile-extra.js";

test("citizenship aliases are recognized and unknown countries never prove No", () => {
  for (const [citizenships, expected] of [
    [["美国"], "Yes"],
    [["United States of America"], "Yes"],
    [["China"], "No"],
    [["Unrecognized country"], null],
  ]) {
    assert.equal(
      extraProfileAnswer("Are you a US citizen?", {
        employmentData: { citizenships },
      })?.answer ?? null,
      expected,
    );
  }
});
