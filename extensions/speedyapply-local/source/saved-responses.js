import { JobsResponseScope } from "../src/custom/response-scope.js";
import { JobsResponseContract } from "../src/custom/response-contract.js";
import { JobsDocumentStore } from "../src/custom/document-store.js";
import { JobsJobMatch } from "../src/custom/job-match.js";
import { readOperator } from "../src/custom/operator-background.js";
// How the person gave the answer, shown on the website's 答过的题. Without
// one the answer was given on the page itself.
const VIA = new Set(["generated", "review"]);
const normalize = (value) =>
  String(value).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
export async function saveResponses(entries, sender) {
  if (!Array.isArray(entries) || entries.length > 150)
    throw Error("Invalid answers");
  if (!sender?.tab?.id || sender.id !== chrome.runtime.id)
    throw Error("Application tab required");
  const operator = await readOperator(sender.tab.id);
  const accepted = entries.filter(
    (entry) =>
      entry?.origin === "person" &&
      operator.mode === "person" &&
      entry.operatorEpoch === operator.epoch,
  );
  const key = await JobsResponseScope.storageKey(
    JobsResponseScope.scopeFor(sender),
  );
  let saved = 0;
  await JobsDocumentStore.commit(async (current) => {
    const currentOperator = await readOperator(sender.tab.id);
    if (
      currentOperator.mode !== "person" ||
      currentOperator.epoch !== operator.epoch
    )
      return {};
    const original = current[key] ?? [],
      rows = JobsResponseContract.readList(original).data;
    for (const entry of accepted) {
      const { question, response, jobKey, options } = entry;
      if (
        typeof question !== "string" ||
        typeof response !== "string" ||
        !question.trim() ||
        !response.trim() ||
        question.length > 4000 ||
        response.length > 4000
      )
        continue;
      const normalized = normalize(question);
      // A choice answer keeps the option labels it was confirmed against:
      // direct reuse requires the same list. Oversized lists are not stored.
      const labels =
        Array.isArray(options) &&
        options.length <= 300 &&
        options.every(
          (label) => typeof label === "string" && label.length <= 500,
        )
          ? options
          : undefined;
      const context =
        typeof jobKey === "string" && jobKey.length <= 3000 ? jobKey : "";
      const companyKey = context ? JobsJobMatch.companyFromKey(context) : null;
      const same = (row) =>
        row.origin === "person" &&
        typeof row.question === "string" &&
        normalize(row.question) === normalized &&
        ["description", "section"].every(
          (key) => normalize(row[key] || "") === normalize(entry[key] || ""),
        ) &&
        (!row.context?.country ||
          !entry.context?.country ||
          row.context.country === entry.context.country);
      // A record without a scope is a job answer.
      const atScope = {
        global: (row) => row.scope === "global",
        company: (row) =>
          row.scope === "company" &&
          !!companyKey &&
          JobsJobMatch.companyFromKey(row.jobKey) === companyKey,
        job: (row) =>
          (row.scope ?? "job") === "job" &&
          !!context &&
          (row.jobKey || "") === context,
      };
      const find = (scope) =>
        rows.findLast((row) => same(row) && atScope[scope](row));
      // Global only when the person chose it; otherwise this company when the
      // job has a company identity, else this job. A different answer at a
      // company that has a global answer becomes that company's exception;
      // the same answer renews the global one.
      const target =
        entry.scope === "global" ? "global" : companyKey ? "company" : "job";
      let old = find(target);
      const global = target !== "global" && !old ? find("global") : null;
      if (
        global?.response === response &&
        JSON.stringify(global.options) === JSON.stringify(labels)
      )
        old = global;
      const scope = old ? old.scope || "job" : target;
      // The service prefers the most specific record. This answer replaces
      // the more specific records that would otherwise win at this job.
      const shadowing = (
        scope === "global"
          ? ["job", "company"]
          : scope === "company"
            ? ["job"]
            : []
      )
        .map(find)
        .filter((row) => row && row !== old);
      const metadata = (previous, scope) => ({
        origin: "person",
        ruleVersion: 3,
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.section ? { section: entry.section } : {}),
        scope,
        ...(VIA.has(entry.via) ? { via: entry.via } : {}),
        // A company answer confirmed on another of its jobs moves with its
        // context; the service rejects a record whose two job keys disagree.
        ...(context ? { jobKey: context } : {}),
        context: {
          jobKey: context,
          companyKey: companyKey || "",
          // Renewing a global answer never narrows it to this page's country.
          country:
            scope === "global" && previous
              ? previous.context?.country || ""
              : entry.context?.country || previous?.context?.country || "",
          capturedAt:
            entry.context?.capturedAt ||
            previous?.context?.capturedAt ||
            new Date().toISOString(),
        },
      });
      for (const row of old ? [old, ...shadowing] : shadowing) {
        const update = metadata(row, row.scope || "job");
        if (
          row.response !== response ||
          JSON.stringify(row.context) !== JSON.stringify(update.context) ||
          JSON.stringify(row.options) !== JSON.stringify(labels) ||
          row.via !== update.via
        ) {
          row.response = response;
          delete row.via;
          Object.assign(row, update);
          if (labels) row.options = labels;
          else delete row.options;
          // The matcher prefers the last exact answer. Preserve historical rows
          // but keep this newly confirmed answer ahead of older copies.
          if (companyKey || row.scope === "global") {
            rows.splice(rows.indexOf(row), 1);
            rows.push(row);
          }
          saved++;
        }
      }
      if (!old) {
        const baseKey =
          "question:" +
          normalized +
          (context ? "|job:" + context : "") +
          "|person";
        let recordKey = baseKey;
        for (
          let suffix = 1;
          rows.some((row) => row.key === recordKey);
          suffix++
        )
          recordKey = baseKey + ":" + suffix;
        rows.push({
          ...metadata(null, target),
          question,
          response,
          ...(labels ? { options: labels } : {}),
          key: recordKey,
          fromAutofill: true,
        });
        saved++;
      }
    }
    return saved
      ? { [key]: JobsResponseContract.preserveRejected(original, rows) }
      : {};
  });
  return { ok: true, saved };
}
// A saved answer confirmed before the Profile's answer content changed comes
// back preselected. The person's confirmation of it, unchanged, renews only
// its capture time; the record keeps its scope and job context.
export async function reconfirmResponses(entries, sender) {
  if (!Array.isArray(entries) || entries.length > 150)
    throw Error("Invalid answers");
  if (!sender?.tab?.id || sender.id !== chrome.runtime.id)
    throw Error("Application tab required");
  const operator = await readOperator(sender.tab.id);
  const accepted = entries.filter(
    (entry) =>
      operator.mode === "person" &&
      entry?.operatorEpoch === operator.epoch &&
      typeof entry.savedKey === "string" &&
      entry.savedKey.length <= 5000 &&
      typeof entry.response === "string",
  );
  const key = await JobsResponseScope.storageKey(
    JobsResponseScope.scopeFor(sender),
  );
  let renewed = 0;
  await JobsDocumentStore.commit(async (current) => {
    const currentOperator = await readOperator(sender.tab.id);
    if (
      currentOperator.mode !== "person" ||
      currentOperator.epoch !== operator.epoch
    )
      return {};
    const original = current[key] ?? [],
      rows = JobsResponseContract.readList(original).data;
    for (const entry of accepted) {
      const matches = rows.filter((row) => row.key === entry.savedKey);
      const row = matches.length === 1 ? matches[0] : null;
      if (row?.origin !== "person" || typeof row.response !== "string")
        continue;
      // The page shows the saved answer: its label, its option value, or a
      // checkbox state.
      const saved = normalize(row.response);
      const unchanged =
        normalize(entry.response) === saved ||
        (typeof entry.value === "string" && normalize(entry.value) === saved) ||
        (typeof entry.value === "boolean" &&
          ["true", "yes", "false", "no"].includes(saved) &&
          ["true", "yes"].includes(saved) === entry.value);
      if (!unchanged) continue;
      row.context = {
        ...(row.context || {}),
        capturedAt: new Date().toISOString(),
      };
      renewed++;
    }
    return renewed
      ? { [key]: JobsResponseContract.preserveRejected(original, rows) }
      : {};
  });
  return { ok: true, renewed };
}
