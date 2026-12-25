import { JobsProfileAnswers } from "./profile-answers.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { JobsOptionMatch } from "./option-match.js";
import { AnswerVocabulary } from "./answer-vocabulary.js";

// The Profile catalog supplies common aliases. Other country names and codes
// come from the browser's region names, including territories used by place pickers.
let regionNames;
function countrySuffix(value) {
  if (JobsProfileAnswers.country(value, { exact: true })) return true;
  if (!regionNames) {
    regionNames = new Set();
    const names = new Intl.DisplayNames(["en"], {
      type: "region",
      fallback: "none",
    });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const first of letters)
      for (const second of letters) {
        const code = first + second;
        const name = names.of(code);
        if (!name || code === "ZZ") continue;
        regionNames.add(code.toLowerCase());
        regionNames.add(JobsOptionMatch.normalize(name));
      }
  }
  return regionNames.has(JobsOptionMatch.normalize(value));
}

// A menu can load after the answer was requested. Translate only complete
// binary labels, keeping the original query and preferring an exact match.
const binaryLabels = new Map([
  ["yes", "是"],
  ["no", "否"],
  ["是", "Yes"],
  ["否", "No"],
]);

const applicabilityQueries =
  AnswerVocabulary.optionConcepts.applicability.not_applicable.filter(
    (label) => label !== "None",
  );

// A search query is bound to the current field. The existing component then finds an
// equivalent offered label and commits it through the same guarded writer.
export function searchAnswerSpec(answer, field, profile = {}, component = "") {
  if (
    !["search-choice", "combobox", "select-one"].includes(field.type) ||
    answer.kind !== "answer" ||
    !matchesAnswerRequest(answer, field) ||
    typeof answer.value !== "string" ||
    !answer.value.trim()
  )
    return null;
  if (
    JobsProfileAnswers.classify(field.question)?.field ===
      "educationData.school" ||
    profile.educationData?.some(
      (row) =>
        row.school &&
        JobsProfileAnswers.schoolMatches(row.school, answer.value),
    )
  )
    return JobsProfileAnswers.schoolSpec(
      field.options?.find((option) => option.value === answer.value)?.label ||
        answer.value,
    );
  if (field.type !== "search-choice") return null;
  const query = answer.value;
  const literal = { tiers: [[query]], query, strict: true };
  const normalized = JobsOptionMatch.loose(query);
  if (
    applicabilityQueries.some(
      (label) => JobsOptionMatch.loose(label) === normalized,
    )
  )
    return {
      ...literal,
      queries: [
        query,
        ...applicabilityQueries.filter(
          (label) => JobsOptionMatch.loose(label) !== normalized,
        ),
      ],
      stopOnCandidates: true,
    };
  const equivalent = binaryLabels.get(normalized);
  if (equivalent) return { ...literal, tiers: [[query], [equivalent]] };
  const parts = query.split(",").map((part) => part.trim());
  if (![2, 3].includes(parts.length) || !parts.every(Boolean)) return literal;

  const home = JobsProfileAnswers.locationSpec(profile.addressData);
  // A full Profile place already has a search strategy and a unique,
  // country-qualified match. Do not require autocomplete to understand
  // the entire display label as a query.
  if (parts.length === 3) return home?.equals(query) ? home : literal;
  const place = JobsProfileAnswers.locationSpec(query);
  const matchesHome = home && place.equals(home.answer);
  if (!component.endsWith("-location") && !matchesHome) return literal;

  return {
    ...literal,
    ...(matchesHome ? { queries: place.queries } : {}),
    select(labels) {
      const exact = JobsOptionMatch.pick(labels, literal);
      if (exact || JobsOptionMatch.last.reason === "ambiguous")
        return exact?.label;
      if (matchesHome) return JobsOptionMatch.pick(labels, home)?.label;
      const places = labels.filter(
        (label) =>
          place.equals(label) && countrySuffix(label.split(",").at(-1)),
      );
      return places.length === 1 ? places[0] : null;
    },
  };
}
