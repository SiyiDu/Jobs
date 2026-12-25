import { writeText } from "./control-writes.js";

const singleNumber = /^-?\d+(?:\.\d{1,2})?$/;
const formats = new Map();

// Workable forwards the numeric renderer's localized texts prop to the
// native input. Its ordinary text control consumes that prop itself.
function isControl(node) {
  return (
    node.ownerDocument.location?.hostname === "apply.workable.com" &&
    node.matches(
      'form[data-ui="application-form"] [data-role="illustrated-input"] input[type="text"][data-ui^="CA_"][texts="[object Object]"]',
    )
  );
}

function numberFormat(node) {
  const language = node.ownerDocument.documentElement.lang || "en";
  if (!formats.has(language)) {
    const formatter = new Intl.NumberFormat(language, {
      maximumFractionDigits: 2,
    });
    const parts = formatter.formatToParts(12345.6);
    const group = parts.find((part) => part.type === "group")?.value;
    const decimal = parts.find((part) => part.type === "decimal")?.value || ".";
    const read = (shown) => {
      const ungrouped = group ? shown.split(group).join("") : shown;
      const value = ungrouped.replace(decimal, ".");
      return singleNumber.test(value) ? value : null;
    };
    formats.set(language, { formatter, read });
  }
  return formats.get(language);
}

function facts(node) {
  const shown = node.value.trim();
  const value = shown ? numberFormat(node).read(shown) : "";
  return {
    type: "number",
    value: value ?? shown,
    invalid: value === null,
    supported: true,
  };
}

async function chooseFrom(node, pick, options) {
  const answer = String(pick([]) ?? "").trim();
  const expected = Number(answer);
  if (
    !singleNumber.test(answer) ||
    !Number.isSafeInteger(Math.round(expected * 100))
  )
    throw Error(
      "This field accepts a single number with up to two decimal places",
    );
  const { formatter, read } = numberFormat(node);
  return writeText(node, formatter.format(expected), {
    ...options,
    matchesValue(actual) {
      const value = read(actual);
      return value !== null && Number(value) === expected;
    },
  });
}

export const JobsWorkableNumberControls = Object.freeze({
  isControl,
  facts,
  chooseFrom,
});
