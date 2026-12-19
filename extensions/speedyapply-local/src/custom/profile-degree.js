import { JobsOptionMatch } from "./option-match.js";
import {
  normalizeAnswerText as normalize,
  literalSpec,
} from "./answer-text.js";
import { educationHistory } from "./education-history.js";
import { AnswerVocabulary } from "./answer-vocabulary.js";

const degreeKey = (value) =>
  normalize(value)
    .replace(/\s*\([±~]?\s*\d+ years? of education\)$/, "")
    .replace(/[.'()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const degreeLevels = AnswerVocabulary.degreeCatalog.levels;
/** @type {Array<[string,string[]]>} */
const degreeTypes = /** @type {any} */ (AnswerVocabulary.degreeCatalog.types);
export function degreeTiers(value) {
  const key = degreeKey(value),
    type = degreeTypes.find(([, labels]) =>
      labels.some((label) => degreeKey(label) === key),
    );
  if (type) return [type[1], degreeLevels[type[0]]];
  const level = Object.values(degreeLevels).find((labels) =>
    labels.some((label) => degreeKey(label) === key),
  );
  if (level) return [level];
  if (["high school", "high school diploma", "hs"].includes(key))
    return [["High School", "High School Diploma", "HS"]];
  if (
    [
      "ged",
      "general education development",
      "general educational development",
    ].includes(key)
  )
    return [
      [
        "GED",
        "G.E.D.",
        "General Education Development",
        "General Educational Development",
      ],
    ];
  return [[String(value ?? "").trim()]];
}
// The one degree rule for every ATS and every entrance (first fill,
// supplement, AI/remote). A confirmed subtype is preferred; a level-only
// answer never invents a subtype. Site wording ("College - Bachelor of Arts",
// "Bachelor's Degree", "Doctoral") is absorbed by equality and safe
// whole-phrase containment. A generic level may match a prefixed Degree
// label, but never a named subtype such as Bachelor of Science.
// Catalog labels such as Workday's "Bachelors of Arts or Science (Bachelors)"
// name the level in a trailing parenthesis. Such a label is the Profile's
// degree at that level when it names no subject or the Profile's subject.
const levelAlias = (alias) =>
  Object.values(degreeLevels).some((labels) =>
    labels.some((label) => degreeKey(label) === degreeKey(alias)),
  );
function catalogDegree(label, alias, subject) {
  const parts = normalize(label).match(/^(.*?)\s*\(([^()]+)\)$/);
  if (!parts || !levelAlias(alias) || degreeKey(parts[2]) !== degreeKey(alias))
    return false;
  const name = degreeKey(parts[1]);
  return !subject || new RegExp("\\b" + subject + "\\b").test(name);
}
export function degreeSpec(value) {
  const entry = value && typeof value === "object" ? value : { degree: value };
  value = entry.degree;
  const tiers = degreeTiers(value);
  const subject =
    tiers.length > 1
      ? degreeKey(tiers[0][0]).match(
          /^(?:bachelor|master|associate|doctor) of (.+)$/,
        )?.[1]
      : null;
  const base = {
    topic: "degree",
    tiers,
    equals: (label, alias) =>
      degreeKey(label) === degreeKey(alias) ||
      catalogDegree(label, alias, subject),
    containsTier: tiers.length - 1,
    containsWhen: (tier, alias) =>
      (tiers.length > 1 && tier === 0) || /\bdegree\b/i.test(alias),
  };
  const education = educationHistory(entry);
  const incomplete =
    education.attending === true || education.graduated === false;
  return {
    ...base,
    select: (labels) =>
      JobsOptionMatch.pick(
        labels.filter((label) => {
          const completed =
            /\b(?:conferred|awarded|completed|earned|graduated)\b/i.test(label);
          const negated =
            /\b(?:not|no|without|incomplete|in.progress|pursuing|candidate|expected)\b/i.test(
              label,
            );
          return !incomplete || !completed || negated;
        }),
        base,
      )?.label || null,
  };
}
export function educationTypeSpec(entry = {}) {
  if (entry.schoolType) return literalSpec("education_type", entry.schoolType);
  const tiers = degreeTiers(entry.degree),
    level = Object.keys(degreeLevels).find((key) =>
      tiers.some(
        (tier) =>
          tier === degreeLevels[key] ||
          tier.some((value) =>
            degreeLevels[key].some(
              (alias) => degreeKey(alias) === degreeKey(value),
            ),
          ),
      ),
    );
  // Degree level supports a broad school category. An associate degree
  // cannot establish vocational schooling, nor a doctorate a specialist school.
  const value =
    level === "bachelor" || level === "associate"
      ? "College / University"
      : level === "master" || level === "doctorate"
        ? "Graduate School"
        : /^(?:high school|ged)$/i.test(entry.degree || "")
          ? "High School"
          : null;
  return literalSpec("education_type", value);
}
export function highestEducation(entries = []) {
  if (entries.length === 1) return entries[0];
  const levels = ["highschool", "associate", "bachelor", "master", "doctorate"];
  const rank = (entry) => {
    const tiers = degreeTiers(entry.degree);
    const level = Object.keys(degreeLevels).find((key) =>
      tiers.some((tier) => tier === degreeLevels[key]),
    );
    return level
      ? levels.indexOf(level)
      : /^(?:high school|high school diploma|ged)$/i.test(entry.degree || "")
        ? 0
        : -1;
  };
  const ranked = entries.map((entry) => ({ entry, rank: rank(entry) }));
  if (ranked.some((item) => item.rank < 0)) return null;
  const highest = Math.max(...ranked.map((item) => item.rank)),
    matches = ranked.filter((item) => item.rank === highest);
  return matches.length === 1 ? matches[0].entry : null;
}
