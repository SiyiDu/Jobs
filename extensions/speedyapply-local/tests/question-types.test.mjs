import test from "node:test";
import assert from "node:assert/strict";

import { JobsAnswerResolver } from "../src/custom/answer-resolver.js";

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

test("disclosure choices respect scope and exceptions", () => {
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
});

test("recognized past employer questions use the complete bound work history", () => {
  const question =
    "Have you previously been employed by Example Systems? CURRENT EMPLOYEES: Please apply via your internal Workday account instead.*";
  const decide = ({
    jobData,
    caption = question,
    employer = "Example Systems",
    label = "Yes",
    options = ["Yes", "No"],
  }) =>
    JobsAnswerResolver.decide(
      { question: caption, options, required: true },
      { jobData },
      {
        questionType: "employer_history",
        factChoice: { employer, label },
        options,
        inputType: "radio",
      },
    );

  const otherEmployer = [{ company: "Example Systems International" }];
  const ownEmployer = [{ company: "example systems, Inc." }];
  assert.equal(decide({ jobData: ownEmployer }).answer, "Yes");
  assert.equal(decide({ jobData: otherEmployer }).answer, "No");
  assert.equal(decide({ jobData: [] }).answer, "No");
  assert.equal(decide({}).answer, null);
  assert.equal(
    decide({ jobData: [], employer: "Different Employer" }).answer,
    null,
  );

  const inverted = {
    caption: "Can you confirm that you have never worked for Example Systems?",
    options: ["No", "Yes"],
    label: "No",
  };
  assert.equal(decide({ ...inverted, jobData: otherEmployer }).answer, "Yes");
  assert.equal(decide({ ...inverted, jobData: ownEmployer }).answer, "No");

  const described = decide({
    jobData: otherEmployer,
    label: "Previous employee",
    options: ["Previous employee", "Prefer not to say", "Never employed"],
  });
  assert.equal(described.answer, null);
  assert.equal(
    described.profileAnswer.answer,
    "The applicant has never been employed by Example Systems.",
  );
});
