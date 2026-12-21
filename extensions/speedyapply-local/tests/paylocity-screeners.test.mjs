import assert from "node:assert/strict";
import test from "node:test";
import { adapterPage } from "./helpers/adapter-run.mjs";

function choices(name, prompt, type, labels, required = true) {
  const options = labels
    .map(
      (label, i) =>
        `<div class="drag-edit-radios"><input type="${type}" name="${name}" id="${name}_${i}"><label for="${name}_${i}">${label}</label></div>`,
    )
    .join("");
  return `<div class="editable-screener"><div class="form-group multi-question">
    <p><span class="type-semibold">${prompt}</span>${required ? " (required)" : ""}</p>${options}</div></div>`;
}

test("Paylocity screeners keep one question per group, including repeated titles and form errors", async (t) => {
  const h = await adapterPage(t, {
    site: "paylocity",
    url: "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/123",
    html: `<form id="pcty-wr-apply-screeners">
      ${choices("r1", "Choose a track", "radio", ["First", "Second"])}
      ${choices("r2", "Choose a track", "radio", ["First", "Second"], false)}
      ${choices("c1", "Select tools", "checkbox", ["Tool A", "Tool B", "Tool C"])}
      <div class="editable-screener"><div class="form-group text-question form-error">
        <p><label>Describe a project (optional link)</label> (required)</p><textarea></textarea>
        <label class="type-footnote">Question Required</label></div></div></form>`,
  });
  const reader = h.w.JobsControlFields.create(
    h.doc,
    () => h.doc.querySelector("form"),
    { write: true },
  );
  const rows = reader.scan();
  assert.deepEqual(
    Array.from(rows, (r) => [
      r.public.question,
      r.public.type,
      r.public.required,
      r.public.completion,
    ]),
    [
      ["Choose a track", "radio", true, "required-empty"],
      ["Choose a track", "radio", false, "optional-empty"],
      ["Select tools", "select-multiple", true, "required-empty"],
      ["Describe a project (optional link)", "textarea", true, "invalid"],
    ],
  );
  assert.notEqual(rows[0].public.id, rows[1].public.id);
  assert.deepEqual(
    Array.from(rows[2].public.options, (o) => o.label),
    ["Tool A", "Tool B", "Tool C"],
  );
  h.doc.querySelector("textarea").addEventListener(
    "input",
    (e) => {
      e.target.closest(".form-group").classList.remove("form-error");
      e.target.nextElementSibling.remove();
    },
    { once: true },
  );
  await reader.apply(rows[0], rows[0].public.options[1].value);
  await reader.apply(rows[2], [
    rows[2].public.options[0].value,
    rows[2].public.options[2].value,
  ]);
  await reader.apply(rows[3], "A fixture project");
  assert.deepEqual(
    Array.from(h.doc.querySelectorAll("input:checked"), (n) => n.id),
    ["r1_1", "c1_0", "c1_2"],
  );
  assert.deepEqual(
    Array.from(reader.scan(), (r) => r.public.completion),
    ["filled", "optional-empty", "filled", "filled"],
  );
});
