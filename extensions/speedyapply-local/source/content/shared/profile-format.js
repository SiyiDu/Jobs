import { format, parse } from "../../../src/date-fns.js";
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
export function jobsProfileWebsiteEntries(websites = {}) {
  const entries = [
    { name: "LinkedIn", url: websites.linkedin },
    { name: "GitHub", url: websites.github },
    { name: "X aka Twitter", url: websites.twitter },
    { name: "Personal", url: websites.personal },
    ...(websites.websites || []).map((url, index) => ({
      name: "Website " + (index + 1),
      url,
    })),
  ];
  const links = new Map();
  for (const { name, url } of entries) {
    const link = typeof url === "string" && url.trim();
    if (link && !links.has(link)) links.set(link, { name, url: link });
  }
  return [...links.values()];
}
export function jobsFormatFullName(name) {
  return name.firstName + " " + name.lastName;
}
export function jobsFormatStreetAddress(address) {
  return address.line2 ? address.line1 + ", " + address.line2 : address.line1;
}
