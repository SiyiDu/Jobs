import test from "node:test";
import assert from "node:assert/strict";

import { JobsAnswerResolver as R } from "../src/custom/answer-resolver.js";
import { recognizeApplicationFields } from "../src/custom/profile-question-types.js";

const app = {
  earliestStartDate: "2027-05-15",
  defaultAnswers: ["terms", "location", "arrangements"],
  weeklyHours: "40",
  availableUntil: "2027-09-21",
};
const ed = {
  currentlyAttending: true,
  school: "Example University",
  degree: "Bachelor of Science",
  gpa: "3.6/4.0",
  startDate: "2023-09",
  endDate: "2027-05",
  fieldOfStudy: "Computer Science",
};
const p = {
  educationData: [ed],
  applicationData: app,
  employmentData: { citizenships: ["United States"] },
};

test("standalone recruiting privacy uses the matched employer and existing terms preference before recognition", async () => {
  const field = {
    fieldId: "0",
    type: "checkbox",
    options: [],
    question: "I agree with Example Systems Talent Acquisition Privacy Notice",
  };
  const employer = async () => "Example Systems";
  const { types } = await recognizeApplicationFields([field], employer, () =>
    assert.fail("unexpected recognition"),
  );
  const input = {
    ...field,
    inputType: field.type,
    questionType: types["0"].type,
  };
  assert.equal(R.decide(input, p, input).answer, "Yes");
  assert.equal(R.decide(input, {}, input).answer, null);
  assert.equal(R.decide(input, p, { ...input, parameters: null }).answer, null);
  const others = [
    { question: "I agree with Another Talent Acquisition Privacy Notice" },
    {
      question:
        "I agree with the candidate privacy policy and marketing messages",
    },
    { description: "I agree to pay a training fee" },
    { type: "radio" },
    { question: "I do not accept the applicant privacy statement" },
  ].map((extra, i) => ({ ...field, ...extra, fieldId: String(i + 1) }));
  const result = await recognizeApplicationFields(
    [field, ...others],
    employer,
    async (fields) => {
      assert.deepEqual(fields, others);
      return { types: { 1: { type: "consent" } } };
    },
  );
  assert.deepEqual(Object.keys(result.types), ["0", "1"]);
});

const decide = (questionType, fields = {}, person = p) => {
  const f = {
    question: "Alternative wording",
    options: ["Yes", "No"],
    inputType: "radio",
    required: true,
    questionType,
    ...fields,
  };
  return R.decide(f, person, f);
};

test("a confirmed scope needs an enabled preference, no contrary explicit fact and an unambiguous option", () => {
  const f = {
    options: ["I acknowledge"],
    parameters: { affirm: "I acknowledge" },
  };
  assert.equal(decide("application_terms", f).answer, "I acknowledge");
  assert.equal(
    decide("application_terms", { options: [], inputType: "checkbox" }).answer,
    "Yes",
  );
  assert.equal(decide("application_terms", f, {}).answer, null);
  assert.equal(
    decide("application_terms", { ...f, options: ["Withdraw"] }).answer,
    null,
  );
  assert.equal(decide("consent", f).answer, null);
  const relocation = { parameters: { arrangement: "relocateOnsite" } };
  assert.equal(decide("onsite", relocation).answer, "Yes");
  assert.equal(
    decide("onsite", relocation, {
      applicationData: { ...app, willingToRelocate: false },
    }).answer,
    null,
  );
  assert.equal(
    decide(
      "onsite",
      {},
      { applicationData: { ...app, willingToWorkOnsite: false } },
    ).answer,
    "No",
  );
  assert.equal(decide("work_location_detail", {}).answer, null);
  assert.equal(
    decide(
      "onsite",
      { parameters: { arrangement: "onsite" } },
      {
        applicationData: { ...app, willingToWorkOnsite: false },
      },
    ).answer,
    "No",
  );
  assert.equal(
    decide("recruiting_source", { options: ["Campus Recruiting", "Job Board"] })
      .answer,
    "Job Board",
  );
});
test("start intervals preserve calendar months, overlapping choices and additional commitments", () => {
  const select = (options, now = "2026-12-16") =>
    decide("start_date", { options, now }).answer;
  assert.equal(select(["Immediately", "2–4 weeks", "6+ weeks"]), "6+ weeks");
  assert.equal(
    select(["Immediately", "In 3–4 weeks"], "2027-04-30"),
    "In 3–4 weeks",
  );
  assert.equal(
    select(["Within 1 month", "4–6 Months", "6+ Months"]),
    "4–6 Months",
  );
  assert.equal(select(["3–6 months", "More than 12 months"]), "3–6 months");
  assert.equal(select(["3–6 months", "6+ months"], "2026-11-15"), null);
  assert.equal(select(["3–6 months if relocated", "Later"]), null);
  assert.equal(
    select(["Immediately", "1–2 weeks"], "2027-05-16"),
    "Immediately",
  );
});
