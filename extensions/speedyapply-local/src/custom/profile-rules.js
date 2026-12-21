// One declaration per Profile rule: what it answers, the forms of the question
// it covers (`asks`) and what it needs to know about the wording (`conditions`).
// The answer service's lists and this extension's type vocabulary are generated
// from this file by scripts/generate-contracts.mjs. Edit rules here only.
//
// A rule with one form is its own ask. `rule` is what the answering code in
// profile-answers.js receives; an ask's own `rule` adds to the shared one.
// `rule: null` marks a subject the answer service answers; with a category it
// is still listed among the key answers at confirmation. `params` names a
// value read from the wording: a date's precision or the one number a
// threshold names. `legacy` entries serve only the earlier recognition, which
// still names them; the page reader is never offered them.

// What a rule may need to know about the wording, and the values it accepts.
export const JobsRuleConditions = {
  jurisdiction: {
    asks: "The country the question is about.",
    values: {
      US: "The United States.",
      job: "The country of the job, or no country stated.",
      foreign: "One explicit country other than the United States.",
    },
  },
  timing: {
    asks: "The time the sponsorship need is asked about.",
    values: {
      now: "Only a present need, including at the start of employment.",
      future: "Only a future need.",
      combined: "Both present and future, or either.",
      general: "No time stated.",
    },
  },
  period: {
    asks: "The pay basis.",
    values: {
      hourly: "An hourly rate.",
      annual_base: "Yearly salary or base pay.",
      annual_total: "Annual total compensation.",
      unspecified: "No pay basis stated.",
    },
  },
  precision: {
    asks: "The date format wanted.",
    values: {
      year: "The year only.",
      month: "The calendar month only, such as May.",
      "month-year": "Month and year, or no format stated.",
      "exact-date": "Day, month and year.",
    },
  },
  comparison: {
    asks: "How the applicant is compared with the number.",
    values: {
      gte: "At least the number: N or more, N or older, N+.",
      gt: "Strictly more than the number.",
    },
  },
  number: {
    asks: "The one number the question names as its threshold or scale.",
    values: "number",
  },
  affirm: {
    asks: "The offered option that affirms the statement without adding conditions.",
    values: "option",
  },
};

