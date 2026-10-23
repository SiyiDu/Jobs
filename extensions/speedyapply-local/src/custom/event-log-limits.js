import { evictDiagnosticEvent } from "./diagnostic-evidence.js";

// Capture and legacy migration share the wire budget. A previously valid
// snapshot can expand when each field becomes a separate event.
export function boundEventLog(data) {
  const bytes = () => new TextEncoder().encode(JSON.stringify(data)).byteLength;
  let changed = false;
  while (data.events.length > 1500 || bytes() > 150000) {
    if (!data.events.length)
      throw Error("Diagnostic metadata exceeds the storage budget");
    evictDiagnosticEvent(data.events);
    data.truncated = changed = true;
  }
  return changed;
}

// The service rejects a whole run for one over-long or empty text, and older
// records predate these bounds. Upload a copy within its per-field limits.
// Lengths count code points, as the service does.
const clip = (value, limit) =>
  [...String(value ?? "")].slice(0, limit).join("");
const filled = (value, limit) => {
  const text = clip(value, limit);
  return text.trim() ? text : "unknown";
};
// Long control IDs keep a hash suffix so distinct fields stay distinct and an
// event's fieldId still equals its field record's id.
function fieldId(value) {
  const text = String(value ?? "");
  if (!text.trim()) return "unknown";
  if ([...text].length <= 80) return text;
  let hash = 0x811c9dc5;
  for (const char of text)
    hash = Math.imul(
      hash ^ /** @type {number} */ (char.codePointAt(0)),
      16777619,
    );
  return clip(text, 71) + "~" + (hash >>> 0).toString(16).padStart(8, "0");
}
function trace(value) {
  const result = { ...value };
  for (const key of ["source", "topic", "result", "method", "reason"])
    if (key in result) {
      if (clip(result[key], 40).trim()) result[key] = clip(result[key], 40);
      else delete result[key];
    }
  for (const key of ["answer", "chosen", "alias", "readback"])
    if (key in result) result[key] = clip(result[key], 120);
  if (Array.isArray(result.options))
    result.options = result.options.slice(0, 12).map((o) => clip(o, 60));
  return result;
}
function decision(value) {
  return Object.fromEntries(
    Object.entries(value)
      .map(([k, v]) => [k, k === "at" ? v : clip(v, 80)])
      .filter(([k, v]) => k === "at" || String(v).trim()),
  );
}
function field(value) {
  const result = {
    ...value,
    id: fieldId(value.id),
    question: clip(value.question, 300),
    kind: filled(value.kind, 80),
    status: filled(value.status, 80),
  };
  if ("value" in result) result.value = clip(result.value, 120);
  if (result.decision) result.decision = decision(result.decision);
  if (result.trace) result.trace = trace(result.trace);
  return result;
}
export function serviceRecord(data) {
  const events = data.events.map((event) => {
    const result = { ...event, type: filled(event.type, 80) };
    if ("fieldId" in result) result.fieldId = fieldId(result.fieldId);
    if (result.field) result.field = field(result.field);
    if (result.trace) result.trace = trace(result.trace);
    if (result.decision) result.decision = decision(result.decision);
    return result;
  });
  const changed = JSON.stringify(events) !== JSON.stringify(data.events);
  return {
    ...data,
    events,
    truncated: data.truncated || changed,
  };
}
