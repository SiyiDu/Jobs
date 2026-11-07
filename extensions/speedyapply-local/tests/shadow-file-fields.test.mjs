import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

function upload(doc, container, question = "", required = false) {
  const section = doc.createElement("section");
  section.className = "form-section";
  section.innerHTML = `${question ? `<spl-typography-title data-test="section-title">${question}${required ? '<span data-test="section-required-mark">*</span>' : ""}</spl-typography-title>` : ""}<spl-form-field><spl-dropzone></spl-dropzone></spl-form-field>`;
  container.append(section);
  const field = section.querySelector("spl-form-field");
  const host = field.firstElementChild;
  host.attachShadow({ mode: "open" }).innerHTML =
    '<label for="file">Choose a file or drop it here</label><input id="file" type="file">';
  const input = host.shadowRoot.querySelector("input");
  return { section, field, host, input };
}

async function fixture(t) {
  const h = await adapterPage(t, {
    html: '<form><label>Name<input required value="Example"></label><button id="next" type="button">Next</button></form>',
    url: "https://jobs.smartrecruiters.com/fixture",
  });
  const root = h.doc.querySelector("form");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  return { ...h, root, reader };
}

test("SPL uploads read their own section title and required marker, including before Next", async (t) => {
  const h = await fixture(t);
  const optional = upload(h.doc, h.root);
  const required = upload(h.doc, h.root, "Supporting document", true);
  const files = () =>
    h.reader.scan().filter((row) => row.public.type === "file");
  assert.equal(files().length, 2);
  assert.equal(files()[0].public.required, false);
  assert.equal(files()[1].public.question, "Supporting document*");
  assert.equal(files()[1].public.required, true);
  assert.equal(
    files()[1].public.supported,
    false,
    "uploads remain adapter/person owned",
  );
  assert.equal(h.reader.state({ next: true }).ready, false);
  assert.equal(h.reader.state().phase, "complete-required");
  Object.defineProperty(required.input, "files", {
    value: [new h.w.File(["fixture"], "Example.pdf")],
  });
  assert.equal(h.reader.state({ next: true }).ready, true);
  assert.equal(files()[0].public.filled, false);
  assert.equal(optional.input.files.length, 0);
});

test("SPL outer validation belongs to one control and is read again after correction", async (t) => {
  const h = await fixture(t);
  const a = upload(h.doc, h.root, "Document");
  const b = upload(h.doc, h.root, "Other document");
  a.field.setAttribute("errorstate", "");
  assert.equal(
    h.reader.scan().find((row) => row.node === a.host).public.invalid,
    true,
  );
  assert.equal(
    h.reader.scan().find((row) => row.node === b.host).public.invalid,
    false,
  );
  assert.equal(h.reader.state({ next: true }).ready, false);
  a.field.removeAttribute("errorstate");
  assert.equal(h.reader.state().ready, true);
  a.section.append(b.field);
  assert.equal(
    h.reader.scan().find((row) => row.node === a.host).public.question,
    "Choose a file or drop it here",
    "a multi-control section cannot lend its heading to one upload",
  );
});

test("a recovered step with a missing required upload keeps existing content and does not click Next", async (t) => {
  const h = await fixture(t);
  upload(h.doc, h.root, "Required document", true);
  const phases = [];
  let clicks = 0;
  h.doc.querySelector("#next").onclick = () => clicks++;
  const resumed = h.w.JobsAutomatic.observe({
    jobsRecovery: true,
    setMessage: (phase) => phases.push(phase),
  });
  await h.w.JobsAutomatic.advance({
    root: h.root,
    profile,
    action: "next",
    selector: "#next",
    setMessage: resumed.setMessage,
    fill: () => assert.fail("recovery must preserve uploads and history"),
  });
  assert.equal(clicks, 0);
  assert.equal(h.doc.querySelector("input").value, "Example");
  assert.equal(phases.at(-1), "complete-required");
  assert.equal(h.requests.length, 0);
});

test("a website upload error after Next ends the transition status without another click", async (t) => {
  const h = await fixture(t);
  const a = upload(h.doc, h.root);
  const phases = [];
  let clicks = 0;
  h.doc.querySelector("#next").onclick = () => {
    clicks++;
    a.field.setAttribute("errorstate", "");
  };
  const observed = h.w.JobsAutomatic.observe({
    setMessage: (phase) => phases.push(phase),
  });
  await h.w.JobsAutomatic.advance({
    root: h.root,
    profile,
    action: "next",
    selector: "#next",
    setMessage: observed.setMessage,
  });
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.equal(clicks, 1);
  assert.equal(phases.at(-1), "complete-required");
  assert.equal(h.reader.state().ready, false);
});
