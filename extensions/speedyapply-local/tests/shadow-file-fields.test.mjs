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

async function fixture(t, site = undefined) {
  const h = await adapterPage(t, {
    site,
    html: '<form><label>Name<input required value="Example"></label><button id="next" type="button">Next</button></form>',
    url: "https://jobs.smartrecruiters.com/fixture",
  });
  const root = h.doc.querySelector("form");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  return { ...h, root, reader };
}

function showAttachment(section) {
  const list = section.ownerDocument.createElement("ul");
  list.innerHTML =
    "<li><span>Example.pdf</span><spl-icon-button></spl-icon-button></li>";
  const action = list
    .querySelector("spl-icon-button")
    .attachShadow({ mode: "open" });
  action.innerHTML =
    '<button type="button" aria-label="Delete file Example.pdf"></button>';
  section.append(list);
  return list;
}

test("SmartRecruiters reads the saved resume after the picker clears and rechecks deletion and errors", async (t) => {
  const h = await fixture(t);
  const resume = upload(h.doc, h.root, "Resume", true);
  resume.host.dataset.test = "resume-upload";
  const other = upload(h.doc, h.root, "Other document");
  showAttachment(other.section);
  const state = () => h.reader.state({ next: true }).ready;
  assert.equal(state(), false, "a different attachment cannot satisfy Resume");
  const files = [new h.w.File(["fixture"], "Example.pdf")];
  Object.defineProperty(resume.input, "files", { value: files });
  assert.equal(state(), false, "selecting a file is not upload confirmation");
  files.length = 0;
  const list = showAttachment(resume.section);
  assert.equal(resume.input.files.length, 0);
  assert.equal(state(), true);
  assert.equal(
    h.w.JobsShadowControls.resumeState(resume.host, "Example.pdf"),
    "saved",
  );
  assert.equal(
    h.w.JobsShadowControls.resumeState(resume.host, "Different.pdf"),
    "mismatch",
  );
  const filename = list.querySelector("span");
  filename.hidden = true;
  assert.equal(state(), false);
  filename.hidden = false;
  list.hidden = true;
  assert.equal(state(), false);
  list.hidden = false;
  list.setAttribute("aria-busy", "true");
  assert.equal(state(), false);
  list.removeAttribute("aria-busy");
  resume.field.setAttribute("errorstate", "");
  assert.equal(state(), false);
  resume.field.removeAttribute("errorstate");
  assert.equal(state(), true);
  list.remove();
  assert.equal(state(), false);
});

test("SmartRecruiters can start a required upload and reuses the receipt after its file input clears", async (t) => {
  const h = await fixture(t, "smartrecruiters");
  h.root.prepend(h.doc.createElement("oc-personal-information"));
  const resume = upload(h.doc, h.root, "Resume", true);
  resume.host.dataset.test = "resume-upload";
  resume.input.required = true;
  const current = {
    ...profile,
    educationData: [],
    resumeData: { fileName: "Example.pdf", resumeBase64: "JVBERg==" },
  };
  const run = () =>
    h.fill(
      (w, live) => w.smartrecruitersFillApplication(current, live, h.root),
      { current },
    );
  let starts = 0;
  h.w.jobsUploadResume = (file, picker) => {
    starts++;
    assert.equal(picker(), resume.input);
    showAttachment(resume.section);
    return resume.input;
  };
  assert.equal(h.reader.state({ next: true }).ready, false);
  await run();
  assert.equal(starts, 1);
  assert.equal(h.reader.state({ next: true }).ready, true);
  await run();
  assert.equal(starts, 1);
  resume.input.setCustomValidity("Upload failed");
  assert.equal(h.reader.state({ next: true }).ready, false);
  resume.input.setCustomValidity("");
  resume.field.setAttribute("errorstate", "");
  await run();
  assert.equal(h.reader.state({ next: true }).ready, false);
  assert.equal(starts, 1);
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
