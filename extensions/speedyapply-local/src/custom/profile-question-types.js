// The answer service identifies the question type. This module turns that type
// into a Profile rule and reads any arguments it names.
import { JobsProfileContract } from "./profile-contract.js";
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
import { graduationWindow } from "./graduation-window.js";
const normalize = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const questionText = (question) =>
  normalize(question)
    .replace(/[\s*✱]+$/g, "")
    .replace(/\s*\((?:optional|required)\)([?:.]?)$/, "$1");

// Some wrappers repeat the caption and all option labels as help text. This
// adds no condition, but any text beyond those exact readings still does.
export function hasAdditionalDescription(question, context = {}) {
  const caption = (text) => questionText(text).replace(/[\s*✱?:.]+$/g, "");
  const description = caption(context.description);
  if (!description || description === caption(question)) return false;
  // A date control's own state ("current value is MM/DD/YYYY / /") is a
  // format hint or the value already entered, not an instruction.
  if (
    !description
      .replace(/\bcurrent value is\b/g, " ")
      .replace(/\b(?:mm|dd|yyyy|yy|\d{1,4})\b/g, " ")
      .replace(/[\s/.\-:]+/g, "")
  )
    return false;
  const options = (context.options || []).map((option) =>
    questionText(typeof option === "string" ? option : option.label),
  );
  return ![
    options.join(" "),
    [questionText(question), ...options].join(" "),
  ].some((text) => caption(text) === description);
}

// Values a type takes from its question once it is known: the precision a
// date is asked in, and the one number a threshold question names.
const limits = {
  requiredScale: (n) => n > 0 && n <= 100,
  requiredHours: (n) => n > 0 && n <= 168,
  minimum: (n) => n >= 10 && n < 100,
  maximumExclusive: (n) => n >= 10 && n < 100,
};
const readers = {
  date: (q) =>
    /\bday\b|\bdd\b/.test(q)
      ? "exact-date"
      : /\bmonth\b/.test(q) && !/\byear\b/.test(q)
        ? "month"
        : /\byear\b/.test(q) && !/\bmonth\b/.test(q)
          ? "year"
          : "month-year",
  number: (q, name) => {
    const numbers = [...new Set(q.match(/\d+(?:\.\d+)?/g) || [])].map(Number);
    return numbers.length === 1 && limits[name]?.(numbers[0])
      ? numbers[0]
      : undefined;
  },
};

// The rule for a named type, or null when the type is answered by the answer
// service or its question does not state the value the rule needs.
export function questionTypeRule(type, question, context = {}) {
  const { parameters, description = "" } = context;
  if (parameters === null) return null;
  const text = questionText([question, description].filter(Boolean).join(" "));
  if (type === "graduation_detail") {
    const years = ["any", "first"].includes(parameters?.years)
      ? [...new Set(text.match(/\b(?:19|20)\d{2}\b/g) || [])]
      : [];
    const windows = years.length
      ? years.map((year) => ({ start: year + "-01-01", end: year + "-12-31" }))
      : graduationWindow(questionText(question));
    return windows
      ? {
          topic: "graduation",
          field: "educationData.graduationDate",
          theme: "education",
          kind: "graduation-window",
          windows,
          firstDegree: parameters?.years === "first",
        }
      : null;
  }
  const entry = JobsQuestionTypeVocabulary.types[type];
  if (!entry?.rule) return null;
  const rule = { ...entry.rule };
  for (const [name, reader] of Object.entries(entry.params || {})) {
    if (parameters && reader === "number") {
      const number = Number(parameters[name]);
      if (
        !limits[name]?.(number) ||
        !(text.match(/\d+(?:\.\d+)?/g) || []).map(Number).includes(number)
      )
        return null;
      rule[name] = number;
      if (["requiredHours", "minimum"].includes(name)) {
        if (!["gt", "gte"].includes(parameters.comparison)) return null;
        rule.strictMinimum = parameters.comparison === "gt";
      }
    } else if (parameters && reader === "date") {
      if (
        !["year", "month", "month-year", "exact-date"].includes(
          parameters.precision,
        )
      )
        return null;
      rule[name] = parameters.precision;
    } else
      rule[name] = readers[reader](
        reader === "number" ? text : questionText(question),
        name,
      );
    if (rule[name] === undefined) return null;
  }
  if (type === "current_school") rule.currentSchool = true;
  if (type === "degree_level_including_current") rule.includingCurrent = true;
  if (type === "sponsorship" && parameters) {
    if (!["now", "future", "general", "combined"].includes(parameters.timing))
      return null;
    rule.timing = parameters.timing;
  }
  return rule;
}

// A confirmed declaration names the affirmative control. A generic consent,
// an opt-out or a single option by itself provides no authority to accept.
export function declarationAnswer(rule, profile, context) {
  if (
    !profile?.applicationData?.defaultAnswers?.includes(rule.serverDeclaration)
  )
    return null;
  const checkbox = ["checkbox", "custom-checkbox"].includes(context.inputType);
  const label = context.parameters?.affirm;
  if (
    !checkbox &&
    (!label || context.options?.filter((item) => item === label).length !== 1)
  )
    return null;
  return {
    ...rule,
    field: "applicationData.defaultAnswers",
    topic: "application_terms",
    kind: checkbox ? "boolean" : "text",
    answer: checkbox ? "Yes" : label,
    reason: "profile",
    profileOnly: true,
    ...(checkbox
      ? { aliases: ["Yes"] }
      : { optionSpec: { tiers: [[label]], equals: (a, b) => a === b } }),
  };
}

// The service marks a meaning, never the applicant's answer. Bind the
// marked label to the current options and resolve the fact on this page.
export function factChoiceAnswer(type, question, profile, context) {
  const fact = context.factChoice;
  if (!fact?.label || !context.options?.includes(fact.label)) return null;
  const app = profile?.applicationData || {};
  let field;
  if (type === "employer_history") {
    // A listed job proves employment. Absence from a resume proves nothing.
    const employer = normalize(fact.employer);
    if (
      !employer ||
      !normalize(question).includes(employer) ||
      !profile?.jobData?.some((job) => normalize(job.company) === employer)
    )
      return null;
    field = "jobData.company";
  } else if (type === "special_disclosure") {
    const key = fact.declaration;
    const enabled = app.defaultAnswers || [];
    const covered =
      JobsProfileContract.schema["x-defaultAnswerCovers"].unrecorded;
    if (
      !covered.includes(key) ||
      !(enabled.includes(key) || enabled.includes("unrecorded"))
    )
      return null;
    // Let the normal answer service compare written exceptions with this
    // employer. An explicit structured fact also takes precedence.
    if (
      app.notes?.circumstances?.trim() ||
      (key === "conflicts" && app.hasRelatedPeopleAtWork === true)
    )
      return null;
    const clearance = profile?.employmentData?.usSecurityClearanceStatus;
    if (key === "clearance" && clearance && clearance !== "Never held")
      return null;
    field = "applicationData.defaultAnswers";
  } else return null;
  return {
    field,
    topic: type,
    theme: type === "special_disclosure" ? "disclosures" : "employment",
    answer: fact.label,
    reason: "profile",
    profileOnly: true,
    optionSpec: {
      tiers: [[fact.label]],
      equals: (label, alias) => label === alias,
    },
  };
}
