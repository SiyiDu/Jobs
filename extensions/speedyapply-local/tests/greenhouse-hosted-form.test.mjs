import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { hostedForm } from "./helpers/greenhouse-hosted-fixture.mjs";

async function fixture(t, extra = {}) {
  return adapterPage(t, {
    site: "greenhouse",
    html: hostedForm,
    url: "https://careers.example.test/job.123?gh_jid=123",
    ...extra,
  });
}

test("hosted Greenhouse scopes native fields and resolves idless labels and repeated survey ids", async (t) => {
  const h = await fixture(t);
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "greenhouse");
  assert.equal(
    h.w.JobsPlatformConfig.roots(h.doc, "greenhouse")[0],
    h.doc.getElementById("job_application_form"),
  );
  const reader = h.w.JobsControlFields.create(
    h.doc,
    () => h.doc.getElementById("job_application_form"),
    { write: true },
  );
  const rows = reader.scan();
  const select = rows.find((r) => r.node.name === "question_1");
  assert.equal(select.public.question, "Select your track *");
  assert.equal(select.public.required, true);
  assert.equal(select.public.filled, false);
  assert.deepEqual(
    Array.from(select.public.options, (o) => o.label),
    ["Research", "Engineering"],
  );
  const groups = rows.filter((r) => r.public.type === "select-multiple");
  assert.deepEqual(
    Array.from(groups, (r) => r.public.question),
    ["Preferred subjects", "Preferred tools"],
  );
  for (const row of groups) {
    assert.equal(row.public.supported, true);
    assert.equal(row.public.required, false);
    assert.deepEqual(
      Array.from(row.public.options, (o) => o.label),
      ["Other", "Prefer not to answer"],
    );
  }
  assert.equal(
    rows.some((r) => r.public.type === "checkbox" || r.node.name === "search"),
    false,
  );
  const uploads = rows.filter((r) => r.public.type === "file");
  assert.deepEqual(
    Array.from(uploads, (r) => [
      r.public.question,
      r.public.required,
      r.public.filled,
    ]),
    [
      ["Resume/CV *", true, false],
      ["Cover Letter", false, false],
    ],
  );
  assert.equal(
    rows.find((r) => r.node.name === "gender").public.question,
    "Gender",
  );
  await reader.apply(groups[1], [groups[1].public.options[1].value]);
  assert.equal(
    h.doc.querySelectorAll(".multivalueselect")[0].querySelectorAll(":checked")
      .length,
    0,
  );
  assert.equal(
    h.doc.querySelectorAll(".multivalueselect")[1].querySelectorAll(":checked")
      .length,
    1,
  );
  // Structural detection cannot enroll a similarly named unrelated form.
  h.doc
    .querySelector("form.job_application_form")
    .setAttribute("action", "/newsletter");
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "generic");
});

test("hosted Greenhouse enters one pipeline, preserves edits/uploads and sends unresolved native questions to AI", async (t) => {
  const h = await fixture(t, {
    replies: [{ question: "Select your track", response: "Research" }],
  });
  h.doc.getElementById("last_name").value = "Existing";
  Object.defineProperty(h.doc.getElementById("resume"), "files", {
    value: [new h.w.File(["fixture"], "existing.pdf")],
  });
  let clicks = 0;
  h.doc
    .querySelector(".submit_button_container button")
    .addEventListener("click", (e) => {
      e.preventDefault();
      clicks++;
    });
  const options = h.w.JobsAutomatic.observe({
    ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
    pageSession: { phase: "idle" },
    getProfile: async () => profile,
    setMessage: (phase) => h.phases.push(phase),
    autofillSettings: {
      saveApplications: false,
      saveResponses: false,
      autoSubmit: false,
    },
  });
  await h.w.greenhouseRunApplication(options);
  assert.equal(h.value("#first_name"), profile.nameData.firstName);
  assert.equal(h.value("#last_name"), "Existing");
  assert.equal(h.value("#email"), profile.contactData.email);
  assert.equal(h.value("select[name=question_1]"), "10");
  assert.equal(h.value("input[name=search]"), "");
  assert.equal(h.doc.getElementById("resume").files[0].name, "existing.pdf");
  assert.equal(h.doc.getElementById("cover_letter").files.length, 0);
  assert.equal(h.notes.filter((n) => n.type === "auto_step_started").length, 1);
  assert.equal(clicks, 0);
  assert.equal(h.phases.at(-1), "ready-submit");
});

for (const retained of [true, false])
  test(`hosted Greenhouse resume upload ${retained ? "attaches only the resume" : "holds when the page discards the file"}`, async (t) => {
    const h = await fixture(t, {
      replies: [{ question: "Select your track", response: "Research" }],
    });
    const current = {
      ...profile,
      resumeData: { resumeBase64: "Zml4dHVyZQ==", fileName: "fixture.pdf" },
    };
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (m) =>
      m.type === "jobs:tab-profile"
        ? { data: { id: "fixture", profile: current } }
        : send(m);
    h.w.DataTransfer = class {
      files = [];
      items = { add: (file) => this.files.push(file) };
    };
    const input = h.doc.getElementById("resume");
    let files = [];
    Object.defineProperty(input, "files", {
      get: () => files,
      set: (value) => {
        files = value;
      },
    });
    let changes = 0;
    input.addEventListener("change", () => {
      changes++;
      if (!retained) files = [];
    });
    await h.w.greenhouseRunApplication(
      h.w.JobsAutomatic.observe({
        ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
        pageSession: { phase: "idle" },
        getProfile: async () => current,
        setMessage: (phase) => h.phases.push(phase),
        autofillSettings: {
          saveApplications: false,
          saveResponses: false,
          autoSubmit: false,
        },
      }),
    );
    assert.equal(changes, 1);
    assert.equal(input.files.length, retained ? 1 : 0);
    assert.equal(h.doc.getElementById("cover_letter").files.length, 0);
    assert.equal(h.phases.at(-1) === "ready-submit", retained);
  });
