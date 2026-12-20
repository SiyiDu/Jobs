import { JobsTabProfiles } from "./tab-profiles.js";
export var JobsResponseScope;
let initialized = false;
export function initializeResponseScope() {
  if (initialized) return;
  initialized = true;
  const key = (id) => {
    if (!/^[a-f0-9-]{36}$/i.test(id || ""))
      throw Error("Select this page's Profile before using saved answers");
    return "jobsResponses:" + id;
  };
  async function scopeFor(sender = {}) {
    if (!Number.isInteger(sender.tab?.id))
      throw Error("Application tab required");
    const selected = await JobsTabProfiles.ensure(sender);
    if (!selected?.id)
      throw Error("Select this page's Profile before using saved answers");
    return selected.id;
  }
  const storageKey = async (scope) => key(await scope);
  const read = async (storageKey) =>
    (await chrome.storage.session.get(storageKey))[storageKey] ?? [];
  JobsResponseScope = {
    key,
    scopeFor,
    // Exact personal answers need the server's existing scope and freshness
    // checks. Defer those fields without sending response data to the page.
    async deferRecordedChoices(sender, fields, types) {
      const marked = fields.filter((f) => {
        const row = types?.[f.fieldId];
        return (
          row?.factChoice ||
          row?.type === "application_terms" ||
          row?.parameters?.arrangement
        );
      });
      if (!marked.length) return;
      const normalize = (text) =>
        String(text || "")
          .normalize("NFKC")
          .trim()
          .toLowerCase()
          .replace(/\s+/gu, " ");
      const rows = await read(key(await scopeFor(sender)));
      if (!Array.isArray(rows)) throw Error("Invalid saved responses");
      const saved = new Set(
        rows
          .filter((r) => r?.origin === "person")
          .map((r) => normalize(r.question)),
      );
      for (const f of marked) {
        if (!saved.has(normalize(f.question))) continue;
        const row = types[f.fieldId];
        if (row.factChoice) delete row.factChoice;
        else row.parameters = null;
      }
    },
    storageKey,
    read,
  };
}
