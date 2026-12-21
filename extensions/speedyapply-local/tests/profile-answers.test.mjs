import { JobsProfileAnswers as p } from "../src/custom/profile-answers.js";
import { typedAnswer } from "./helpers/typed-answer.mjs";
// Raw questions exercise shared recognition, fact reading and option selection.
import test from "node:test";
import assert from "node:assert/strict";

const profile = (sponsorship, date) => ({
  addressData: { country: "United States" },
  employmentData: { sponsorship },
  educationData: [{ endDate: date }],
  websiteData: {},
  nameData: {},
});
const ng = profile(true, "2027-05"),
  intern = profile(false, "2027-12");

test("typed answers: school options allow a state suffix but preserve full university and campus identity", () => {
  const answer = typedAnswer(p, "School", {
    educationData: [{ school: "University of California, Berkeley" }],
  });
  const correct = "University of California--Berkeley (CA)";
  assert.equal(
    p.select(answer, [
      "Berkeley College (NJ)",
      "Berkeley College (NY)",
      correct,
    ]),
    correct,
  );
  for (const labels of [
    ["Berkeley College (NJ)"],
    ["University of California--Los Angeles (CA)"],
    // Two state suffixes for one name are two schools.
    [correct, "University of California--Berkeley (NY)"],
  ])
    assert.equal(p.select(answer, labels), null);
  // One campus under two spellings is one answer: the one written as the answer.
  assert.equal(
    p.select(answer, [correct, "University of California, Berkeley"]),
    "University of California, Berkeley",
  );
  const campus = typedAnswer(p, "School", {
    educationData: [{ school: "Example University (North Campus)" }],
  });
  assert.equal(p.select(campus, ["Example University (South Campus)"]), null);
  const region = typedAnswer(p, "School", {
    educationData: [{ school: "Example University (CA)" }],
  });
  assert.equal(p.select(region, ["Example University (NY)"]), null);
  assert.equal(
    p.select(region, ["Example University (CA)"]),
    "Example University (CA)",
  );
});

test("typed answers: cleanup removes only covered answer formats and never invents a graduation day or start date", () => {
  assert(
    !p.covers(
      { question: "Will you require sponsorship?", response: "No" },
      ng,
    ),
  );
  assert(
    !p.covers(
      { question: "Will you require sponsorship?", response: "Yes" },
      ng,
    ),
  );
  assert(
    !p.covers(
      {
        question: "Will you require sponsorship?",
        response: "Sponsorship required in the future",
      },
      ng,
    ),
  );
  assert(!p.covers({ question: "Graduation month", response: "May" }, intern));
  assert(
    !p.covers({ question: "Graduation date", response: "Fall 2027" }, intern),
  );
  assert.equal(
    typedAnswer(p, "Graduation date (MM/DD/YYYY)", intern).answer,
    null,
  );
  assert.equal(
    typedAnswer(p, "What day will you graduate?", intern).answer,
    null,
  );
  assert.equal(typedAnswer(p, "When can you start working?", intern), null);
});
