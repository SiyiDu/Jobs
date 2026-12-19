import test from "node:test";
import assert from "node:assert/strict";
import { educationHistory } from "../src/custom/education-history.js";

test("enrollment and completion distinguish an explicit fact, missing data and a projected end date", () => {
  for (const [entry, attending, graduated] of [
    [{ currentlyAttending: true }, true, false],
    [{ endDate: "2027-05" }, undefined, false],
    [{ endDate: "2020-05" }, undefined, undefined],
    [{ currentlyAttending: false }, false, undefined],
    [{ currentlyWorkHere: true }, undefined, undefined],
    [{ currentlyAttending: true, graduationDate: "2027-05-07" }, true, false],
    [{ currentlyAttending: false, graduationDate: "2022-05-01" }, false, true],
    [{ currentlyAttending: false, endDate: "2027-05" }, undefined, false],
  ]) {
    const facts = educationHistory(entry, "2026-11-15");
    assert.equal(facts.attending, attending);
    assert.equal(facts.graduated, graduated);
  }
});
