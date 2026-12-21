import { text, normalizedText } from "./field-context.js";

// Field answers accept up to 5,000 options. Expose a complete catalog or none.
export const MAX_FIELD_OPTIONS = 5000;

/** @param {string[]} labels @param {(label: string) => string} [normalize] */
export function catalogOptions(labels, normalize) {
  if (labels.length > MAX_FIELD_OPTIONS) return [];
  const keys = normalize ? labels.map(normalize) : labels;
  if (new Set(keys).size !== labels.length) return [];
  return labels.map((label) => ({ value: label, label }));
}

export const optionLabels = (nodes) =>
  (nodes ?? []).map((option) => text(option.textContent));

// Each control owns its cache. A reused trigger can move to another field
// without changing its URL, or (for menus) into a new host with the same label.
export function createOptionCache(question, host = undefined) {
  const cache = new WeakMap();
  function cachedOptions(node) {
    const entry = cache.get(node);
    return entry &&
      entry.url === node.ownerDocument.location.href &&
      entry.question === question(node) &&
      entry.host === host?.(node)
      ? entry.options
      : undefined;
  }
  function rememberOptions(node, labels) {
    const options = catalogOptions(labels, normalizedText);
    if (options.length)
      cache.set(node, {
        url: node.ownerDocument.location.href,
        question: question(node),
        host: host?.(node),
        options,
      });
    return options;
  }
  return { cachedOptions, rememberOptions };
}

// option.disabled is false inside a disabled optgroup. Both the visible
// catalog and the native setter must agree about which entry is selectable.
export function selectableOption(option) {
  return (
    !option.disabled &&
    !option.parentElement?.disabled &&
    option.getAttribute("aria-disabled") !== "true" &&
    option.parentElement?.getAttribute("aria-disabled") !== "true"
  );
}

// Normalize exposed choices once, retaining ambiguity as unsupported.
export function normalizeOptions(options) {
  if (!options) return { options, supported: true };
  let supported = true;

  // Some real native lists repeat exactly the same value and label.
  // Those are one answer; conflicting labels for one value are ambiguous.
  const unique = new Map();
  for (const option of options) {
    if (
      unique.has(option.value) &&
      unique.get(option.value).label !== option.label
    )
      supported = false;
    else unique.set(option.value, option);
  }
  options = [...unique.values()];
  if (
    options.length > MAX_FIELD_OPTIONS ||
    options.some((option) => option.value.length > 2000)
  )
    supported = false;
  options = options
    .filter((option) => option.value.length <= 2000)
    .slice(0, MAX_FIELD_OPTIONS)
    .map((option) => ({
      ...option,
      label: option.label.slice(0, 500),
    }));

  return { options, supported };
}

// Older ATS field names and wrappers are only hints. A linked editable
// autocomplete declares how to search and which popup belongs to it.
export const linkedAutocomplete =
  'input[role="combobox"]:not([readonly]):is([aria-autocomplete="list"],[aria-autocomplete="both"]):is([aria-controls],[aria-owns])';