export const JobsProfileRules = [
  {
    id: "education_school",
    answers: "The applicant's school.",
    rule: {
      topic: "education_school",
      field: "educationData.school",
      educationField: "school",
      kind: "text",
      theme: "education",
    },
    asks: {
      school: {
        says: "The name of the applicant's school, college or university.",
      },
      current_school: {
        says: "The name of the school, college or university the applicant attends now.",
        rule: { additional: true },
      },
    },
  },
  {
    id: "field_of_study",
    answers: "The applicant's major, discipline or field of study.",
    rule: {
      topic: "education_fieldOfStudy",
      field: "educationData.fieldOfStudy",
      educationField: "fieldOfStudy",
      kind: "text",
      theme: "education",
    },
  },
  {
    id: "education_degree",
    answers: "The applicant's degree.",
    rule: {
      topic: "education_degree",
      field: "educationData.degree",
      educationField: "degree",
      kind: "text",
      theme: "education",
    },
    asks: {
      degree: {
        says: "The applicant's degree or degree type, such as Bachelor of Science, for the current or most recent education.",
      },
      degree_enrolled: {
        says: "The degree or degree program the applicant is enrolled in now.",
        rule: { currentEducationOnly: true, additional: true },
      },
      degree_level_including_current: {
        says: "The applicant's highest level of education, counting a degree being pursued now as well as completed ones.",
        rule: { additional: true },
      },
    },
  },
  {
    id: "completed_education",
    answers:
      "The highest level of education or degree the applicant has completed.",
    rule: {
      topic: "completed_education",
      field: "applicationData.highestCompletedEducation",
      kind: "degree",
      personal: true,
      theme: "education",
      additional: true,
    },
  },
  {
    id: "education_type",
    answers:
      "The type of school or education, such as university, community college or high school.",
    rule: {
      topic: "education_type",
      field: "educationData.schoolType",
      kind: "education-type",
      theme: "education",
    },
  },
  {
    id: "education_attending",
    answers:
      "Whether the applicant is a student now: enrolled in or attending a school or degree program.",
    rule: {
      topic: "education_attending",
      field: "educationData.currentlyAttending",
      educationField: "currentlyAttending",
      kind: "education-boolean",
      theme: "education",
      additional: true,
    },
  },
  {
    id: "graduated",
    answers: "Whether the applicant has graduated.",
    rule: {
      topic: "graduated",
      field: "educationData.endDate",
      kind: "graduated",
      theme: "education",
    },
  },
  {
    id: "graduation",
    answers: "When the applicant graduates.",
    rule: {
      topic: "graduation",
      field: "educationData.endDate",
      theme: "education",
    },
    asks: {
      graduation_date: {
        says: "When the applicant graduated or expects to graduate: the date, month or year their degree or education ends.",
        params: { kind: "date" },
      },
      graduation_term: {
        says: "The academic term, such as Spring 2027, in which the applicant graduated or expects to graduate.",
        rule: { kind: "month-year", termOptionsOnly: true },
      },
    },
  },
  {
    id: "graduation_detail",
    answers:
      "A graduation question with a condition or detail: graduating before or after a given date, within a range, a delay, a high-school or graduate degree, or eligibility.",
    rule: null,
    legacy: true,
  },
  {
    id: "education_start",
    answers:
      "When the applicant started or enrolled in their school or degree program.",
    rule: {
      topic: "education_start",
      field: "educationData.startDate",
      theme: "education",
      additional: true,
    },
    params: { kind: "date" },
  },
  {
    id: "education_gpa",
    answers: "The applicant's GPA.",
    rule: {
      topic: "education_gpa",
      field: "educationData.gpa",
      educationField: "gpa",
      kind: "gpa",
      theme: "education",
    },
    asks: {
      gpa: {
        says: "The applicant's GPA or grade point average.",
      },
      gpa_converted: {
        says: "The applicant's GPA converted to a scale the question names, such as a 4.0 scale.",
        rule: { additional: true },
        params: { requiredScale: "number" },
      },
    },
  },
  {
    id: "gpa_scale",
    answers: "The scale of the applicant's GPA or grades, such as 4.0 or 100.",
    rule: {
      topic: "education_gpa_scale",
      field: "educationData.gpa",
      kind: "gpa-scale",
      theme: "education",
      additional: true,
    },
  },
  {
    id: "recruiting_source",
    answers: "How or where the applicant heard about the company or this job.",
    rule: {
      topic: "recruiting_source",
      field: "applicationData.aiNotes",
      kind: "source",
      theme: "recruiting_source",
    },
  },
  {
    id: "name",
    answers: "The applicant's own name or one part of it.",
    rule: { topic: "name", kind: "text", personal: true, theme: "identity" },
    asks: {
      full_name: {
        says: "The applicant's full or legal name.",
        rule: { field: "nameData.fullName" },
      },
      first_name: {
        says: "The applicant's first or given name.",
        rule: { field: "nameData.firstName", additional: true },
      },
      middle_name: {
        says: "The applicant's middle name.",
        rule: { field: "nameData.middleName", additional: true },
      },
      last_name: {
        says: "The applicant's last name, family name or surname.",
        rule: { field: "nameData.lastName", additional: true },
      },
      preferred_first_name: {
        says: "The first name the applicant prefers to be called.",
        rule: { field: "nameData.preferredFirstName", additional: true },
      },
      preferred_last_name: {
        says: "The last name the applicant prefers to use.",
        rule: { field: "nameData.preferredLastName", additional: true },
      },
      preferred_name: {
        says: "The full name the applicant prefers to be called.",
        rule: { field: "nameData.preferredFullName", additional: true },
      },
    },
  },
  {
    id: "contact",
    answers: "How to reach the applicant: their email or phone.",
    rule: { topic: "contact", kind: "text", personal: true, theme: "identity" },
    asks: {
      email: {
        says: "The applicant's email address.",
        rule: { field: "contactData.email" },
      },
      phone: {
        says: "The applicant's phone number.",
        rule: { field: "contactData.phoneNumber" },
      },
      phone_device_type: {
        says: "The type of the applicant's phone, such as mobile, home or work.",
        rule: { field: "contactData.phoneDeviceType", additional: true },
      },
      phone_country_code: {
        says: "The country calling code of the applicant's phone number.",
        rule: { field: "contactData.phoneCountryCode", additional: true },
      },
    },
  },
  {
    id: "address",
    answers: "Where the applicant lives: their address or one part of it.",
    rule: { topic: "address", kind: "text", personal: true, theme: "identity" },
    asks: {
      full_address: {
        says: "The applicant's full home or mailing address.",
        rule: { field: "addressData.fullAddress", additional: true },
      },
      address_line1: {
        says: "The first line of the applicant's street address.",
        rule: { field: "addressData.line1" },
      },
      address_line2: {
        says: "The second line of the applicant's street address, such as an apartment or unit.",
        rule: { field: "addressData.line2", profileOnly: true },
      },
      city: {
        says: "The city the applicant lives in.",
        rule: { field: "addressData.city" },
      },
      state: {
        says: "The state or province the applicant lives in.",
        rule: { field: "addressData.state", additional: true },
      },
      postal_code: {
        says: "The ZIP or postal code of the applicant's address.",
        rule: { field: "addressData.postalCode" },
      },
      country_of_residence: {
        says: "The country the applicant lives in.",
        rule: { field: "addressData.country" },
      },
      current_location: {
        says: "Where the applicant lives or is based now, as a city and state or a location.",
        rule: { field: "addressData.location", additional: true },
      },
      moving_from_location: {
        says: "The city, state and postal code the applicant would be moving or relocating from.",
        rule: {
          field: "addressData.location",
          includePostalCode: true,
          additional: true,
        },
      },
    },
  },
  {
    id: "links",
    answers: "A link to one of the applicant's own profiles or sites.",
    rule: { topic: "links", kind: "text", personal: true, theme: "identity" },
    asks: {
      linkedin: {
        says: "A link to the applicant's LinkedIn profile.",
        rule: { field: "websiteData.linkedin" },
      },
      github: {
        says: "A link to the applicant's GitHub profile or code samples on GitHub.",
        rule: { field: "websiteData.github" },
      },
      personal_website: {
        says: "A link to the applicant's personal website or portfolio.",
        rule: { field: "websiteData.personal", additional: true },
      },
    },
  },
  {
    id: "visa_status",
    answers: "The applicant's current visa or immigration status.",
    category: "eligibility",
    rule: {
      topic: "visa_status",
      field: "applicationData.visaStatus",
      kind: "text",
      personal: true,
      theme: "identity",
      additional: true,
    },
  },
  {
    id: "pronouns",
    answers: "The applicant's pronouns.",
    rule: {
      topic: "pronouns",
      field: "applicationData.pronouns",
      kind: "text",
      personal: true,
      theme: "identity",
      additional: true,
    },
  },
  {
    id: "sponsorship",
    answers:
      "Whether the applicant needs or will need visa or employer sponsorship to work, now, in the future, or both.",
    category: "eligibility",
    rule: {
      topic: "sponsorship",
      field: "employmentData.sponsorship",
      kind: "boolean",
      theme: "sponsorship",
    },
    conditions: ["jurisdiction", "timing"],
  },
  {
    id: "sponsorship_detail",
    answers:
      "Another sponsorship question: the type of visa or sponsorship, an existing or past sponsorship, an explanation, or sponsorship combined with another fact.",
    category: "eligibility",
    rule: null,
  },
  {
    id: "work_authorization",
    answers:
      "Whether the applicant is legally authorized or eligible to work in a country.",
    category: "eligibility",
    rule: {
      topic: "work_authorization",
      field: "employmentData.eligibilityUS",
      kind: "boolean",
      theme: "work_authorization",
      additional: true,
    },
    conditions: ["jurisdiction"],
  },
  {
    id: "work_authorization_detail",
    answers:
      "Another work authorization question: the kind of authorization, restrictions, documents, hours or work for any employer, or authorization combined with another fact.",
    category: "eligibility",
    rule: null,
  },
  {
    id: "extra",
    answers: "A further personal fact the applicant has recorded.",
    rule: { answer: "extra" },
    asks: {
      us_citizen: {
        says: "Whether the applicant is a U.S. citizen.",
        rule: { label: "are you a u.s. citizen" },
        category: "eligibility",
      },
      citizenship: {
        says: "The applicant's citizenship or nationality: which country.",
        rule: { label: "citizenship" },
        category: "eligibility",
      },
      available_until: {
        says: "The last date the applicant is available, such as the end date of an internship.",
        rule: { label: "available until" },
      },
      gender_identity: {
        says: "The applicant's gender identity.",
        rule: { label: "gender identity" },
      },
      sexual_orientation: {
        says: "The applicant's sexual orientation.",
        rule: { label: "sexual orientation" },
      },
      transgender: {
        says: "Whether the applicant is transgender.",
        rule: { label: "are you transgender" },
      },
      lgbtq: {
        says: "Whether the applicant identifies as LGBTQ+.",
        rule: { label: "are you lgbtq+" },
      },
    },
  },
  {
    id: "relocation",
    answers: "Whether the applicant is willing to relocate.",
    rule: {
      field: "applicationData.willingToRelocate",
      topic: "relocation",
      kind: "work-fact",
      theme: "work_preferences",
      additional: true,
    },
    asks: {
      relocation: {
        says: "Whether the applicant is willing to relocate for the job.",
        rule: { residenceAlternative: false },
      },
      relocation_or_nearby: {
        says: "Whether the applicant is willing to relocate or already lives within commuting distance of the job.",
        rule: { residenceAlternative: true },
        legacy: true,
      },
    },
  },
  {
    id: "relocation_assistance",
    answers:
      "Whether the applicant needs relocation assistance, support or reimbursement.",
    rule: null,
    legacy: true,
  },
  {
    id: "travel",
    answers: "Whether the applicant is willing to travel for the job.",
    rule: {
      field: "applicationData.willingToTravel",
      topic: "travel",
      kind: "work-fact",
      theme: "work_preferences",
      additional: true,
    },
  },
  {
    id: "onsite",
    answers:
      "Whether the applicant is willing or able to work onsite, in the office or on a hybrid schedule.",
    rule: {
      field: "applicationData.willingToWorkOnsite",
      topic: "onsite",
      kind: "work-fact",
      theme: "work_preferences",
      additional: true,
    },
  },
  {
    id: "work_location_detail",
    answers:
      "A work location question with a condition or detail: a specific office, a date, a number of days, or a location combined with another fact.",
    rule: null,
    legacy: true,
  },
  {
    id: "work_relationships",
    answers:
      "Whether the applicant has relatives or close personal relationships with people who work at the company or deal with it.",
    rule: {
      field: "applicationData.hasRelatedPeopleAtWork",
      topic: "work_relationships",
      kind: "work-fact",
      theme: "work_preferences",
      additional: true,
    },
  },
  {
    id: "relatives_detail",
    answers:
      "Another question about the applicant's relatives or family: who they are, where they work, or relatives combined with another fact.",
    rule: null,
    legacy: true,
  },
  {
    id: "weekly_hours",
    answers: "The hours per week the applicant can work.",
    rule: {
      topic: "weekly_hours",
      field: "applicationData.weeklyHours",
      theme: "availability",
      additional: true,
    },
    asks: {
      weekly_hours: {
        says: "How many hours per week the applicant can work.",
        rule: { kind: "weekly-hours" },
      },
      weekly_hours_minimum: {
        says: "Whether the applicant can work at least a number of hours per week that the question names.",
        rule: { kind: "weekly-hours-boolean" },
        params: { requiredHours: "number" },
      },
    },
  },
  {
    id: "start_date",
    answers: "The earliest date the applicant can start working.",
    rule: {
      topic: "start_date",
      field: "applicationData.earliestStartDate",
      kind: "exact-date",
      personal: true,
      theme: "availability",
      additional: true,
    },
  },
  {
    id: "demographic",
    answers: "The applicant's gender or ethnicity.",
    rule: {
      topic: "demographic",
      kind: "text",
      personal: true,
      theme: "disclosures",
      additional: true,
    },
    asks: {
      gender: {
        says: "The applicant's gender.",
        rule: { field: "employmentData.gender" },
      },
      ethnicity: {
        says: "The applicant's race or ethnicity.",
        rule: { field: "employmentData.ethnicity" },
      },
    },
  },
  {
    id: "hispanic",
    answers: "Whether the applicant is Hispanic or Latino.",
    rule: {
      topic: "hispanic",
      field: "employmentData.hispanicOrLatino",
      kind: "demographic-boolean",
      theme: "disclosures",
      additional: true,
    },
  },
  {
    id: "veteran",
    answers: "The applicant's veteran status.",
    rule: {
      topic: "veteran",
      field: "employmentData.veteran",
      kind: "demographic-boolean",
      theme: "disclosures",
      additional: true,
    },
  },
  {
    id: "protected_veteran",
    answers: "Whether the applicant is a protected veteran.",
    rule: {
      topic: "protected_veteran",
      field: "employmentData.veteran",
      kind: "demographic-boolean",
      profileOnly: true,
      theme: "disclosures",
      additional: true,
    },
  },
  {
    id: "disability",
    answers: "The applicant's disability status.",
    rule: {
      topic: "disability",
      field: "employmentData.disability",
      kind: "demographic-boolean",
      theme: "disclosures",
      additional: true,
    },
  },
  {
    id: "age",
    answers: "The applicant's age.",
    rule: {
      topic: "age",
      field: "employmentData.age",
      kind: "age",
      theme: "disclosures",
      additional: true,
    },
  },
  {
    id: "age_threshold",
    answers:
      "Whether the applicant's age meets a threshold the question names.",
    rule: {
      topic: "age_threshold",
      field: "employmentData.age",
      kind: "age",
      theme: "disclosures",
      additional: true,
    },
    asks: {
      age_minimum: {
        says: "Whether the applicant is at least, or older than, an age the question names.",
        params: { minimum: "number" },
      },
      age_under: {
        says: "Whether the applicant is younger than an age the question names.",
        params: { maximumExclusive: "number" },
      },
    },
  },
  {
    id: "age_detail",
    answers:
      "An age question with a condition, such as an age at a future date or an age required for a specific duty.",
    rule: null,
    legacy: true,
  },
  {
    id: "english_proficiency",
    answers: "The applicant's level of English proficiency.",
    rule: {
      topic: "english_proficiency",
      field: "languageData.proficiency",
      kind: "language",
      theme: "languages",
      additional: true,
    },
  },
  {
    id: "english_fluent",
    answers: "Whether the applicant is fluent in English.",
    rule: {
      topic: "english_fluent",
      field: "languageData.fluent",
      kind: "language",
      theme: "languages",
      additional: true,
    },
  },
  {
    id: "interview_language",
    answers:
      "The programming language the applicant prefers to use in a technical interview.",
    rule: {
      topic: "interview_language",
      field: "applicationData.interviewLanguage",
      kind: "text",
      personal: true,
      theme: "languages",
      additional: true,
    },
  },
  {
    id: "internship_experience",
    answers: "Whether the applicant has completed an internship before.",
    rule: {
      topic: "internship_experience",
      field: "jobData.jobTitle",
      kind: "internship",
      theme: "employment",
      additional: true,
    },
  },
  {
    id: "recent_employer",
    answers: "The applicant's current or most recent employer.",
    rule: {
      topic: "employment_recent",
      field: "jobData.company",
      jobField: "company",
      kind: "job",
      theme: "employment",
      additional: true,
    },
  },
  {
    id: "employment_current",
    answers: "The applicant's current job.",
    rule: {
      topic: "employment_current",
      kind: "job",
      currentOnly: true,
      theme: "employment",
      additional: true,
    },
    asks: {
      current_employer: {
        says: "The applicant's current employer.",
        rule: { field: "jobData.company", jobField: "company" },
      },
      current_job_title: {
        says: "The applicant's current job title.",
        rule: { field: "jobData.jobTitle", jobField: "jobTitle" },
      },
    },
  },
  {
    id: "programming_languages",
    answers:
      "Which programming or scripting languages the applicant has experience with.",
    rule: {
      topic: "programming_languages",
      field: "skillsData",
      kind: "skills",
      languagesOnly: true,
      theme: "skills",
      additional: true,
    },
  },
  {
    id: "skills",
    answers: "The applicant's skills or technical skills.",
    rule: {
      topic: "skills",
      field: "skillsData",
      kind: "skills",
      theme: "skills",
      additional: true,
    },
  },
  {
    id: "salary",
    answers: "The pay the applicant expects.",
    rule: {
      topic: "salary",
      field: "applicationData.salaryPreference",
      kind: "salary",
      theme: "salary",
      additional: true,
    },
    asks: {
      salary_expectation: {
        says: "The applicant's expected or desired salary or pay.",
        rule: { salaryPart: "expectation" },
        conditions: ["period"],
      },
      salary_minimum: {
        says: "The minimum salary or pay the applicant expects.",
        rule: { salaryPart: "minimum" },
        conditions: ["period"],
      },
      salary_maximum: {
        says: "The maximum or upper end of the salary or pay the applicant expects.",
        rule: { salaryPart: "maximum" },
        conditions: ["period"],
      },
      salary_currency: {
        says: "The currency of the applicant's expected salary.",
        rule: { salaryPart: "currency" },
      },
      salary_period: {
        says: "The pay period of the applicant's expected salary, such as hourly or yearly.",
        rule: { salaryPart: "period" },
        conditions: ["period"],
      },
    },
  },
  {
    id: "salary_detail",
    answers:
      "Another pay question: current or past pay, bonus, equity, benefits, or whether a stated pay range is acceptable.",
    rule: null,
    legacy: true,
  },
  {
    id: "application_terms",
    answers:
      "Selecting this control affirmatively accepts or acknowledges ordinary application privacy notices, application data processing or standard hiring terms. The statement only concerns the recruiting process or employer terms. Excludes refusals, withdrawals of consent, opt-outs, payments, marketing, a separate personal factual declaration and unspecified or mixed commitments.",
    rule: { theme: "consent", serverDeclaration: "terms" },
    conditions: ["affirm"],
  },
  {
    id: "consent",
    answers:
      "The applicant agrees to, consents to, acknowledges or certifies a statement, a privacy notice or terms.",
    rule: {
      topic: "consent",
      kind: "consent",
      field: "consent",
      profileOnly: true,
      theme: "consent",
    },
    legacy: true,
  },
  {
    id: "signature",
    answers: "The applicant signing the form.",
    rule: { answer: "signature" },
    asks: {
      signature: {
        says: "The applicant's signature, given by typing their full name.",
        rule: { label: "signature" },
      },
      signature_and_date: {
        says: "The applicant's signature together with today's date.",
        rule: { label: "signature and date" },
      },
      signing_date: {
        says: "Today's date, entered as the date the applicant signs the form.",
        rule: { label: "date signed" },
      },
    },
  },
  {
    id: "special_disclosure",
    answers:
      "Whether a reportable special circumstance exists or is absent, including personal or commercial conflicts of interest (outside activities, investments, ties to business partners or competitors, prior access to information affecting impartiality or fair competition), past or present confidentiality or other restrictive agreements or obligations, public service or government ties, a clearance, criminal or disciplinary history, termination, sanctions or referral. Includes qualified disclosures. Excludes ordinary employment history, consent to future terms, eligibility, self-identification and requests for details.",
    rule: { theme: "disclosures", factChoice: true },
    legacy: true,
  },
  {
    id: "employer_history",
    answers:
      "Whether the applicant has ever worked for one explicitly named employer, with any direct employment sufficient. Excludes time limits, specific roles, public service disclosures, other relationships, and requests for details.",
    rule: { theme: "employment", factChoice: true },
    legacy: true,
  },
  {
    id: "legal_detail",
    answers:
      "A legal or government question: export-control or security eligibility, lawful permanent residence, or intellectual property outside a special disclosure.",
    category: "eligibility",
    rule: null,
  },
  {
    id: "currently_employed",
    answers:
      "Whether the applicant is employed now, generally, with no qualification. It asks only whether they have a job.",
    rule: {
      topic: "currently_employed",
      field: "jobData.currentlyWorkHere",
      kind: "employment-boolean",
      currentOnly: true,
      theme: "employment",
      additional: true,
    },
  },
  {
    id: "employment_condition",
    answers:
      "Whether the applicant is or was employed under an additional condition such as a specific employer or relationship, location, type or hours of work, self-employment or other activity, or whether they are unemployed. Excludes a general question asking only if they have a job now.",
    rule: null,
    legacy: true,
  },
];

