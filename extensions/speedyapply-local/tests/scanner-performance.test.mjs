import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readRuntime } from "./helpers/runtime-source.mjs";
const source = await readRuntime("src/custom/control-fields.js");
test("stable representative form reuses discovery and re-reads current values; mutations invalidate immediately", (t) => {
  const w = new JSDOM(
    "<form>" +
      Array.from(
        { length: 60 },
        (_, i) =>
          `<label>Question ${i}<input id="field-${i}" required></label>`,
      ).join("") +
      "</form>",
    { url: "https://fixture.test", runScripts: "outside-only" },
  ).window;
  t.after(() => w.close());
  w.eval(source);
  const api = w.JobsControlFields,
    root = w.document.querySelector("form");
  function sample(cache) {
    const before = api.structuralScans(),
      start = performance.now();
    for (let i = 0; i < 40; i++)
      api.create(w.document, () => root, { cache }).scan();
    return {
      structuralScans: api.structuralScans() - before,
      ms: performance.now() - start,
    };
  }
  const before = sample(false),
    after = sample(true);
  assert.equal(before.structuralScans, 40);
  assert(after.structuralScans <= 1);
  const input = root.querySelector("input");
  input.value = "Manual value without synthetic event";
  assert.equal(api.create(w.document, () => root).scan()[0].raw, input.value);
  root.insertAdjacentHTML(
    "beforeend",
    '<label>Conditional<select required><option value="">Select</option><option>Yes</option></select></label>',
  );
  assert.equal(api.create(w.document, () => root).scan().length, 61);
  t.diagnostic(
    JSON.stringify({
      sample: "60 required fields / 40 repeated readers",
      before,
      after,
      target: "at least 90% fewer structural scans on stable pages",
    }),
  );
});

test("single-field reads agree with full discovery after generated page edits", (t) => {
  // A date part may look like a text input while its wrapper owns the answer.
  const w = new JSDOM(
    '<form><label>Notes<textarea></textarea></label><div id="date"></div></form>',
    {
      url: "https://fixture.wd1.myworkdayjobs.com/apply",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  w.eval(source);
  const root = w.document.querySelector("form"),
    date = root.querySelector("#date");
  const reader = w.JobsControlFields.create(w.document, () => root);
  for (const part of ["Month", "Day", "Year"]) {
    const input = w.document.createElement("input");
    input.setAttribute("aria-label", part);
    input.setAttribute("data-automation-id", `dateSection${part}-input`);
    date.append(input);
  }
  for (const grouped of [false, true, false]) {
    date.setAttribute(
      "data-automation-id",
      grouped ? "dateInputWrapper" : "independent",
    );
    for (const required of [false, true])
      for (const edited of ["", "12"]) {
        for (const input of date.children) {
          input.value = edited;
          input.required = required;
        }
        const expected = reader.scan();
        for (const node of root.querySelectorAll("input,textarea")) {
          const row = expected.find(
            (item) => item.node === node || item.group.includes(node),
          );
          const result = reader.field(node);
          assert.equal(result?.node, row?.node);
          assert.deepEqual(result?.public, row?.public);
          assert.deepEqual(result?.raw, row?.raw);
        }
      }
  }
});
