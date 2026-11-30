import { JobsProfileAnswers } from "./profile-answers.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { JobsOptionMatch } from "./option-match.js";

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
  const parts = query.split(",").map((part) => part.trim());
  if (parts.length !== 2 || !parts.every(Boolean)) return literal;

  const place = JobsProfileAnswers.locationSpec(query);
  const home = JobsProfileAnswers.locationSpec(profile.addressData);
  const matchesHome = home && place.equals(home.answer);
  if (!component.endsWith("-location") && !matchesHome) return literal;

  return {
    ...literal,
    select(labels) {
      const exact = JobsOptionMatch.pick(labels, literal);
      if (exact || JobsOptionMatch.last.reason === "ambiguous")
        return exact?.label;
      const places = labels.filter(
        (label) =>
          place.equals(label) &&
          (countrySuffix(label.split(",").at(-1)) ||
            (matchesHome && home.equals(label))),
      );
      if (places.length !== 1) return null;
      return !matchesHome || home.equals(places[0]) ? places[0] : null;
    },
  };
}
