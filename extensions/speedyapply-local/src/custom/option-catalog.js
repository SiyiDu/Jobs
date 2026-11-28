// Field answers accept up to 5,000 options. Expose a complete catalog or none.
export const MAX_FIELD_OPTIONS = 5000;

/** @param {string[]} labels @param {(label: string) => string} [normalize] */
export function catalogOptions(labels, normalize) {
  if (labels.length > MAX_FIELD_OPTIONS) return [];
  const keys = normalize ? labels.map(normalize) : labels;
  if (new Set(keys).size !== labels.length) return [];
  return labels.map((label) => ({ value: label, label }));
}
