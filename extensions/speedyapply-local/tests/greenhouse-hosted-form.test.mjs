import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import {
  hostedForm,
  hostedOptionalTypeaheads,
  hostedTypeaheadForm,
  mountHostedTypeaheads,
} from "./helpers/greenhouse-hosted-fixture.mjs";
import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
} from "../src/custom/greenhouse-hosted-form.js";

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

async function typeaheadFixture(t) {
  const h = await fixture(t, {
    html: hostedTypeaheadForm,
    url: "https://careers.fixture.test/openings/123?gh_jid=123",
  });
  const current = {
    ...profile,
    addressData: { ...profile.addressData, country: "CA" },
    educationData: [
      {
        ...profile.educationData[0],
        school: "Maple University",
      },
      {
        school: "Cedar College",
        degree: "Master's",
        fieldOfStudy: "History",
      },
    ],
    resumeData: { resumeBase64: "Zml4dHVyZQ==", fileName: "fixture.pdf" },
  };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (m) =>
    m.type === "jobs:tab-profile"
      ? { data: { id: "fixture", profile: current } }
      : send(m);
  const searches = [];
  mountHostedTypeaheads(h.doc, (input, query) => {
    if (input.name === "country_short_name")
      return ["United States", "Canada", "Chile"];
    if (input.id.includes("-schools-")) {
      searches.push(query);
      return ["Other", "Aalto University", "Maple University", "Cedar College"]
        .slice(0, query ? undefined : 2)
        .filter((name) => name.toLowerCase().includes(query.toLowerCase()));
    }
    return input.id.endsWith("-Degree")
      ? ["Other", "Bachelor's Degree", "Master's Degree"]
      : ["Other", "Physics", "History"];
  });
  const run = () =>
    h.w.greenhouseRunApplication(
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
  return { ...h, searches, run };
}

test("custom Greenhouse typeaheads use the shared pipeline, remote school search and native resume input", async (t) => {
  const h = await typeaheadFixture(t);
  const form = h.doc.querySelector(greenhouseHostedRoot);
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "greenhouse");
  assert.equal(h.w.JobsPlatformConfig.root(h.doc, "greenhouse"), form);
  assert.equal(h.doc.querySelector(greenhouseHostedSubmit).form, form);
  h.w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  const resume = form.querySelector('input[name="resume"]');
  let files = [];
  Object.defineProperty(resume, "files", {
    get: () => files,
    set: (value) => {
      files = value;
    },
  });
  let attached = 0;
  let submitted = 0;
  resume.addEventListener("change", () => attached++);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitted++;
  });
  await h.run();
  assert.equal(h.value("#gh-country_short_name"), "Canada");
  assert.deepEqual(
    [...form.querySelectorAll(".education-row")].map((row) =>
      [...row.querySelectorAll('[role="combobox"]')].map(
        (input) => input.value,
      ),
    ),
    [
      ["Maple University", "Bachelor's Degree", "Physics"],
      ["Cedar College", "Master's Degree", "History"],
    ],
  );
  assert(h.searches.includes("Maple University"));
  assert(h.searches.includes("Cedar College"));
  assert.equal(attached, 1);
  assert.equal(resume.files[0].name, "fixture.pdf");
  assert.equal(
    form.querySelector('input[name="cover_letter"]').files.length,
    0,
  );
  assert.equal(h.value('textarea[name="resume_text"]'), "");
  assert.equal(h.value('input[name="search"]'), "");
  assert.equal(h.requests.length, 0);
  assert.equal(h.phases.at(-1), "ready-submit");
  assert.equal(submitted, 0);
});

test("custom Greenhouse preserves an existing pasted resume and needs no duplicate attachment", async (t) => {
  const h = await typeaheadFixture(t);
  const pasted = h.doc.querySelector('textarea[name="resume_text"]');
  pasted.value = "Synthetic resume text";
  await h.run();
  assert.equal(pasted.value, "Synthetic resume text");
  assert.equal(h.doc.querySelector('input[name="resume"]').files.length, 0);
  assert.equal(h.phases.at(-1), "ready-submit");
});

test("the hosted Greenhouse route requires an application form, beyond the posting URL or class", async (t) => {
  const h = await typeaheadFixture(t);
  h.doc.querySelector('input[name="email"]').remove();
  assert.equal(h.doc.querySelector(greenhouseHostedRoot), null);
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "generic");
});

test("hosted Greenhouse dropdowns use their own required marker for review blockers", async (t) => {
  const h = await fixture(t, { html: hostedTypeaheadForm });
  const form = h.doc.querySelector(greenhouseHostedRoot);
  form.insertAdjacentHTML("beforeend", hostedOptionalTypeaheads);
  h.doc.querySelector("#gh-extra-1").value = "Choice A";
  h.doc.querySelector("#gh-extra-3").value = "Choice B";
  form.insertAdjacentHTML(
    "beforeend",
    '<input role="combobox" aria-label="Another control" id="unrelated-box">',
  );
  const reader = h.w.JobsControlFields.create(h.doc, () => form);
  const field = (id) => reader.field(h.doc.getElementById(id)).public;
  let blockers = new Set(reader.state().blockers.map(({ fieldId }) => fieldId));
  for (let index = 0; index < 5; index++) {
    const row = field(`gh-extra-${index}`);
    assert.equal(row.required, false);
    assert.equal(row.requiredKnown, true);
    assert.equal(row.completion, index % 2 ? "filled" : "optional-empty");
    assert(!blockers.has(row.id));
  }
  assert.equal(field("gh-country_short_name").completion, "required-empty");
  assert.equal(field("unrelated-box").completion, "unknown-requiredness");
  assert(blockers.has(field("gh-country_short_name").id));
  assert(blockers.has(field("unrelated-box").id));

  h.doc.querySelector("#gh-extra-0").setAttribute("aria-required", "true");
  h.doc.querySelector("#gh-extra-2").required = true;
  h.doc.querySelector("#gh-extra-1").setAttribute("aria-invalid", "true");
  h.doc
    .querySelector('label[for="gh-extra-4"]')
    .insertAdjacentHTML("beforeend", '<span class="required">*</span>');
  blockers = new Set(reader.state().blockers.map(({ fieldId }) => fieldId));
  for (const index of [0, 2, 4]) {
    const row = field(`gh-extra-${index}`);
    assert.equal(row.completion, "required-empty");
    assert(blockers.has(row.id));
  }
  assert.equal(field("gh-extra-1").completion, "invalid");
  assert(blockers.has(field("gh-extra-1").id));
});
