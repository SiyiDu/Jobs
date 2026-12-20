import test from "node:test";
import assert from "node:assert/strict";
import { initializeOptionMatch } from "../src/custom/option-match.js";
import { fillRules } from "../src/custom/fill-rules.js";
import {
  JobsProfileAnswers as P,
  initializeProfileAnswers,
} from "../src/custom/profile-answers.js";
import {
  JobsAnswerResolver as R,
  initializeAnswerResolver,
} from "../src/custom/answer-resolver.js";
import { JobsQuestionTypeVocabulary as V } from "../src/custom/question-type-vocabulary.js";
initializeOptionMatch();
initializeProfileAnswers();
initializeAnswerResolver();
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

const profile = {
  ...p,
  nameData: {
    firstName: "Test",
    middleName: "M",
    lastName: "User",
    preferredName: true,
    preferredFirstName: "My",
    preferredLastName: "Name",
  },
  addressData: {
    line1: "1 Example Ave",
    line2: "2",
    country: "United States",
    city: "Testville",
    state: "California",
    postalCode: "94000",
  },
  contactData: {
    email: "x@example.test",
    phoneCountryCode: "+1",
    phoneNumber: "5550000000",
    phoneDeviceType: "Mobile",
  },
  websiteData: {
    github: "https://github.com/example",
    linkedin: "https://linkedin.com/in/test",
    personal: "https://example.test",
  },
  employmentData: {
    age: 21,
    gender: "Male",
    ethnicity: "Asian",
    hispanicOrLatino: false,
    veteran: false,
    disability: false,
    sponsorship: true,
    eligibilityUS: true,
    citizenships: ["United States"],
    identityDefaults: "cis_heterosexual",
  },
  applicationData: {
    ...app,
    pronouns: "He/Him",
    visaStatus: "US citizen",
    interviewLanguage: "Python",
    willingToRelocate: true,
    willingToWorkOnsite: true,
    willingToTravel: true,
    hasRelatedPeopleAtWork: false,
    highestCompletedEducation: "High school diploma",
    salaryPreference: "custom",
    salaryBaseRange: "60000-80000",
    salaryCurrency: "USD",
  },
  educationData: [{ ...ed, schoolType: "University" }],
  languageData: [{ language: "English", fluent: true, proficiency: "Native" }],
  jobData: [
    { company: "Example", jobTitle: "Engineer", currentlyWorkHere: true },
    { company: "Another", jobTitle: "Intern", endDate: "2025-07" },
  ],
  skillsData: ["Python"],
};

