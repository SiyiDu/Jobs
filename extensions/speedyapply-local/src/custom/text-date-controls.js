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
    return calendarDate(node.value)?.iso || node.value;
  }
  function facts(node) {
    if (!config(node)) return null;
    return {
      type: "date",
      value: value(node),
      supported: true,
      invalid: !!node.value.trim() && !calendarDate(value(node)),
    };
  }
  async function chooseFrom(node, pick, options = {}) {
    const declared = config(node),
      date = calendarDate(pick([]));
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
