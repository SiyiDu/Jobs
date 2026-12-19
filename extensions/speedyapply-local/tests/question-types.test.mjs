import test from "node:test";
import assert from "node:assert/strict";
import { initializeOptionMatch } from "../src/custom/option-match.js";
import {
  JobsProfileAnswers,
  initializeProfileAnswers,
} from "../src/custom/profile-answers.js";
import {
  JobsAnswerResolver,
  initializeAnswerResolver,
} from "../src/custom/answer-resolver.js";
import { questionTypeRule } from "../src/custom/profile-question-types.js";
import { JobsQuestionTypeVocabulary } from "../src/custom/question-type-vocabulary.js";
initializeOptionMatch();
initializeProfileAnswers();
initializeAnswerResolver();

// Synthetic applicant; no real Profile values.
const profile = {
  nameData: { firstName: "Alex", lastName: "Example" },
  contactData: { email: "alex@example.test" },
  addressData: { city: "Testville", country: "United States" },
  employmentData: {
    eligibilityUS: true,
    sponsorship: false,
    citizenships: ["United States"],
  },
  educationData: [
    {
      school: "Example State University",
      degree: "Bachelor of Science",
      fieldOfStudy: "Computer Science",
      startDate: "2023-09",
      endDate: "2027-05",
    },
  ],
};

// The answer service, as the extension's worker relays it: each field's type
// by its question text.
function service(types) {
  const calls = [];
  globalThis.chrome = {
    runtime: {
      async sendMessage(message) {
        calls.push(message);
        assert.equal(message.type, "jobs:question-types");
        return {
          data: {
            types: Object.fromEntries(
              message.fields.map((field) => [
                field.fieldId,
                { type: types[field.question] ?? null, confidence: 0.95 },
              ]),
            ),
          },
        };
      },
    },
  };
  return calls;
}

