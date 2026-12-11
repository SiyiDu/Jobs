import { calendarDate } from "./calendar-date.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";
export var JobsTextDateControls;
let initialized = false;
export function initializeTextDateControls() {
  if (initialized) return;
  initialized = true;
  // Some calendars keep type=text. The platform declares the widget and its
  // numeric display format; question wording never changes an input's type.
  function config(node) {
    const declared = JobsPlatformConfig.detect(node.ownerDocument).textDate;
    return declared && node.type === "text" && node.matches(declared.selector)
      ? declared
      : null;
  }
  function value(node) {
    if (config(node)?.type === "month")
      return month(node.value, node) || node.value;
    // A mask can keep its unfilled segments in the input's actual value.
    if (
      node.placeholder?.toLowerCase() === "mm/dd/yyyy" &&
      /\b(?:mm|dd|yyyy)\b/i.test(node.value)
    )
      return "";
    return calendarDate(node.value)?.iso || node.value;
  }
  function month(raw, node) {
    const text = String(raw || "").trim();
    const parts = /^(\d{4})[-/](\d{1,2})$/.exec(text);
    const reversed = /^(\d{1,2})\/(\d{4})$/.exec(text);
    let year = parts?.[1] || reversed?.[2],
      number = Number(parts?.[2] || reversed?.[1]);
    if (!year) {
      year = text.match(/\b\d{4}\b/)?.[0];
      const label = text
        .replace(/\b\d{4}\b/, "")
        .replace(/[.,]/g, "")
        .trim()
        .toLocaleLowerCase();
      for (const width of /** @type {const} */ (["long", "short"])) {
        let formatter;
        try {
          formatter = new Intl.DateTimeFormat(
            node.ownerDocument.documentElement.lang || "en",
            { month: width, timeZone: "UTC" },
          );
        } catch {
          return null;
        }
        for (let i = 0; i < 12; i++)
          if (
            formatter
              .format(new Date(Date.UTC(2000, i, 1)))
              .replace(/[.,]/g, "")
              .toLocaleLowerCase() === label
          )
            number = i + 1;
      }
    }
    return year && number >= 1 && number <= 12
      ? `${year}-${String(number).padStart(2, "0")}`
      : null;
  }
  function facts(node) {
    const declared = config(node);
    if (!declared) return null;
    return {
      type: declared.type || "date",
      value: value(node),
      supported: true,
      invalid:
        !!node.value.trim() &&
        !(declared.type === "month"
          ? month(node.value, node)
          : calendarDate(node.value)),
    };
  }
  async function chooseFrom(node, pick, options = {}) {
    const declared = config(node),
      answer = pick([]);
    if (declared?.type === "month") {
      const selected = month(answer, node);
      if (!selected) throw Error("A complete calendar month is required");
      const [year, number] = selected.split("-");
      const format = (
        node.getAttribute("placeholder") || declared.format
      ).toUpperCase();
      const shown = format.startsWith("Y")
        ? `${year}/${number}`
        : `${number}/${year}`;
      return JobsControlFields.writeText(node, shown, {
        ...options,
        matchesValue: (actual) => month(actual, node) === selected,
      });
    }
    const date = calendarDate(answer);
    if (!declared || !date) throw Error("A complete calendar date is required");
    const shown =
      declared.format === "MM/DD/YYYY"
        ? `${String(date.month).padStart(2, "0")}/${String(date.day).padStart(2, "0")}/${String(date.year).padStart(4, "0")}`
        : date.iso;
    return JobsControlFields.writeText(node, shown, options);
  }
  JobsTextDateControls = Object.freeze({
    isControl: (node) => !!config(node),
    facts,
    chooseFrom,
  });
}
