import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const scanner = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
function fixture(t, html) {
  const w = new JSDOM(`<form>${html}</form>`, {
    url: "https://job-boards.greenhouse.io/example/jobs/123",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  w.eval(scanner);
  return { w, reader: w.JobsControlFields.create(w.document) };
}
const upload = (
  id,
  title,
  attrs = "",
) => `<div role="group" aria-labelledby="${id}-title" ${attrs}>
  <div id="${id}-title">${title}</div>
  <div><label for="${id}">Attach</label><input id="${id}" type="file"></div>
  <button type="button">Dropbox</button></div>`;

test("upload group titles retain requiredness and distinguish adjacent optional attachments", (t) => {
  const { w, reader } = fixture(
    t,
    upload("required", "Required supporting document<span>*</span>") +
      upload("optional", "Additional document (if applicable)"),
  );
  const rows = reader.scan();
  assert.deepEqual(
    Array.from(rows, (r) => [
      r.public.question,
      r.public.required,
      r.public.filled,
    ]),
    [
      ["Required supporting document*", true, false],
      ["Additional document (if applicable)", false, false],
    ],
  );
  assert.equal(reader.state().ready, false);
  assert.equal(reader.state().phase, "complete-required");
  assert.equal(rows[0].public.completion, "required-empty");
  assert.equal(
    rows[0].public.supported,
    false,
    "required uploads remain manual/adapter-owned",
  );
  Object.defineProperty(w.document.getElementById("required"), "files", {
    value: [new w.File(["fixture"], "document.pdf")],
  });
  assert.equal(
    reader.state().ready,
    true,
    "an attached required document and blank optional upload complete the page",
  );
});

test("an upload inherits explicit group requiredness and invalid state without a title asterisk", (t) => {
  const { w, reader } = fixture(
    t,
    upload(
      "doc",
      "Supporting document",
      'aria-required="true" aria-invalid="true"',
    ),
  );
  const field = reader.scan()[0].public;
  assert.equal(field.required, true);
  assert.equal(field.invalid, true);
  assert.equal(field.question, "Supporting document");
  const group = w.document.querySelector('[role="group"]');
  group.removeAttribute("aria-required");
  group.removeAttribute("aria-invalid");
  assert.equal(
    reader.scan()[0].public.required,
    false,
    "requiredness is re-read after a conditional change",
  );
  assert.equal(reader.state().ready, true);
});

test("native fieldset upload uses its legend while multi-control groups never lend unrelated required markers", (t) => {
  const { reader } = fixture(
    t,
    '<fieldset><legend>Portfolio *</legend><label>Attach<input type="file"></label></fieldset>' +
      '<fieldset><legend>Required section *</legend><label>Optional document<input type="file"></label><label>Name<input value="Example"></label></fieldset>',
  );
  const files = reader.scan().filter((r) => r.public.type === "file");
  assert.equal(files[0].public.question, "Portfolio *");
  assert.equal(files[0].public.required, true);
  assert.equal(files[1].public.question, "Optional document");
  assert.equal(files[1].public.required, false);
});
