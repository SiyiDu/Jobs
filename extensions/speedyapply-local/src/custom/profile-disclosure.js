import { JobsOptionMatch } from "./option-match.js";
import { normalizeAnswerText as normalize } from "./answer-text.js";

// One EEO vocabulary for every ATS (gender, race, Hispanic/Latino, disability,
// veteran): the Profile value's own wording, then the site wordings the
// adapters had collected. Only known presentation/country suffixes are
// equivalent; "Asian" must not become "South Asian", nor "Male" transgender.
// Empty or absent facts remain unknown; only explicit choices mean decline.
const declineWords = [
  "Decline to self-identify",
  "Decline To Self Identify",
  "Decline to Self Identify",
  "I choose not to disclose",
  "I do not wish to disclose",
  "I do not wish to answer",
  "I don't wish to answer",
  "I do not want to answer",
  "Prefer not to say",
  "Prefer not to answer",
  "I prefer not to answer",
  "I prefer not to disclose",
  "Prefer not to disclose",
  "I don't wish to disclose",
  "Decline to state",
  "Decline to answer",
  "I decline self-identification",
  "I choose not to self-identify",
  "I do not wish to self-identify",
  "I choose not to identify",
  "I do not wish to respond",
  "I prefer not to specify",
  "Decline to declare",
  "I do not wish to provide this information",
  "I do not wish to share",
  "Not declared",
  "Not specified",
  "Not disclosed",
  "Undeclared",
  "Unspecified",
  "Undisclosed",
  "Opt Out",
  "Decline",
];
const raceWords = {
  "American Indian or Alaska Native": [
    "American Indian or Alaska Native",
    "American Indian or Alaskan Native",
    "Native American or Alaska Native",
    "Native American or Alaskan Native",
    "Indigenous Peoples, First Nations, Native American, or Alaska Native",
  ],
  Asian: ["Asian", "Asian or Asian American"],
  "Black or African American": [
    "Black or African American",
    "African American",
    "Black",
  ],
  "Hispanic or Latino": [
    "Hispanic or Latino",
    "Hispanic, Latino, or Spanish origin",
    "Hispanic/Latino",
    "Hispanic",
  ],
  "Native Hawaiian or Other Pacific Islander": [
    "Native Hawaiian or Other Pacific Islander",
    "Native Hawaiian / Other Pacific Islander",
    "Native Hawaiian or Pacific Islander",
  ],
  White: ["White", "White / Caucasian", "Caucasian"],
  "Two or More Races": [
    "Two or More Races",
    "Two or more races",
    "Multiracial",
  ],
};
const undisclosed = (value) =>
  value === "I choose not to disclose" || value === "undisclosed";
