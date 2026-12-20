import { JobsProfileContract } from "./profile-contract.js";
const canonical = (question) =>
  String(question || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[?*:。？]+$/g, "")
    .trim();
// The Profile field each canonical label is answered from.
const factFields = Object.freeze({
  "visa status": "applicationData.visaStatus",
  "immigration status": "applicationData.visaStatus",
  "available until": "applicationData.availableUntil",
  "internship end date": "applicationData.availableUntil",
  citizenship: "employmentData.citizenships",
  nationality: "employmentData.citizenships",
});
const usCitizen =
  /^are you (?:a (?:u\.?s\.?|united states)|an american) citizen$/;
const identityLabels = Object.freeze([
  "gender identity",
  "sexual orientation",
  "are you transgender",
  "are you lgbtq+",
  "do you identify as lgbtq+",
]);
// Which Profile field a canonical label reads, whatever the Profile holds; the
// review uses it to tell its key (eligibility) answers.
export function extraField(question) {
  const label = canonical(question);
  return (
    factFields[label] ||
    (usCitizen.test(label)
      ? "employmentData.citizenships"
      : identityLabels.includes(label)
        ? "employmentData.identityDefaults"
        : null)
  );
}
// Canonical new Profile facts shared by all ATS adapters. Defaults remain after
// same-question person answers in the server evaluator, never ahead of them.
export function extraProfileAnswer(
  question,
  profile,
  context = {},
  knownLabel,
) {
  if (!knownLabel && context.description?.trim()) return null;
  const label = knownLabel || canonical(question);
  const app = profile?.applicationData || {},
    emp = profile?.employmentData || {};
  const values = {
    "applicationData.visaStatus": app.visaStatus,
    "applicationData.availableUntil": app.availableUntil,
    "employmentData.citizenships":
      emp.citizenships?.length === 1 ? emp.citizenships[0] : null,
  };
  let field = factFields[label],
    value = field ? values[field] : undefined;
  let kind = "literal",
    aliases = [];
  const boolean = (path, value) => {
    field = path;
    kind = "boolean";
    return typeof value === "boolean" ? (value ? "Yes" : "No") : null;
  };
  if (usCitizen.test(label)) {
    const country = (value) => {
      const key = value.trim().toLowerCase();
      return (
        {
          美国: "united states",
          美國: "united states",
          us: "united states",
          usa: "united states",
          "u.s.": "united states",
          "united states of america": "united states",
          中国: "china",
          中國: "china",
          cn: "china",
          ca: "canada",
        }[key] || key
      );
    };
    const countries = (emp.citizenships || []).map(country);
    const known = new Set(JobsProfileContract.options.countries.map(country));
    value = boolean(
      "employmentData.citizenships",
      countries.length
        ? countries.includes("united states")
          ? true
          : countries.every((v) => known.has(v))
            ? false
            : undefined
        : app.visaStatus === "US citizen"
          ? true
          : undefined,
    );
  }
  if (identityLabels.includes(label)) {
    field = "employmentData.identityDefaults";
    if (emp.identityDefaults === "undisclosed") {
      value = "Prefer not to disclose";
      aliases = [value, "Prefer not to answer", "I choose not to disclose"];
    } else if (emp.identityDefaults === "cis_heterosexual") {
      value =
        label === "gender identity"
          ? emp.gender
          : label === "sexual orientation"
            ? "Heterosexual"
            : boolean(field, false);
      if (label === "sexual orientation")
        aliases = [value, "Straight", "Heterosexual or straight"];
    }
  }
  if (!field) return null;
  if (value === undefined || value === null || value === "") return null;
  if (field === "applicationData.availableUntil") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
      return {
        field,
        answer: null,
        aliases: [],
        reason: "missing_day_precision",
      };
    kind = "exact-date";
  }
  return {
    field,
    topic: field,
    answer: String(value),
    aliases: aliases.length ? aliases : [String(value)],
    kind,
    profileOnly: true,
    source: "profile",
    reason: "profile",
  };
}
