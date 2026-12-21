import { JobsOptionMatch } from "./option-match.js";
import { JobsProfileAnswers } from "./profile-answers.js";

// Cards expose a projection of the stored record. A title may be the
// major, a degree fallback, or an empty placeholder. No mutation here.
const norm = (value) => JobsOptionMatch.normalize(value);
const same = (a, b) => !!norm(a) && norm(a) === norm(b);
const month = (m, y) => y + "-" + m.padStart(2, "0");
export const oracleMonths = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const range =
  /(?:^|\s)(\d{1,2})\/(\d{4})\s*[-–—]\s*(?:(\d{1,2})\/(\d{4})|Present|Current)\s*$/i;

export function oracleCard(section, title, subtitle, invalid) {
  const dates = section === "Experience" && subtitle.match(range);
  const unnamed =
    section === "Education"
      ? /^unnamed major$/i.test(title)
      : section === "Experience" && /^unnamed job title$/i.test(title);
  return {
    title: unnamed ? "" : title,
    subtitle: dates ? subtitle.slice(0, dates.index).trim() : subtitle,
    start: dates ? month(dates[1], dates[2]) : "",
    end: dates ? (dates[3] ? month(dates[3], dates[4]) : "current") : "",
    invalid,
    placeholder: invalid && unnamed && !subtitle,
  };
}

// The combined timeline puts the dates in accessible text. Its left
// column shows the job title alone, even when the employer was saved.
export function oracleTimelineCard(section, title, subtitle, period, invalid) {
  const card = oracleCard(section, title, subtitle, invalid);
  const parts = period.trim().match(/^from\s+(.+?)\s+to\s+(.+)$/i);
  if (!parts) return null;
  // An imported record may have a school and major but no dates. Keep
  // that card in the inventory. Unknown or half-rendered text still blocks.
  const date = (part) => {
    if (/^no date provided$/i.test(part)) return "";
    const match = part.match(/^([a-z]+)\s+(\d{4})$/i);
    if (!match) return null;
    const index = oracleMonths.findIndex((m) => same(m, match[1]));
    return index < 0 ? null : month(String(index + 1), match[2]);
  };
  const start = date(parts[1]);
  const end = /^(present|current)$/i.test(parts[2])
    ? "current"
    : date(parts[2]);
  if (start === null || end === null || (start && end && end < start))
    return null;
  return { ...card, timeline: true, start, end };
}

function matchesDegree(value, entry) {
  return (
    !!entry.degree && !!JobsProfileAnswers.degreeSpec(entry).select([value])
  );
}

// CX searches substrings, but only a whole catalog label can identify a
// skill. Use the same aliases to reserve existing cards and verify each save.
export function oracleSkillSpec(skill) {
  const spec = JobsProfileAnswers.skillSpec(skill);
  if (!spec) return null;
  switch (norm(skill)) {
    case "c":
      return { ...spec, queries: ["C Programming", "C"] };
    case "react":
      spec.tiers.push(["React.js"]);
      spec.tiers.push(["React Framework"]);
      break;
    case "express":
      spec.tiers.push(["Express.js"]);
      break;
    case "git":
      spec.tiers.push(["Git Version Control"]);
      break;
    case "spring boot":
      // Boot implies Spring development, not any particular Spring module.
      spec.tiers.push(["Spring Development"]);
      return { ...spec, queries: [spec.answer, "Spring"] };
  }
  return spec;
}

function titleMatches(section, title, entry) {
  switch (section) {
    case "Education":
      return same(title, entry.fieldOfStudy) || matchesDegree(title, entry);
    case "Experience":
      return same(title, entry.jobTitle);
    case "Skills":
      return !!JobsOptionMatch.pick([title], oracleSkillSpec(entry.skill));
    case "Languages":
      return same(title, entry.language);
  }
}
function subtitleMatches(section, subtitle, entry) {
  return section === "Education"
    ? JobsProfileAnswers.schoolMatches(subtitle, entry.school)
    : same(subtitle, entry.company);
}
function missingTimelineDates(record, entry) {
  return (
    record.timeline &&
    ((!record.start && !!entry.startDate) ||
      (!record.end &&
        !!(entry.currentlyWorkHere || entry.endDate || entry.graduationDate)))
  );
}
function datesAgree(record, entry) {
  const end =
    entry.currentlyWorkHere === true
      ? "current"
      : (entry.endDate || entry.graduationDate)?.slice(0, 7);
  if (record.timeline && !record.subtitle && (!entry.startDate || !end))
    return false;
  return (
    (!record.start ||
      !entry.startDate ||
      record.start === entry.startDate.slice(0, 7)) &&
    (!record.end || !end || record.end === end)
  );
}