// How a site presents an option is no part of its meaning: a list number
// ("2. Man", "2 - Asian"), the "Yes," / "No," that opens a full statement,
// the definition printed after a category ("Asian - A person having
// origins in…") and the spellings of Latino. The statement stays exact.
const eeoText = (value) =>
  normalize(value)
    .replace(/^\d{1,2}\s*[.):–—-]\s+/, "")
    .replace(/^(?:yes|no)\s*[,:–—-]\s*(?=\S)/, "")
    .replace(
      /(?<=\S)\s*[(:–—-]*\s*(?:a person (?:having origins|of)\b|all persons who\b).*$/,
      "",
    )
    .replace(/african-american/g, "african american")
    .replace(/\blatin[xe]\b/g, "latino")
    .replace(/hispanic\s*\/\s*latino/g, "hispanic or latino");
// The qualifier a combined list adds to a race category. Choosing such an
// option states that second identity too, so it needs its own fact.
const nonHispanic =
  /\bnot (?:hispanic or latino|latino or hispanic)\b|\bno hispanic origin\b/;
// A refusal to state the fact, however the site words it ("I prefer not to
// say", "Choose not to disclose", "Declined to state"). What is refused
// stays, so two different refusals in one list remain two options.
const refusal =
  /^(?:i )?(?:(?:do not|don't) (?:wish|want) to|wish (?:to not|not to)|(?:prefer|choose|elect) not to|declined? to) (say|answer|respond|disclose|state|declare|specify|provide|share|identify|self[- ]identify)(?: (?:this information|my status|(?:for|my) protected veteran status))?$/;
const eeoKey = (value) =>
  eeoText(value)
    .replace(/[.!]+$/, "")
    .replace(/\s*\(united states(?: of america)?\)/g, "")
    .replace(
      /\s*\(not (?:hispanic or latino|latino or hispanic)\)|,\s*not hispanic or latino$|\s*\/\s*no hispanic origin$/g,
      "",
    )
    .replace(/[.!]+$/, "")
    .trim()
    .replace(refusal, (_, what) => "decline to " + what.replace(" ", "-"));
export function eeoSpec(topic, employment = {}, context = {}) {
  const key = (label) => {
    const text = eeoKey(label);
    return topic === "veteran" || topic === "protected_veteran"
      ? text
          .replace(/^(?:i am|i identify as) /, "")
          .replace(/^(not )?an? /, "$1")
          .replace(/^declines /, "decline ")
      : text;
  };
  const spec = (tiers, extra = {}) => ({
    topic: "eeo:" + topic,
    tiers,
    replaceDefault: (labels) =>
      labels.length === 1 &&
      !!JobsOptionMatch.pick(labels, { tiers: [declineWords] }),
    equals: (label, alias) =>
      (!nonHispanic.test(eeoText(label)) ||
        topic === "hispanic" ||
        employment.hispanicOrLatino === false) &&
      key(label) === key(alias),
    ...extra,
  });
  const decline = () => spec([declineWords], { declined: true });
  if (topic === "ethnicity") {
    // Some forms split ethnicity (Hispanic/Latino) from race; others put
    // race categories in this list. Only options supported by either fact
    // are eligible, and the explicit ethnicity choice takes precedence.
    const hispanic = eeoSpec("hispanic", employment),
      race = eeoSpec("race", employment);
    if (!hispanic && !race) return null;
    return spec([...(hispanic?.tiers || []), ...(race?.tiers || [])], {
      answer: race?.tiers[0][0] || hispanic?.tiers[0][0],
    });
  }
  if (topic === "gender") {
    const value = employment.gender;
    if (value === "Male") return spec([["Male", "Man"]]);
    if (value === "Female") return spec([["Female", "Woman"]]);
    if (value === "Non-Binary")
      return spec([
        ["Non-Binary", "Nonbinary", "Non-binary", "Genderqueer/Non-Binary"],
        declineWords,
      ]);
    return undisclosed(value) ? decline() : null;
  }
  if (topic === "race") {
    const value = employment.ethnicity;
    // A combined race/ethnicity list gives the confirmed Hispanic category
    // precedence. A separate race list must retain the independently known
    // race when that category is absent; Hispanic identity does not erase it.
    const tiers =
      employment.hispanicOrLatino === true
        ? [raceWords["Hispanic or Latino"]]
        : [];
    if (undisclosed(value)) tiers.push(declineWords);
    else if (typeof value === "string" && value.trim())
      tiers.push(raceWords[value] || [value]);
    return tiers.length ? spec(tiers) : null;
  }
  if (topic === "hispanic") {
    // Race alone cannot establish non-Hispanic identity (e.g. Asian Latino).
    const value =
      employment.hispanicOrLatino === undefined
        ? undisclosed(employment.ethnicity)
          ? "undisclosed"
          : employment.ethnicity === "Hispanic or Latino"
            ? true
            : null
        : employment.hispanicOrLatino;
    if (value === true)
      return spec([["Yes", "Hispanic or Latino", "Hispanic / Latino"]]);
    if (value === false)
      return spec([["No", "Not Hispanic or Latino", "Not Hispanic/Latino"]]);
    return undisclosed(value) ? decline() : null;
  }
  if (topic === "disability") {
    const value = employment.disability;
    if (value === true)
      return spec(
        [
          [
            "Yes",
            "Yes, I have a disability",
            "Yes, I have a disability (or previously had a disability)",
            "Yes, I have a disability, or have had one in the past",
            "Yes, I have a disability or have had one in the past",
          ],
        ],
        { matchValue: "I have a disability or have had one in the past." },
      );
    if (value === false)
      return spec(
        [
          [
            "No",
            "No, I do not have a disability",
            "No, I do not have a disability and have not had one in the past",
            "No, I do not have a disability and I have not had one in the past",
            "No, I don't have a disability",
          ],
        ],
        {
          matchValue:
            "I do not have a disability and have not had one in the past.",
        },
      );
    return undisclosed(value) ? decline() : null;
  }
  if (topic === "veteran" || topic === "protected_veteran") {
    const value = employment.veteran;
    // "Not a veteran" is exact wording only: "No" alone may belong to a
    // protected-veteran question with a different meaning.
    if (value === false)
      return spec(
        [
          ...(employment.militaryService === "never"
            ? [
                [
                  "I am not a veteran and I have not served in the Armed Forces of the United States of America",
                ],
              ]
            : []),
          [
            "No",
            "I am not a veteran",
            "I do not identify as a veteran",
            "I am not a protected veteran",
          ],
        ],
        {
          matchValue:
            employment.militaryService === "never"
              ? "I am not a veteran and I have never served in the military."
              : "I am not a veteran.",
        },
      );
    if (value === true && topic === "veteran" && context.knownQuestion)
      return spec([["Yes", "I am a veteran", "I identify as a veteran"]]);
    return undisclosed(value) ? decline() : null;
  }
  return null;
}
