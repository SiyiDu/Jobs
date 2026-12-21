import test from "node:test";
import assert from "node:assert/strict";
import { JobsOptionMatch } from "../src/custom/option-match.js";

import { searchAnswerSpec } from "../src/custom/search-answer.js";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

function search(query, component = "lever-location", addressData) {
  const field = {
    fieldId: "place",
    question: "Choose a result",
    type: "search-choice",
    options: [],
  };
  const answer = confirmedAnswer(field, {
    fieldId: field.fieldId,
    value: query,
    kind: "answer",
  });
  return searchAnswerSpec(answer, field, { addressData }, component);
}

test("a verified home address can search by city without accepting a city-only or wrong-country match", () => {
  const address = {
    city: "Boston",
    state: "Massachusetts",
    country: "United States",
  };
  const full = "Boston, Massachusetts, United States";
  for (const query of ["Boston, Massachusetts", full]) {
    const spec = search(query, "aria-combobox", address);
    assert.deepEqual(spec.queries, ["Boston, Massachusetts", "Boston"]);
    const other = [
      "Boston",
      "Boston, Massachusetts, Canada",
      "Boston, Ontario, Canada",
    ];
    assert.equal(JobsOptionMatch.pick(other, spec), null);
    assert.equal(JobsOptionMatch.pick([...other, full], spec)?.label, full);
    assert.equal(JobsOptionMatch.pick([full, full], spec), null);
  }
  assert.equal(
    search("Boston, Massachusetts, Canada", "aria-combobox", address).queries,
    undefined,
  );
});
