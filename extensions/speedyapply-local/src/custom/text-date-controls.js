import { calendarDate } from "./calendar-date.js";
import { writeText } from "./control-writes.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait, waitWhileCurrent } from "./dom-wait.js";
import { JobsPlatformConfig } from "./platform-config.js";
// Some calendars keep type=text. The platform declares the widget and its
// numeric display format; question wording never changes an input's type.
function config(node) {
  if (node.type !== "text") return null;
  const declared = JobsPlatformConfig.detect(node.ownerDocument).textDate;
  const formats = Array.isArray(declared) ? declared : [declared];
  return (
    formats.find((format) => format && node.matches(format.selector)) ?? null
  );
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
// Workable's masked input can discard a text assignment on blur. Select
// through the calendar owned by this input, never another open editor.
async function selectMonth(node, selected, { canProceed = () => true }) {
  const editor = node.closest('[data-ui="editor"]');
  const live = () =>
    JobsPageActions.live(canProceed) &&
    node.isConnected &&
    editor.contains(node);
  const calendar = () => {
    for (let part = node.parentElement; part; part = part.parentElement) {
      if (part.querySelectorAll("input").length !== 1) break;
      const picker = part.querySelector(".react-datepicker");
      if (picker) return picker;
      if (part === editor) break;
    }
    return null;
  };
  const year = () =>
    Number(
      calendar()?.querySelector(".react-datepicker-year-header")?.textContent,
    );
  if (
    node.readOnly ||
    node.disabled ||
    !live() ||
    (!calendar() && !JobsPageActions.click(node))
  )
    return null;
  const [target, number] = selected.split("-").map(Number);
  let shown = await waitWhileCurrent(editor, year, live, 1200);
  while (shown && shown !== target) {
    const step = target < shown ? -1 : 1;
    const direction = step < 0 ? "previous" : "next";
    const button = calendar()?.querySelector(
      `button.react-datepicker__navigation--${direction}`,
    );
    if (!live() || !JobsPageActions.click(button)) return null;
    const expected = shown + step;
    shown = await waitWhileCurrent(
      editor,
      () => year() === expected && expected,
      live,
      1200,
    );
  }
  if (!live() || shown !== target) return null;
  const option = calendar()?.querySelector(
    `.react-datepicker__month-text.react-datepicker__month-${number - 1}[role=option]:not(.react-datepicker__month-text--disabled)`,
  );
  if (!JobsPageActions.click(option)) return null;
  const accepted = () => !calendar() && month(node.value, node) === selected;
  if (!(await waitWhileCurrent(editor, accepted, live, 1200))) return null;
  node.blur();
  await JobsDOMWait.task(node.ownerDocument.defaultView);
  return live() && accepted() ? node : null;
}
async function chooseFrom(node, pick, options = {}) {
  const declared = config(node),
    answer = pick([]);
  if (declared?.type === "month") {
    const selected = month(answer, node);
    if (!selected) throw Error("A complete calendar month is required");
    if (node.matches('[data-ui="editor"] input[inputmode="tel"]'))
      return selectMonth(node, selected, options);
    const [year, number] = selected.split("-");
    const format = (
      node.getAttribute("placeholder") || declared.format
    ).toUpperCase();
    const shown = format.startsWith("Y")
      ? `${year}/${number}`
      : `${number}/${year}`;
    return writeText(node, shown, {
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
  if (!declared.confirmOnEnter) return writeText(node, shown, options);
  return writeText(node, shown, {
    ...options,
    click: true,
    beforeBlur() {
      if (calendarDate(node.value)?.iso !== date.iso) return false;
      if (
        node.ownerDocument.activeElement === node &&
        node.getAttribute("aria-expanded") === "true"
      ) {
        const view = node.ownerDocument.defaultView;
        JobsPageActions.dispatch(
          node,
          new view.KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      return true;
    },
    matchesValue: (actual) => calendarDate(actual)?.iso === date.iso,
  });
}
export const JobsTextDateControls = Object.freeze({
  isControl: (node) => !!config(node),
  facts,
  chooseFrom,
});
