import test from "node:test";
import assert from "node:assert/strict";
import { historyDate } from "../src/custom/history-date.js";
import {
  jobsFormatHistoryDate,
  jobsFormatProfileMonth,
  jobsFormatProfileDate,
} from "../source/content/shared/profile-format.js";

test("all history adapters share the second Monday while preserving full dates and month controls", () => {
  for (let year = 2024; year < 2032; year++) {
    for (let month = 1; month <= 12; month++) {
      const raw = `${year}-${String(month).padStart(2, "0")}`;
      const derived = historyDate(raw);
      const date = new Date(derived + "T00:00:00Z");
      assert.equal(date.getUTCDay(), 1);
      assert(date.getUTCDate() >= 8 && date.getUTCDate() <= 14);
      assert.equal(derived.slice(0, 7), raw);
      assert.equal(jobsFormatHistoryDate(raw), derived);
      assert.equal(jobsFormatProfileMonth(raw, "yyyy-MM-dd"), derived);
      assert.equal(jobsFormatProfileMonth(raw, "yyyy-MM"), raw);
    }
  }
  assert.equal(jobsFormatHistoryDate("2028-02-29"), "2028-02-29");
  assert.equal(
    jobsFormatProfileMonth("2028-02-29", "yyyy-MM-dd"),
    "2028-02-29",
  );
  assert.equal(jobsFormatProfileDate("2028-02"), undefined);
  for (const value of [
    undefined,
    "",
    "2027",
    "2027-00",
    "2027-13",
    "2027-02-29",
    "0000-01",
    "present",
  ])
    assert.equal(historyDate(value), undefined);
});