test("a complete component format resolves locally before any type judgment", async (t) => {
  t.after(() => delete globalThis.chrome);
  const calls = service({});
  const person = {
    ...profile,
    addressData: { ...profile.addressData, state: "California" },
    nameData: { ...profile.nameData, middleName: "Lee" },
  };
  const rows = await JobsAnswerResolver.resolve(
    [
      {
        question: "Location",
        description: "(City, State, Country)",
        type: "combobox",
      },
      { question: "Current location (City, Province, Country) *" },
      { question: "Full name", description: "(First name Last name)" },
      { question: "Legal name (First name Middle name Last name)" },
    ],
    person,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(
    rows.map(({ field, answer, source }) => [field, answer, source]),
    [
      [
        "addressData.location",
        "Testville, California, United States",
        "profile",
      ],
      [
        "addressData.location",
        "Testville, California, United States",
        "profile",
      ],
      ["nameData.fullName", "Alex Example", "profile"],
      ["nameData.fullName", "Alex Lee Example", "profile"],
    ],
  );
  assert.deepEqual(rows[0].optionSpec.queries, [
    "Testville, California",
    "Testville",
  ]);
});

test("a format cannot omit a missing fact or override the subject or an extra condition", async (t) => {
  t.after(() => delete globalThis.chrome);
  const calls = service({});
  const place = { question: "Location", description: "(City, State, Country)" };
  const name = { question: "Full name", description: "First name Last name" };
  const ambiguous = [
    { ...place, question: "Preferred location" },
    { ...place, description: "(City, State, Country) after relocation" },
    { ...place, description: "(City, State, Country, Company)" },
    { ...place, description: "Country you currently live in" },
    { ...name, question: "Manager name" },
    {
      ...name,
      description: "First name Last name as printed on your passport",
    },
  ];
  const result = await JobsAnswerResolver.resolve(
    [
      ...ambiguous,
      place,
      { ...name, section: "References" },
      { ...name, descriptionIncomplete: true },
    ],
    profile,
  );
  assert.deepEqual(result, []);
  assert.deepEqual(
    calls[0].fields.map((field) => field.question),
    ambiguous.map((field) => field.question),
  );
});

test("a reworded question is answered by local code once the service names its type", async (t) => {
  t.after(() => delete globalThis.chrome);
  const calls = service({
    "Which university are you studying at?": "current_school",
    "When do you finish your studies?": "graduation_date",
  });
  const rows = await JobsAnswerResolver.resolve(
    [
      { question: "First name" },
      { question: "Which university are you studying at?" },
      { question: "When do you finish your studies?", type: "month" },
    ],
    profile,
  );
  assert.deepEqual(
    rows.map((row) => [row.index, row.answer, row.source]),
    [
      [0, "Alex", "profile"],
      [1, "Example State University", "profile"],
      [2, "2027-05", "profile"],
    ],
  );
  // An exact label needs no judgment; only the reworded fields are sent, with
  // the employer's question and control and nothing from the Profile.
  assert.equal(calls.length, 1);
  assert.deepEqual(
    calls[0].fields.map((field) => [field.fieldId, field.question, field.type]),
    [
      ["1", "Which university are you studying at?", "text"],
      ["2", "When do you finish your studies?", "month"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(calls), /Alex|Example State/);
});

test("a field with no named type, or a failed request, goes on to the answer service", async (t) => {
  t.after(() => delete globalThis.chrome);
  const asked = [
    { question: "Which university are you studying at?", required: true },
  ];
  service({});
  const decisions = [];
  assert.deepEqual(
    await JobsAnswerResolver.resolve(asked, profile, {
      onDecision: (decision) => decisions.push(decision),
    }),
    [],
  );
  assert.equal(decisions[0].reason, "server_decision_required");
  globalThis.chrome = {
    runtime: {
      sendMessage: async () => ({ error: "认题暂时失败" }),
    },
  };
  assert.deepEqual(await JobsAnswerResolver.resolve(asked, profile), []);
});

test("types an unsure judgment is torn between answer locally only when each gives the same answer", async (t) => {
  t.after(() => delete globalThis.chrome);
  const torn = {
    "Your college": ["school", "current_school"],
    "Your education": ["school", "degree"],
    "Degree you are working toward": ["degree_enrolled", "degree"],
  };
  globalThis.chrome = {
    runtime: {
      async sendMessage(message) {
        return {
          data: {
            types: Object.fromEntries(
              message.fields.map((field) => [
                field.fieldId,
                {
                  type: null,
                  confidence: 0.7,
                  candidates: torn[field.question],
                },
              ]),
            ),
          },
        };
      },
    },
  };
  const decisions = [];
  const rows = await JobsAnswerResolver.resolve(
    Object.keys(torn).map((question) => ({ question })),
    profile,
    { onDecision: (decision) => decisions.push(decision) },
  );
  assert.deepEqual(
    rows.map((row) => [row.index, row.answer, row.questionType]),
    [[0, "Example State University", "school"]],
  );
  // Different answers, or a type that cannot answer for this person, leave
  // the field to the answer service.
  assert.deepEqual(
    decisions.slice(1).map((decision) => decision.reason),
    ["server_decision_required", "server_decision_required"],
  );
});

test("a type reads the one value its question states, or leaves the field", () => {
  const rule = (type, question) => questionTypeRule(type, question);
  assert.equal(
    rule("gpa_converted", "Your GPA (converted to a 4.0 scale)").requiredScale,
    4,
  );
  assert.equal(
    rule("gpa_converted", "Your GPA on a 4.0 or 5.0 scale (whichever applies)"),
    null,
  );
  assert.equal(
    rule("weekly_hours_minimum", "Can you commit to 20 hours a week?")
      .requiredHours,
    20,
  );
  assert.equal(
    rule("age_minimum", "Are you at least 18 years of age?").minimum,
    18,
  );
  assert.deepEqual(
    [
      "Expected graduation month",
      "Expected graduation year",
      "Graduation date (MM/DD/YYYY)",
      "When will you graduate?",
    ].map((question) => rule("graduation_date", question).kind),
    ["month", "year", "exact-date", "month-year"],
  );
  assert.equal(rule("sponsorship_detail", "Which visa do you hold?"), null);
  assert.equal(rule("not_a_type", "GPA"), null);
});

test("every catalog type reaches an answerer, and guard types answer nothing", () => {
  for (const [type, entry] of Object.entries(
    JobsQuestionTypeVocabulary.types,
  )) {
    const question = entry.params
      ? "Fixture question for 20 (month)"
      : "Fixture question";
    const answer = JobsProfileAnswers.resolve(question, profile, {
      questionType: type,
      inputType: "text",
    });
    if (!entry.rule) assert.equal(answer, null, type);
  }
  assert.equal(
    JobsProfileAnswers.resolve("Fixture question", profile, {
      questionType: "us_citizen",
      inputType: "radio",
    }).answer,
    "Yes",
  );
  assert.equal(
    JobsProfileAnswers.resolve("Fixture question", profile, {
      questionType: "signing_date",
      inputType: "date",
    }).answer,
    JobsProfileAnswers.today(),
  );
});

test("disclosure choices respect scope, exceptions and separate employer history", () => {
  const decide = (type, factChoice, applicationData, extra = {}) =>
    JobsAnswerResolver.decide(
      {
        question: "Have you worked at Example Systems?",
        options: ["Yes", "No"],
        required: true,
      },
      { applicationData, ...extra },
      {
        questionType: type,
        factChoice,
        options: ["Yes", "No"],
        inputType: "radio",
      },
    ).answer;
  const absent = { declaration: "conflicts", label: "No" };
  const general = { defaultAnswers: ["unrecorded"] };
  const disclosure = (app, mark = absent, extra = {}) =>
    decide("special_disclosure", mark, app, extra);
  assert.equal(disclosure(general), "No");
  assert.equal(disclosure({ defaultAnswers: ["obligations"] }), null);
  assert.equal(disclosure({ defaultAnswers: [] }), null);
  assert.equal(
    disclosure({
      ...general,
      notes: { circumstances: "An applicable exception" },
    }),
    null,
  );
  assert.equal(disclosure({ ...general, hasRelatedPeopleAtWork: true }), null);
  assert.equal(
    disclosure(
      general,
      { label: "No", declaration: "clearance" },
      { employmentData: { usSecurityClearanceStatus: "Currently active" } },
    ),
    null,
  );
  assert.equal(
    disclosure(general, { label: "No", declaration: "terms" }),
    null,
  );
  assert.equal(disclosure(general, { ...absent, label: "Not listed" }), null);
  const history = (company) =>
    decide(
      "employer_history",
      { employer: "Example Systems", label: "Yes" },
      general,
      { jobData: [{ company }] },
    );
  assert.equal(history("Example Systems"), "Yes");
  assert.equal(history("Example Systems International"), null);
  assert.equal(history("Example"), null);
  assert.equal(history(""), null);
  assert.equal(decide("employer_history", absent, general), null);
});
