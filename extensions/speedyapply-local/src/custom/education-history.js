import { calendarDate } from "./calendar-date.js";

// A projected end month, attendance today and an awarded degree answer different questions.
export function educationHistory(
  entry = {},
  today = new Date().toISOString().slice(0, 10),
) {
  const month = today.slice(0, 7);
  const exact = calendarDate(entry.graduationDate)?.iso;
  const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
  const awardMonth = monthPattern.test(entry.graduationDate)
    ? entry.graduationDate
    : exact?.slice(0, 7);
  const end = exact || awardMonth || entry.endDate;
  const endMonth = monthPattern.test(end?.slice(0, 7) || "")
    ? end.slice(0, 7)
    : undefined;
  const conflict =
    entry.currentlyAttending === false &&
    (exact && today.length === 10 ? exact > today : endMonth >= month);
  const attending =
    !conflict && typeof entry.currentlyAttending === "boolean"
      ? entry.currentlyAttending
      : undefined;
  let graduated;
  if (
    endMonth > month ||
    (exact && today.length === 10 && exact > today) ||
    (attending === true && (!endMonth || endMonth === month))
  )
    graduated = false;
  else if (
    awardMonth &&
    attending !== true &&
    (awardMonth < month || (exact && today.length === 10 && exact <= today))
  )
    graduated = true;
  const attendanceEnd = attending === true || conflict ? undefined : end;
  return { attending, graduated, conflict, end, attendanceEnd };
}