// A wording value the earlier readers take from the text is a condition the
// page reader returns: a date's precision, or a number and how it compares.
const conditionsOf = (ask) => [
  ...(ask.conditions || []),
  ...Object.entries(ask.params || {}).flatMap(([name, reader]) =>
    reader === "date"
      ? ["precision"]
      : [
          "number",
          ...(["requiredHours", "minimum"].includes(name)
            ? ["comparison"]
            : []),
        ],
  ),
];

/** Every ask as one flat type: {id, rule, says, question, params?, category?, conditions, number?, legacy}. */
export function profileRuleTypes() {
  return JobsProfileRules.flatMap((entry) => {
    const asks = entry.asks || {
      [entry.id]: {
        says: entry.answers,
        params: entry.params,
        conditions: entry.conditions,
        legacy: entry.legacy,
      },
    };
    return Object.entries(asks).map(([id, ask]) => {
      const rule =
        entry.rule === null ? null : { ...entry.rule, ...(ask.rule || {}) };
      const category = ask.category || entry.category;
      const number = Object.entries(ask.params || {}).find(
        ([, reader]) => reader === "number",
      )?.[0];
      return {
        id,
        ruleId: entry.id,
        answers: entry.answers,
        says: ask.says,
        rule,
        ...(ask.params ? { params: ask.params } : {}),
        ...(category ? { category } : {}),
        conditions: conditionsOf(ask),
        ...(number ? { number } : {}),
        legacy: !!(ask.legacy || entry.legacy),
      };
    });
  });
}
