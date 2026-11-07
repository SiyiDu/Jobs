import { JSDOM } from "jsdom";
import { readerModules, readerSource } from "./reader-source.mjs";
// Offline replays and the corpus runner share one reader bundle.
export { readerModules, readerSource };
const source = readerSource;
export function replayCase(value) {
  value = JSON.parse(JSON.stringify(value));
  const checked = new JSDOM("", {
    url: "https://fixture.invalid",
    runScripts: "outside-only",
  });
  try {
    checked.window.TextEncoder = TextEncoder;
    checked.window.eval(source);
    checked.window.JobsReproCase.validate(value);
  } finally {
    checked.window.close();
  }
  const results = [];
  for (const field of value.fields) {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: value.origin,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    });
    try {
      const w = dom.window;
      w.TextEncoder = TextEncoder;
      w.CSS = {
        escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c),
      };
      w.HTMLElement.prototype.scrollIntoView = () => {};
      w.eval(source);
      w.JobsReproCase.mount(w.document, field);
      const targets = [];
      const visit = (root) => {
        targets.push(...root.querySelectorAll("[data-jobs-repro-target]"));
        for (const n of root.querySelectorAll("*"))
          if (n.shadowRoot) visit(n.shadowRoot);
      };
      visit(w.document);
      if (targets.length !== 1)
        throw Error(
          `${field.id}: target omitted or duplicated; snapshot is incomplete`,
        );
      const rows = w.JobsControlFields.create(w.document).scan();
      const matches = rows.filter(
        (r) =>
          r.node === targets[0] ||
          r.group?.includes(targets[0]) ||
          r.node.contains(targets[0]),
      );
      if (matches.length !== 1) {
        results.push({
          id: field.id,
          expected: field.observed,
          actual: null,
          matches: matches.length,
        });
        continue;
      }
      const row = matches[0].public;
      results.push({
        id: field.id,
        expected: field.observed,
        actual: {
          kind: row.type,
          component: row.component || "unknown",
          required: !!row.required,
          hasValue: !!row.filled,
          invalid: !!row.invalid,
          completion: w.JobsControlFields.completion(row),
        },
      });
    } finally {
      dom.window.close();
    }
  }
  return results;
}
