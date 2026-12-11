import { calendarDate } from "./calendar-date.js";

const months =
  "january february march april may june july august september october november december".split(
    " ",
  );

function period(value) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  let exact = calendarDate(text);
  if (exact) return [exact.iso, exact.iso];
  const named = text.match(/^([a-z]+)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
  let month = text.match(/^(\d{4})-(0[1-9]|1[0-2])$/)?.[0];
  if (named) {
    const index = months.findIndex(
      (name) => name === named[1] || name.slice(0, 3) === named[1],
    );
    if (index < 0) return null;
    month = named[3] + "-" + String(index + 1).padStart(2, "0");
    if (named[2]) {
      exact = calendarDate(month + "-" + named[2].padStart(2, "0"));
      return exact ? [exact.iso, exact.iso] : null;
    }
  }
  if (month) {
    const last = [31, 30, 29, 28].find((day) =>
      calendarDate(month + "-" + day),
    );
    return last ? [month + "-01", month + "-" + last] : null;
  }
  return /^\d{4}$/.test(text) && text !== "0000"
    ? [text + "-01-01", text + "-12-31"]
    : null;
}

// Read the date expressions of a recognized graduation question. A statement
// with qualifications outside this grammar goes back to the answer service.
export function graduationWindow(question) {
  const text = question
    .replace(/[?*✱]+$/, "")
    .trim()
    .replace(/\b(?:on or before|before or on|no later than)\b/g, "by")
    .replace(/\b(?:on or after|after or on|no earlier than)\b/g, "since");
  const subject =
    /^(?:(?:have|did|will|do|are) you |you |is your expected )?(?:already |(?:expect|plan|expected|planning|going|on track) to )?graduat(?:e|ed|ing|ion date)\s+/;
  const clauses = text.split(/\s+or\s+/);
  if (!subject.test(clauses[0])) return null;
  const windows = clauses.map((clause) => {
    const past = /^(?:have|did) you\b/.test(clause);
    const expression = clause.replace(subject, "");
    const range = expression.match(
      /^(?:between (.+) and (.+)|from (.+) (?:to|through) (.+))$/,
    );
    if (range) {
      const start = period(range[1] ?? range[3]);
      const end = period(range[2] ?? range[4]);
      return start && end && start[0] <= end[1]
        ? { start: start[0], end: end[1], past }
        : null;
    }
    const bound = expression.match(/^(in|on|before|by|after|since) (.+)$/);
    if (!bound) return null;
    const days = period(bound[2]);
    if (!days) return null;
    const [start, end] = days;
    switch (bound[1]) {
      case "before":
        return { before: start, past };
      case "by":
        return { end, past };
      case "after":
        return { after: end, past };
      case "since":
        return { start, past };
      default:
        return { start, end, past };
    }
  });
  return windows.every(Boolean) ? windows : null;
}

export function graduationWindowAnswer(windows, educations, today) {
  const choices = educations.map((entry) => {
    if (
      entry.graduationDate &&
      entry.endDate &&
      entry.graduationDate.slice(0, 7) !== entry.endDate
    )
      return undefined;
    const dates = period(entry.graduationDate || entry.endDate);
    if (!dates) return undefined;
    const inside = (day, window) =>
      (!window.start || day >= window.start) &&
      (!window.end || day <= window.end) &&
      (!window.before || day < window.before) &&
      (!window.after || day > window.after);
    const [first, last] = dates;
    const graduated =
      first > today
        ? false
        : entry.graduationDate &&
            entry.currentlyAttending !== true &&
            last <= today
          ? true
          : undefined;
    const results = windows.map((window) => {
      if (
        (window.start && last < window.start) ||
        (window.end && first > window.end) ||
        (window.before && first >= window.before) ||
        (window.after && last <= window.after)
      )
        return false;
      if (!inside(first, window) || !inside(last, window)) return undefined;
      return window.past ? graduated : true;
    });
    return results.includes(true)
      ? true
      : results.every((value) => value === false)
        ? false
        : undefined;
  });
  return choices.length && choices.every((choice) => choice === choices[0])
    ? choices[0]
    : undefined;
}
