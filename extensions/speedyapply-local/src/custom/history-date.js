import { calendarDate } from "./calendar-date.js";
import { JobsAnswerPolicy } from "./answer-policy.js";

// A form-filling convention for history fields; the source Profile stays unchanged.
export function historyDate(value) {
  const exact = calendarDate(value);
  if (exact) return exact.iso;
  if (
    typeof value !== "string" ||
    !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value)
  )
    return undefined;
  const policy = JobsAnswerPolicy.fillingDefaults.historyDate;
  const weekday = new Date(value + "-01T00:00:00Z").getUTCDay();
  const day =
    1 + ((policy.weekday - weekday + 7) % 7) + 7 * (policy.ordinal - 1);
  return `${value}-${String(day).padStart(2, "0")}`;
}
