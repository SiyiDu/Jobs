// Resolve explicit Profile formats locally and turn judged types into rules.
import { AnswerVocabulary } from "./answer-vocabulary.js";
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

// An ordered list of canonical fields can specify a composite value. Match
// the entire caption and format together, never a fragment of an instruction.
const compositeFormats = new Map();
for (const { type, captions, layouts, separator } of [
  {
    type: "current_location",
    captions: ["location", "current location"],
    layouts: [
      ["city", "state"],
      ["city", "state", "country"],
    ],
    separator: ", ",
  },
  {
    type: "full_name",
    captions: ["name", "full name", "legal name"],
    layouts: [
      ["firstName", "lastName"],
      ["firstName", "middleName", "lastName"],
    ],
    separator: " ",
  },
]) {
  const group = JobsQuestionTypeVocabulary.types[type].rule.field.split(".")[0];
  const formats = new Map();
  for (const parts of layouts) {
    // Expand aliases once from the same vocabulary used for single fields.
    let labels = [""];
    for (const part of parts) {
      const aliases = Object.entries(AnswerVocabulary.localFields)
        .filter(([, rule]) => rule.field === group + "." + part)
        .map(([label]) => label);
      labels = labels.flatMap((prefix) =>
        aliases.map((alias) => (prefix ? prefix + separator + alias : alias)),
      );
    }
    for (const label of labels) formats.set(label, { type, parts, separator });
  }
  for (const caption of captions) compositeFormats.set(caption, formats);
}

export function compositeFieldRule(label, context) {
  const inline = label.match(/^([^()]+)\(([^()]+)\)$/);
  const caption = (inline?.[1] ?? label).trim().replace(/:$/, "").trim();
  const formats = compositeFormats.get(caption);
  if (!formats) return null;
  const description = normalize(context.description);
  if (inline && description && description !== label) return null;
  const format = (inline?.[2] ?? description)
    .replace(/^\(([^()]+)\)$/, "$1")
    .trim()
    .replace(/\s*,\s*/g, ", ");
  const match = formats.get(format);
  if (!match) return null;
  const { type, parts, separator } = match;
  return { ...questionTypeRule(type, label), parts, separator };
}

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
export function questionTypeRule(type, question) {
  if (type === "graduation_detail") {
    const windows = graduationWindow(questionText(question));
    return windows
      ? {
          topic: "graduation",
          field: "educationData.graduationDate",
          theme: "education",
          kind: "graduation-window",
          windows,
        }
      : null;
  }
  const entry = JobsQuestionTypeVocabulary.types[type];
  if (!entry?.rule) return null;
  const rule = { ...entry.rule },
    q = questionText(question);
  for (const [name, reader] of Object.entries(entry.params || {})) {
    rule[name] = readers[reader](q, name);
    if (rule[name] === undefined) return null;
  }
  return rule;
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
