// The answer service identifies the question type. This module turns that type
// into a Profile rule and reads any arguments it names.
import { JobsProfileContract } from "./profile-contract.js";
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
import { JobsOptionMatch } from "./option-match.js";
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

// Only recognize a complete affirmative caption. For branded notices the
// prefix must be the exact employer of the current posting.
export async function recognizeApplicationFields(fields, employer, recognize) {
  const local = {};
  const remaining = [];
  let company;
  for (const field of fields) {
    const label = questionText(field.question).replace(/\.$/, "");
    const match =
      ["checkbox", "custom-checkbox"].includes(field.type) &&
      !field.options?.length &&
      !hasAdditionalDescription(field.question, field) &&
      /^i (?:agree (?:with|to)|accept|acknowledge) (?:the )?(?:(.+?) )?(?:candidate|applicant|recruiting|recruitment|talent acquisition) privacy (?:notice|policy|statement)$/.exec(
        label,
      );
    if (
      match &&
      (!match[1] || match[1] === (company ??= normalize(await employer())))
    ) {
      local[field.fieldId] = { type: "application_terms" };
    } else remaining.push(field);
  }
  if (!remaining.length) return { types: local };
  const result = await recognize(remaining);
  return { ...result, types: { ...result.types, ...local } };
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

const employerName = (value) =>
  normalize(value)
    .replace(
      /[,\s]+(?:incorporated|inc|llc|corp|corporation|ltd|limited|plc)\.?$/u,
      "",
    )
    .trim();

function employerHistoryAnswer(question, profile, { factChoice, options }) {
  const employer = employerName(factChoice.employer);
  if (
    !employer ||
    !normalize(question).includes(normalize(factChoice.employer)) ||
    !Array.isArray(profile?.jobData)
  )
    return null;

  const field = "jobData.company";
  const employed = profile.jobData.some(
    (job) => employerName(job?.company) === employer,
  );
  if (employed) return { field, label: factChoice.label };

  // The Profile's work history is complete. For a plain binary choice the
  // opposite of the recognized employment option expresses its absence.
  const yes = JobsOptionMatch.pick(options, "Yes")?.label;
  const no = JobsOptionMatch.pick(options, "No")?.label;
  if (options.length === 2 && yes && no)
    return { field, label: factChoice.label === yes ? no : yes };

  // Match a fixed fact when choices have descriptions or qualifiers.
  return {
    field,
    matchValue: `The applicant has never been employed by ${factChoice.employer}.`,
  };
}

// The service marks the meaning of an offered option. Resolve the actual fact
// from the bound Profile before choosing or matching a label.
export function factChoiceAnswer(type, question, profile, context) {
  const fact = context.factChoice;
  if (!fact?.label || !context.options?.includes(fact.label)) return null;
  const app = profile?.applicationData || {};
  let field, matchValue;
  let label = fact.label;
  if (type === "employer_history") {
    const answer = employerHistoryAnswer(question, profile, context);
    if (!answer) return null;
    ({ field, label, matchValue } = answer);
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
    answer: label || matchValue,
    reason: "profile",
    profileOnly: true,
    optionSpec: {
      tiers: label ? [[label]] : [],
      equals: (label, alias) => label === alias,
    },
  };
}