// An editor can have fewer identifying fields than its card. Never assign
// a populated editor by position, even when only one Profile record remains.
export function oracleEditorMatch(section, editor, entries) {
  if (!editor.title && !editor.subtitle) return null;
  const matches = entries.filter(
    (entry) =>
      (!editor.title ||
        (section === "Education"
          ? same(editor.title, entry.fieldOfStudy)
          : titleMatches(section, editor.title, entry))) &&
      (!editor.subtitle || subtitleMatches(section, editor.subtitle, entry)) &&
      (!editor.degree || matchesDegree(editor.degree, entry)) &&
      datesAgree(editor, entry),
  );
  return matches.length === 1 ? matches[0] : null;
}

export function oracleSaved(section, entry, card, sole) {
  if (card.invalid || !titleMatches(section, card.title, entry)) return false;
  if (
    card.timeline &&
    (!datesAgree(card, entry) || missingTimelineDates(card, entry))
  )
    return false;
  if (section === "Education")
    return card.subtitle
      ? subtitleMatches(section, card.subtitle, entry)
      : sole && same(card.title, entry.fieldOfStudy);
  if (section !== "Experience") return true;
  return (
    (subtitleMatches(section, card.subtitle, entry) ||
      (card.timeline && !card.subtitle && !!card.start && !!card.end)) &&
    datesAgree(card, entry) &&
    (!entry.startDate ||
      !(entry.endDate || entry.currentlyWorkHere) ||
      !!card.start)
  );
}

const review = (reason) => ({ kind: "review", reason });
// Reserve each stored record once. This same read is repeated immediately
// before saving, when an asynchronous import may have added more cards.
function reserveRecords(section, entries, cards, attempted, editing) {
  const paired = section === "Education" || section === "Experience";
  const claims = new Map();
  const repairs = [];
  const blanks = [];
  for (const card of cards) {
    if (card.placeholder) {
      blanks.push(card);
      continue;
    }
    const sparse = paired && (!card.title || !card.subtitle);
    const datedJob =
      section === "Experience" &&
      card.timeline &&
      card.title &&
      card.start &&
      card.end;
    const soleMajor =
      section === "Education" &&
      !card.invalid &&
      !editing &&
      cards.length === 1 &&
      entries.length === 1 &&
      !card.subtitle &&
      !missingTimelineDates(card, entries[0]) &&
      same(card.title, entries[0].fieldOfStudy);
    if (!card.title && !card.subtitle) return review("unknown_card");
    if (sparse && !datedJob && !soleMajor && (!card.invalid || !card.subtitle))
      return review("incomplete_identity");
    const identities = entries.filter(
      (entry) =>
        (!card.title || titleMatches(section, card.title, entry)) &&
        (!paired ||
          !card.subtitle ||
          subtitleMatches(section, card.subtitle, entry)),
    );
    const matches = identities.filter((entry) => datesAgree(card, entry));
    if (!matches.length) {
      // Keep unrelated saved records. A disagreement about a date or
      // degree on an imported record is not evidence of another record.
      if (
        card.invalid ||
        identities.length ||
        (section === "Education" &&
          entries.some((entry) =>
            subtitleMatches(section, card.subtitle, entry),
          ))
      )
        return review("conflicting_card");
      continue;
    }
    const [entry] = matches;
    if (matches.length !== 1 || claims.has(entry))
      return review("ambiguous_or_duplicate");
    claims.set(entry, card);
    const needsDates =
      missingTimelineDates(card, entry) ||
      (section === "Experience" &&
        entry.startDate &&
        (entry.endDate || entry.currentlyWorkHere) &&
        !card.start);
    const needsMajor =
      section === "Education" &&
      entry.fieldOfStudy &&
      !same(entry.fieldOfStudy, card.title);
    if (card.invalid || needsDates || (needsMajor && !attempted.has(entry)))
      repairs.push({ kind: "edit", entry, card });
  }
  const missing = entries.filter((entry) => !claims.has(entry));
  return { kind: "reserved", missing, repairs, blanks };
}

export function oracleStillMissing(section, entries, cards, entry) {
  const reservation = reserveRecords(section, entries, cards, new Set(), true);
  return reservation.kind === "reserved" && reservation.missing.includes(entry);
}

export function planOracleRecords(
  section,
  entries,
  cards,
  editor = null,
  attempted = new Set(),
) {
  const reservation = reserveRecords(
    section,
    entries,
    cards,
    attempted,
    !!editor,
  );
  if (reservation.kind === "review") return reservation;
  const { missing, repairs, blanks } = reservation;
  if (editor) {
    if (["Education", "Experience"].includes(section) && !editor.subtitle)
      return review("unidentified_editor");
    const entry = oracleEditorMatch(section, editor, entries);
    if (!entry || !missing.includes(entry))
      return review("unidentified_or_duplicate_editor");
    return { kind: "resume", entry };
  }
  if (repairs.length) return repairs[0];
  if (blanks.length) {
    if (blanks.length > missing.length) return review("extra_placeholder");
    return { kind: "edit", card: blanks[0], entry: missing[0] };
  }
  if (missing.length && section === "Skills")
    return { kind: "add", entry: missing[0], candidates: missing };
  if (missing.length) return { kind: "add", entry: missing[0] };
  return { kind: "done" };
}
