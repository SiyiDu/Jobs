// Shared question types. The answer service names which supported question a
// field asks (jobs_radar/question_types.py); this module turns that name into
// the rule profile-answers answers with. Wording is never matched here: a
// question type comes from that judgment or from an exact canonical label.
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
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
export function questionTypeRule(type, question) {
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