test("the whole catalog exercises the resolver with the same help text and explicit accepted types", async (t) => {
  t.after(() => delete globalThis.chrome);
  const parameters = {
    graduation_date: { precision: "year" },
    education_start: { precision: "month" },
    weekly_hours_minimum: { requiredHours: "30", comparison: "gte" },
    age_minimum: { minimum: "21", comparison: "gt" },
    age_under: { maximumExclusive: "25" },
    gpa_converted: { requiredScale: "4.0" },
    salary_expectation: { period: "annual_base" },
    salary_minimum: { period: "annual_base" },
    salary_maximum: { period: "annual_base" },
    salary_period: { period: "annual_base" },
    sponsorship: { timing: "combined", jurisdiction: "US" },
    work_authorization: { jurisdiction: "US" },
    application_terms: { affirm: "Accept" },
    graduation_detail: { years: "first" },
  };
  const options = {
    special_disclosure: ["Yes", "No"],
    employer_history: ["Yes", "No"],
    application_terms: ["Accept"],
    graduation_term: ["Spring (Jan - Jun)", "Autumn (Jul - Dec)"],
    graduation_detail: ["Yes", "No"],
  };
  const factChoice = {
    special_disclosure: { declaration: "criminal", label: "No" },
    employer_history: { employer: "Example", label: "Yes" },
  };
  const labels = {
    graduation_detail: "2026 or 2027",
    weekly_hours_minimum: "12 weeks",
    age_minimum: "21",
    age_under: "25",
    gpa_converted: "4.0",
    employer_history: "Example",
  };
  profile.applicationData.defaultAnswers.push("criminal");
  const ids = Object.keys(V.types);
  const fields = ids.map((id) => ({
    now: "2026-12-16",
    question:
      "Variation " + (labels[id] || id.replaceAll("_", " ")) + " requested",
    description:
      id === "weekly_hours_minimum"
        ? "30 hours weekly"
        : "Please enter your answer.",
    options: options[id] || [],
    type: options[id] ? "radio" : "text",
    required: true,
  }));
  globalThis.chrome = {
    runtime: {
      async sendMessage(message) {
        return {
          data: {
            types: Object.fromEntries(
              message.fields.map((f) => {
                const id = ids[f.fieldId];
                return [
                  f.fieldId,
                  {
                    type: id,
                    confidence: 0.99,
                    parameters: parameters[id],
                    factChoice: factChoice[id],
                  },
                ];
              }),
            ),
          },
        };
      },
    },
  };
  const rows = [];
  await R.resolve(fields, profile, { onDecision: (x) => rows.push(x) });
  const results = Object.fromEntries(
    rows.map((row) => [ids[row.index], row.answer]),
  );

  const expected = {
    school: "Example University",
    current_school: "Example University",
    field_of_study: "Computer Science",
    degree: ed.degree,
    degree_enrolled: ed.degree,
    degree_level_including_current: ed.degree,
    completed_education: "High school diploma",
    education_type: "University",
    education_attending: "Yes",
    graduated: "No",
    graduation_date: "2027",
    graduation_term: "Spring (Jan - Jun)",
    graduation_detail: "Yes",
    education_start: "September",
    gpa: "3.6",
    gpa_converted: "3.6",
    gpa_scale: "4.0",
    recruiting_source: "LinkedIn",
    full_name: "Test M User",
    first_name: "Test",
    middle_name: "M",
    last_name: "User",
    preferred_first_name: "My",
    preferred_last_name: "Name",
    preferred_name: "My Name",
    email: profile.contactData.email,
    phone: profile.contactData.phoneNumber,
    phone_device_type: "Mobile",
    phone_country_code: "+1",
    full_address:
      "1 Example Ave, 2, Testville, California, 94000, United States",
    address_line1: "1 Example Ave",
    address_line2: "2",
    city: "Testville",
    state: "California",
    postal_code: "94000",
    country_of_residence: "United States",
    current_location: "Testville, California",
    moving_from_location: "Testville, California, 94000",
    linkedin: profile.websiteData.linkedin,
    github: profile.websiteData.github,
    personal_website: profile.websiteData.personal,
    visa_status: "US citizen",
    pronouns: "He/Him",
    sponsorship: "Yes",
    sponsorship_detail: null,
    work_authorization: "Yes",
    work_authorization_detail: null,
    us_citizen: "Yes",
    citizenship: "United States",
    relocation: "Yes",
    relocation_or_nearby: "Yes",
    relocation_assistance: null,
    travel: "Yes",
    onsite: "Yes",
    work_location_detail: null,
    work_relationships: "No",
    relatives_detail: null,
    weekly_hours: "40",
    weekly_hours_minimum: "Yes",
    start_date: app.earliestStartDate,
    available_until: app.availableUntil,
    gender: "Male",
    gender_identity: "Male",
    sexual_orientation: "Heterosexual",
    transgender: "No",
    lgbtq: "No",
    ethnicity: "Asian",
    hispanic: "No",
    veteran: "No",
    protected_veteran: "No",
    disability: "No",
    age: "21",
    age_minimum: "No",
    age_under: "Yes",
    age_detail: null,
    english_proficiency: "Native",
    english_fluent: "Yes",
    interview_language: "Python",
    internship_experience: "Yes",
    recent_employer: "Example",
    current_employer: "Example",
    current_job_title: "Engineer",
    programming_languages: "Python",
    skills: "Python",
    salary_expectation: "USD 60000–80000 annual base salary",
    salary_minimum: "USD 60000 annual base salary",
    salary_maximum: "USD 80000 annual base salary",
    salary_currency: "USD",
    salary_period: "Annual base salary",
    salary_detail: null,
    application_terms: "Accept",
    consent: null,
    signature: "Test M User",
    signature_and_date: "Test M User — " + P.today(),
    signing_date: P.today(),
    special_disclosure: "No",
    employer_history: "Yes",
    legal_detail: null,
    currently_employed: "Yes",
    employment_condition: null,
  };
  assert.deepEqual(results, expected);
  for (const row of rows) assert.equal(row.questionType, ids[row.index]);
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

test("parameters refer to the chosen quantity, not the first number in the caption", () => {
  const f = {
    question: "12-week program",
    description: "Minimum 30 hours per week",
    parameters: { requiredHours: "30", comparison: "gte" },
  };
  const person = { applicationData: { weeklyHours: "20" } };
  assert.equal(decide("weekly_hours_minimum", f, person).answer, "No");
  for (const parameters of [
    undefined,
    null,
    { requiredHours: "10", comparison: "gte" },
  ])
    assert.equal(
      decide("weekly_hours_minimum", { ...f, parameters }, person).answer,
      null,
    );
  const same = {
    ...f,
    description: "Minimum 20 hours per week",
    parameters: { requiredHours: "20", comparison: "gt" },
  };
  assert.equal(decide("weekly_hours_minimum", same, person).answer, "No");
  assert.equal(
    decide(
      "age_minimum",
      { question: "21", parameters: { minimum: "21", comparison: "gte" } },
      profile,
    ).answer,
    "Yes",
  );
  assert.equal(
    decide(
      "sponsorship",
      { parameters: { timing: "now", jurisdiction: "US" } },
      {
        ...profile,
        applicationData: { sponsorshipNow: false, sponsorshipFuture: true },
      },
    ).answer,
    "No",
  );
  assert.equal(
    decide(
      "work_authorization",
      { parameters: { jurisdiction: "foreign" } },
      profile,
    ).answer,
    null,
  );
});
test("one selected education row keeps its scope, and names in help do not override the type", () => {
  const two = {
    educationData: [{ school: "Previous", currentlyAttending: false }, ed],
  };
  const f = {
    educationIndex: 1,
    options: [],
    description: "Please enter your answer.",
  };
  assert.equal(decide("degree_enrolled", f, two).answer, ed.degree);
  assert.equal(
    decide("current_school", { ...f, educationIndex: undefined }, two).answer,
    ed.school,
  );
  assert.equal(
    decide("education_start", { ...f, parameters: { precision: "year" } }, two)
      .answer,
    "2023",
  );
  assert.equal(
    decide("graduation_date", { ...f, parameters: { precision: "month" } }, two)
      .answer,
    "May",
  );
  assert.equal(
    decide(
      "graduation_detail",
      { question: "2026 or 2027", parameters: { years: "first" } },
      two,
    ).answer,
    null,
  );
  assert.equal(
    decide(
      "gpa_converted",
      { ...f, question: "5.0", parameters: { requiredScale: "5.0" } },
      two,
    ).answer,
    null,
  );
});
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
test("a newly opened menu is resolved once and never retries a decided value or failed write", async () => {
  let calls = 0;
  const record = { state: "open", hint: { shape: "before" } };
  const { resolveOpenedMenus } = fillRules({
    resolveAnswers: async (fields) => {
      calls++;
      assert.deepEqual(fields[0].options, ["First", "Second"]);
      return [];
    },
    book: { peek: () => record, entry: () => record },
    flow: { move() {} },
    assertCurrent() {},
  });
  const item = {
    row: { node: {}, public: { type: "combobox", options: [] } },
    shape: "before",
    field: {
      type: "combobox",
      options: [{ label: "First" }, { label: "Second" }],
    },
  };
  record.hint.answer = "known";
  await resolveOpenedMenus([item]);
  delete record.hint.answer;
  record.state = "abstained";
  await resolveOpenedMenus([item]);
  assert.equal(calls, 0);
  record.state = "open";
  await resolveOpenedMenus([item]);
  await resolveOpenedMenus([item]);
  assert.equal(calls, 1);
});
