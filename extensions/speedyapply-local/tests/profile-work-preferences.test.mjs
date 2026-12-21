import { typedAnswer } from "./helpers/typed-answer.mjs";
// Raw questions exercise shared recognition, fact reading and option selection.
import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers as api } from "../src/custom/profile-answers.js";
const profile = {
  applicationData: {
    willingToRelocate: true,
    willingToWorkOnsite: true,
    willingToTravel: true,
    hasRelatedPeopleAtWork: false,
  },
};
const answer = (question, p = profile) =>
  typedAnswer(api, question, p)?.answer ?? null;

test("typed answers: preferences do not invent residence, dates, hours, work authorization or personal job history", () => {
  for (const q of [
    "Do you currently live within 50 miles of the office?",
    "Which office location do you prefer?",
    "Do you need relocation assistance?",
    "If this position does not include relocation assistance, are you willing to relocate at your own expense to the job location?",
    "Are you able to work in New York City without relocation assistance?",
    "Are you able to work full-time (40 hours) in-person at one of our offices during January-April?",
    "Are you willing to relocate and legally authorized to work in Canada?",
    "Are you willing to relocate within 14 days?",
    "Are you unwilling to work onsite?",
    "Can you work from our office and commit to 55 hours per week?",
    "Can you work from our office during January-April?",
    "Have you, or a close family member, ever been employed by Example?",
    "Do you have: a) any Personal/Familial Relationships (current employees or vendors); b) any Outside Business Activities; c) any investment; or d) any Intellectual Property Ownership?",
    "Do you have relatives employed here and are you authorized to work in this country?",
    "Do you have a disability or a family member employed here?",
    "Please acknowledge the nepotism policy for relatives employed here.",
  ])
    assert.equal(answer(q), null, q);
  assert.equal(
    answer("Are you willing to relocate?", { applicationData: {} }),
    null,
  );
  assert.equal(
    answer("Are you willing to relocate?", {
      applicationData: { willingToRelocate: false },
    }),
    "No",
  );
  assert.equal(
    answer("Do you live nearby or are you willing to relocate?", {
      applicationData: { willingToRelocate: false },
    }),
    null,
  );
  assert.equal(
    api.covers(
      { question: "Are you willing to relocate?", response: "No" },
      profile,
    ),
    false,
  );
  assert.equal(
    api.covers(
      { question: "Are you willing to relocate?", response: "Yes" },
      profile,
    ),
    false,
  );
});

const hoursProfile = (weeklyHours = "30") => ({
  applicationData: { weeklyHours },
});

test("typed answers: weekly options preserve units and reject overlapping ranges or added commitments", () => {
  const r = typedAnswer(api, "Hours per week", hoursProfile());
  assert.equal(
    api.select(r, [
      "20 hours per week",
      "30 hours per week",
      "40 hours per week",
    ]),
    "30 hours per week",
  );
  assert.equal(
    api.select(r, ["10–20 hours/week", "21–30 hours/week", "31–40 hours/week"]),
    "21–30 hours/week",
  );
  assert.equal(api.select(r, ["20–30", "30–40"]), null);
  assert.equal(
    api.select(r, ["30 hours/month", "30 hours/week during May-August"]),
    null,
  );
  const yes = typedAnswer(
    api,
    "Can you work 20 hours per week?",
    hoursProfile(),
  );
  assert.equal(api.select(yes, ["Yes", "No"]), "Yes");
  assert.equal(api.select(yes, ["Yes, including weekends", "No"]), null);
  assert.equal(
    api.covers(
      { question: "Hours per week", response: "30 hours per week" },
      hoursProfile(),
    ),
    true,
  );
  assert.equal(
    api.covers(
      { question: "Hours per week", response: "30 hours during the summer" },
      hoursProfile(),
    ),
    false,
  );
});
