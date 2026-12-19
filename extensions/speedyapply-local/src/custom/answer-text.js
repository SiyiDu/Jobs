export const normalizeAnswerText = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

export const literalSpec = (topic, value) =>
  typeof value === "string" && value.trim()
    ? { topic, tiers: [[value.trim()]], answer: value.trim() }
    : null;
