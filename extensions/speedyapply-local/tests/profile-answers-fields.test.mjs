import { typedAnswer } from "./helpers/typed-answer.mjs";
// Raw questions exercise shared recognition, fact reading and option selection.
import test from "node:test";
import assert from "node:assert/strict";
import { JobsProfileAnswers as api } from "../src/custom/profile-answers.js";
const profile = (extra = {}) => ({
  addressData: { country: "United States" },
  employmentData: { age: 21 },
  educationData: [
    {
      school: "Sample University",
      degree: "Bachelor's",
      fieldOfStudy: "Physics",
      startDate: "2023-09",
      endDate: "2027-05",
      graduationDate: "2027-05-14",
      currentlyAttending: true,
    },
  ],
  applicationData: {
    earliestStartDate: "2027-06-01",
    highestCompletedEducation: "High School",
    visaStatus: "F-1",
    sponsorshipNow: false,
    sponsorshipFuture: true,
    pronouns: "He/him",
    interviewLanguage: "Python",
    salaryPreference: "custom",
    salaryCurrency: "USD",
    salaryBaseRange: "100000-120000",
  },
  ...extra,
});
const answer = (question, p = profile(), context) =>
  typedAnswer(api, question, p, context)?.answer ?? null;

test("age limits reverse the answer for under and at least", () => {
  assert.equal(answer("Are you under 18 years of age?"), "No");
  assert.equal(answer("Are you at least 18 years of age?"), "Yes");
});

test("highest education can report college attendance without claiming a degree", () => {
  const options = ["High School", "Bachelors", "Some College"];
  const current = { options, now: "2026-12-21", inputType: "select-one" };
  const asked = "What is your highest education?*";
  const applicant = profile();
  assert.equal(
    api.select(api.resolve(asked, applicant, current), options),
    "Some College",
  );
  assert.equal(
    api.select(
      api.resolve("Highest completed education", applicant, current),
      options,
    ),
    "High School",
  );
  const awarded = profile({
    applicationData: { highestCompletedEducation: "Bachelor's" },
  });
  assert.equal(
    api.select(api.resolve(asked, awarded, current), options),
    "Bachelors",
  );
});

test("typed answers: completed degree and attending are independent facts with conflicts blocked", () => {
  assert.equal(answer("Highest completed education"), "High School");
  assert.equal(
    answer("What is the highest degree you have completed?"),
    "High School",
  );
  assert.equal(answer("What degree are you currently pursuing?"), "Bachelor's");
  assert.equal(answer("Are you currently enrolled in a university?"), "Yes");
  const contradictory = profile({
    educationData: [{ currentlyAttending: false, endDate: "2027-05" }],
  });
  assert.equal(
    typedAnswer(api, "Are you currently a student?", contradictory, {
      now: "2026-09",
    }).reason,
    "education_status_conflict",
  );
  assert.equal(
    answer("Highest completed education", profile({ applicationData: {} })),
    null,
  );
  assert.equal(
    answer("Have you graduated?", profile(), { now: "2028-01" }),
    null,
  );
});

test("typed answers: sponsorship current/future/combined semantics use tri-state data and only scoped legacy fallback", () => {
  const p = profile();
  assert.equal(answer("Do you currently need sponsorship?", p), "No");
  assert.equal(answer("Will you need sponsorship in the future?", p), "Yes");
  const futureOnly = api.resolve(
    "Will you need employer-provided visa sponsorship in the future? (For example: if you currently hold student work authorization and will later need sponsorship.)",
    profile({ applicationData: { sponsorshipFuture: true } }),
    { questionType: "sponsorship", options: ["Yes", "No"] },
  );
  assert.equal(futureOnly.field, "applicationData.sponsorshipFuture");
  assert.equal(api.select(futureOnly, ["Yes", "No"]), "Yes");
  assert.equal(
    answer("Will you now or in the future require sponsorship?", p),
    "Yes",
  );
  const legacy = profile({
    applicationData: {},
    employmentData: { sponsorship: true },
  });
  assert.equal(answer("Will you require sponsorship?", legacy), "Yes");
  assert.equal(answer("Do you currently need sponsorship?", legacy), null);
  assert.equal(
    answer("Will you need sponsorship in the future?", legacy),
    null,
  );
  const partial = profile({ applicationData: { sponsorshipNow: false } });
  assert.equal(
    answer("Will you now or in the future require sponsorship?", partial),
    null,
  );
  assert.equal(
    answer(
      "Will you now or in the future require sponsorship?",
      profile({ applicationData: { sponsorshipNow: true } }),
    ),
    "Yes",
  );
  assert.equal(
    answer(
      "Will you now or in the future require sponsorship?",
      profile({
        applicationData: { sponsorshipNow: false, sponsorshipFuture: false },
      }),
    ),
    "No",
  );
  assert.equal(
    answer("Will you require sponsorship to work in Canada?", p),
    null,
  );
  assert.equal(
    answer("Will you require sponsorship?", p, { country: "MIXED" }),
    null,
  );
});

