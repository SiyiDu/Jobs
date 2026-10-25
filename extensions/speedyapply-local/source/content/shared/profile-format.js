import { format, parse } from "date-fns";
import { historyDate } from "../../../src/custom/history-date.js";
export function jobsFormatProfileMonth(value, pattern) {
  // History adapters share this formatter for month-only and full-date fields.
  return jobsFormatHistoryDate(value, pattern);
}
export function jobsFormatProfileDate(value, pattern = "MM/dd/yyyy") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return undefined;
  const parsed = parse(value, "yyyy-MM-dd", new Date());
  if (Number.isNaN(parsed.getTime()) || format(parsed, "yyyy-MM-dd") !== value)
    return undefined;
  return format(parsed, pattern);
}
// Owner-authorized history-date preference: when only a month is recorded,
// use its second Monday for a form requiring a full date. Keep Profile facts intact.
export function jobsFormatHistoryDate(value, pattern = "yyyy-MM-dd") {
  return jobsFormatProfileDate(historyDate(value), pattern);
}
export function jobsFormatToday(pattern = "MM/dd/yyyy") {
  return format(new Date(), pattern);
}
export function jobsIsProfileMonthInPast(value) {
  const [year, month] = value.split("-");
  return new Date(Number(year), Number(month) - 1) < new Date();
}
export function jobsProfileWebsiteEntries(websites) {
  return [
    { name: "LinkedIn", url: websites.linkedin },
    { name: "GitHub", url: websites.github },
    { name: "X aka Twitter", url: websites.twitter },
    { name: "Personal", url: websites.personal },
    ...(websites.websites || []).map((url, index) => ({
      name: "Website " + (index + 1),
      url,
    })),
  ].filter((row) => typeof row.url === "string" && row.url.trim());
}
export function jobsFormatFullName(name) {
  return name.firstName + " " + name.lastName;
}
export function jobsFormatStreetAddress(address) {
  return address.line2 ? address.line1 + ", " + address.line2 : address.line1;
}
