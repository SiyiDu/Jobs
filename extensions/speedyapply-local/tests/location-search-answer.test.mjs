import test from "node:test";
import assert from "node:assert/strict";
import {
  initializeOptionMatch,
  JobsOptionMatch,
} from "../src/custom/option-match.js";
import { initializeProfileAnswers } from "../src/custom/profile-answers.js";
import { searchAnswerSpec } from "../src/custom/search-answer.js";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

initializeOptionMatch();
initializeProfileAnswers();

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
function pick(query, labels, component = "lever-location", addressData) {
  return (
    JobsOptionMatch.pick(labels, search(query, component, addressData))
      ?.label ?? null
  );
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

test("a place search matches one whole city and region with only a country added", () => {
  const query = "Example City, Ontario";
  const result = query + ", Canada";
  const wrong = [
    "North Example City, Ontario, Canada",
    "Example City, Alberta, Canada",
    query + ", Remote",
    query + ", Canada, Remote",
  ];
  assert.equal(pick(query, wrong), null);
  assert.equal(pick(query, [...wrong, result]), result);
  assert.equal(pick(query, [result, query]), query);
  assert.equal(pick(query, [result, query + ", United States"]), null);
  assert.equal(pick(query, [result, result]), null);
  assert.equal(pick(query, [query, query, result]), null);
  assert.equal(pick("Example City", [result]), null);
  assert.equal(pick(query + ", United States", [result]), null);
  const iceland = "Example City, Example Region, Iceland";
  assert.equal(pick("Example City, Example Region", [iceland]), iceland);
});

test("an untyped search uses a matching Profile place and preserves unrelated comma-separated answers", () => {
  const address = { city: "Example City", state: "Ontario", country: "Canada" };
  const generic = "aria-combobox";
  const result = "Example City, Ontario, Canada";
  assert.equal(pick("Example City, ON", [result], generic, address), result);
  assert.equal(
    pick(
      "Example City, Ontario",
      ["Example City, Ontario, United States"],
      generic,
      address,
    ),
    null,
  );
  assert.equal(
    pick("Sales, Support", ["Sales, Support, Canada"], generic, address),
    null,
  );
  assert.equal(
    pick("Sales, Support", ["Sales, Support"], generic, address),
    "Sales, Support",
  );
});
