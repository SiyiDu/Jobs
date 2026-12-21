import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

function fixture(
  t,
  html,
  url = "https://job-boards.greenhouse.io/example/jobs/123",
) {
  const w = new JSDOM(`<form>${html}</form>`, {
    url,
  }).window;
  t.after(() => w.close());

  return { w, reader: JobsControlFields.create(w.document) };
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

test("Workday next waits for the required hidden upload to be acknowledged", (t) => {
  const { w, reader } = fixture(
    t,
    `<label>Job Title<input required value="Example"></label>
    <div data-automation-id="formField-" data-fkit-id="resumeAttachments--attachments">
      <label id="upload-label"><span>Upload a file (5MB max)<abbr aria-hidden="true">*</abbr></span></label>
      <div data-automation-id="attachments-FileUpload" aria-labelledby="upload-label">
        <div><input type="file" data-automation-id="file-upload-input-ref" style="display: none"></div>
        <button type="button" data-automation-id="select-files">Select files</button>
      </div>
      <span data-automation-id="inputAlert"></span>
    </div>`,
    "https://fixture.myworkdayjobs.com/en-US/careers/job/Role_R1/apply/applyManually",
  );
  const widget = w.document.querySelector(
    '[data-automation-id="attachments-FileUpload"]',
  );
  const state = () => reader.state({ next: true });
  const files = () => state().rows.filter((row) => row.public.type === "file");
  assert.equal(state().ready, false);
  assert.equal(files().length, 1);
  assert.equal(files()[0].public.question, "Upload a file (5MB max)*");
  assert.equal(files()[0].public.supported, false);
  assert.equal(files()[0].public.completion, "required-empty");

  const input = widget.querySelector("input");
  Object.defineProperty(input, "files", {
    value: [new w.File(["fixture"], "fixture.pdf")],
    configurable: true,
  });
  widget.insertAdjacentHTML(
    "beforeend",
    '<div data-automation-id="file-upload-item"><span data-automation-id="file-upload-item-name">fixture.pdf</span></div>',
  );
  assert.equal(
    state().ready,
    false,
    "the file selection and name precede upload acceptance",
  );

  widget
    .querySelector('[data-automation-id="file-upload-item"]')
    .insertAdjacentHTML(
      "beforeend",
      '<button type="button" data-automation-id="delete-file">Delete</button>',
    );
  delete input.files;
  assert.equal(state().ready, true);
  assert.equal(files()[0].raw, "[attached]");

  w.document.querySelector('[data-automation-id="inputAlert"]').textContent =
    "Upload failed";
  assert.equal(state().ready, false);
  assert.equal(files()[0].public.completion, "invalid");
});