test("typed answers: salary preserves units/currency/ranges and refuses conversion or number-only ambiguity", () => {
  assert.equal(
    answer("What are your salary expectations?"),
    "USD 100000–120000 annual base salary",
  );
  assert.equal(answer("What is your expected hourly pay?"), null);
  assert.equal(
    answer("What is your expected annual base salary in CAD?"),
    null,
  );
  assert.equal(
    answer("What is your expected annual total compensation?"),
    null,
  );
  assert.equal(
    answer("What is your expected salary?", profile(), { inputType: "number" }),
    null,
  );
  const fixed = profile();
  assert.equal(
    answer("What is your expected annual base salary in USD?", fixed, {
      inputType: "number",
    }),
    "110000",
    "a single amount is the range midpoint",
  );
  assert.equal(typedAnswer(api, "What is your current salary?", fixed), null);
  assert.equal(
    typedAnswer(api, "Would you accept a salary of USD 80000?", fixed),
    null,
  );
  const result = typedAnswer(api, "Expected annual base salary in USD", fixed);
  assert.equal(
    api.select(result, ["USD 90000-110000", "USD 110000-130000"]),
    null,
    "an equal overlap is left open",
  );
  assert.equal(
    api.select(result, ["CAD 100000–120000 annual base salary"]),
    null,
  );
  const internship = profile({
    applicationData: {
      salaryPreference: "custom",
      salaryCurrency: "USD",
      salaryHourlyRange: "50-70",
    },
  });
  const question = "What is your base pay expectation for this position?";
  const options = ["USD 20–40 per hour", "USD 50–70 per hour"];
  const hourly = api.resolve(question, internship, {
    questionType: "salary_expectation",
    options,
  });
  assert.equal(api.select(hourly, options), options[1]);
  const annual = api.resolve(question, internship, {
    questionType: "salary_expectation",
    options: [
      "$120,000 - $140,000",
      "$140,000 - $160,000",
      "Decline to Answer",
    ],
  });
  assert.equal(annual.reason, "salary_period_mismatch");
});

test("current employment distinguishes a completed history from an incomplete or ambiguous one", () => {
  const ended = { company: "Former Labs", currentlyWorkHere: false };
  const active = { company: "Current Labs", currentlyWorkHere: true };
  const resolve = (jobData) =>
    typedAnswer(api, "Current employer", profile({ jobData }), {
      required: true,
      now: "2026-11-24",
    });
  assert.equal(resolve([ended, active]).answer, "Current Labs");
  assert.equal(resolve([ended]).reason, "no_current_employment");
  assert.equal(
    resolve([{ company: "Former Labs", endDate: "2026-11-23" }]).answer,
    "N/A",
  );
  for (const rows of [
    [],
    [{ currentlyWorkHere: false }],
    [ended, { company: "Unspecified" }],
    [{ company: "Unspecified", endDate: "2026-11" }],
    [{ company: "Unspecified", endDate: "2026-12" }],
    [active, { company: "Also current", currentlyWorkHere: true }],
  ]) {
    assert.equal(resolve(rows).reason, "current_employment_unknown");
    assert.equal(resolve(rows).answer, null);
  }
});

test("typed answers: the education entry of a page section picks that entry; without one, several entries stay unresolved", () => {
  const two = profile({
    educationData: [
      { school: "First University", fieldOfStudy: "Physics" },
      { school: "Second University", fieldOfStudy: "Math" },
    ],
  });
  assert.equal(answer("School", two), null);
  assert.equal(
    answer("School", two, { educationIndex: 1 }),
    "Second University",
  );
  assert.equal(
    typedAnswer(api, "School", two, { educationIndex: 1 }).optionSpec.topic,
    "school",
  );
  assert.equal(answer("Field of study", two, { educationIndex: 0 }), "Physics");
});

test("a required preferred name falls back to the legal name only when the person explicitly has no alternate name", () => {
  const legal = { firstName: "Sample" };
  const field = "Preferred First Name*";
  assert.equal(answer(field, { nameData: legal }, { required: true }), null);
  const known = { nameData: { ...legal, preferredName: false } };
  assert.equal(answer(field, known, { required: true }), "Sample");
  assert.equal(
    answer("Preferred First Name", known, { required: false }),
    null,
  );
});
