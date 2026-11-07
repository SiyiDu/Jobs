import test from "node:test";
import assert from "node:assert/strict";
import { classifyProfileQuestion } from "../src/custom/profile-question-types.js";

const field = (question) => classifyProfileQuestion(question)?.field ?? null;

test("each field's grammar covers punctuation and wording variants of the same question", () => {
  for (const [question, expected] of [
    ["Race/Ethnicity*", "employmentData.ethnicity"],
    ["What is your race / ethnicity?", "employmentData.ethnicity"],
    [
      "Which ethnicity(ies) do you identify with? Please select all that apply.",
      "employmentData.ethnicity",
    ],
    ["Please select your gender.", "employmentData.gender"],
    [
      "Please confirm your highest level of study.(This should be either your current study level or the most recently completed one.)",
      "educationData.degree",
    ],
    [
      "What is the highest level of education you have completed or are currently pursuing?",
      "educationData.degree",
    ],
    [
      "Please indicate the highest level of education you have achieved*",
      "applicationData.highestCompletedEducation",
    ],
    ["What is your undergraduate GPA?", "educationData.gpa"],
    ["Which state do you currently reside in?", "addressData.state"],
    ["Your Current Location", "addressData.location"],
    [
      "When would you be available to start work?",
      "applicationData.earliestStartDate",
    ],
  ])
    assert.equal(field(question), expected, question);
});

test("self-identification notes, links and category lists do not change the veteran fact asked", () => {
  for (const [question, topic] of [
    ["Please select your veteran status. (Optional)", "veteran"],
    [
      "Please select the veteran status which most accurately describes your status.",
      "veteran",
    ],
    [
      "Please select your Veteran status. See the link above for the definitions.",
      "veteran",
    ],
    ["Veteran/Military Status*", "veteran"],
    [
      "Do you identify as one of the following protected veterans (Disabled Veteran, Recently Separated Veteran)?",
      "protected_veteran",
    ],
    ["Are you a protected U.S. Military Veteran?*", "protected_veteran"],
  ])
    assert.equal(classifyProfileQuestion(question)?.topic, topic, question);
  // Military service alone is a different fact from the recorded EEO status.
  assert.equal(
    classifyProfileQuestion("Are you a U.S. military veteran?"),
    null,
  );
});

test("an optional or required marker does not change which rule owns a question", () => {
  for (const question of ["Phone", "LinkedIn URL", "Email", "GPA", "School"])
    for (const marker of [" (optional)", " (Required)"])
      assert.deepEqual(
        classifyProfileQuestion(question + marker),
        classifyProfileQuestion(question),
        question + marker,
      );
});
