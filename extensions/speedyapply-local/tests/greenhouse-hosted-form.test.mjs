import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
for (const pasted of [false, true])
  test(`Greenhouse ${pasted ? "preserves a pasted resume" : "holds when the resume upload is discarded"}`, async (t) => {
    const h = await adapterPage(t, {
      site: "greenhouse",
      url: "https://careers.fixture.test/openings/123?gh_jid=123",
      html: `<form class="gh-apply-form">
        <input id="gh-first_name" name="first_name" value="Example">
        <input name="email" value="example@example.test">
        <input type="file" name="cover_letter">
        <input type="file" name="resume" id="resume">
        <textarea name="resume_text">${pasted ? "Existing resume" : ""}</textarea>
        <button type="submit">Submit</button>
      </form>`,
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
      files = [];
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
    assert.equal(changes, pasted ? 0 : 1);
    assert.equal(
      h.doc.querySelector("textarea").value,
      pasted ? "Existing resume" : "",
    );
    assert.equal(h.doc.querySelector('[name="cover_letter"]').files.length, 0);
    assert.equal(h.phases.at(-1) === "ready-submit", pasted);
  });

test("hosted Greenhouse uses the selected school for each fixed date slot", async (t) => {
  const school = (i, value) =>
    `<div class="field-group"><label for="educations[${i}].school_name_id">School</label><div class="dropdown-autocomplete"><span class="fixture-singleValue">${value}</span><input aria-autocomplete="list"></div></div><input class="year" name="educations[${i}].start_date.year">`;
  const h = await adapterPage(t, {
    site: "greenhouse",
    url: "https://www.epicgames.com/careers/jobs/123?gh_jid=123",
    html: `<form><div class="questions"><input name="questions.first_name"><input name="questions.last_name"><input name="questions.email"></div>${school(0, "Second University")}${school(1, "First University")}<div class="ue-onclick-wrap"><button type="button" class="primary">Submit</button></div></form>`,
  });
  const current = {
    ...profile,
    educationData: [
      { school: "First University", startDate: "2020-09" },
      { school: "Second University", startDate: "2024-09" },
    ],
  };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (m) =>
    m.type === "jobs:tab-profile"
      ? { data: { id: "fixture", profile: current } }
      : send(m);
  await h.w.greenhouseRunApplication(
    h.w.JobsAutomatic.observe({
      ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
      pageSession: { phase: "idle" },
      getProfile: async () => current,
      setMessage: (p) => h.phases.push(p),
      autofillSettings: { autoSubmit: false },
    }),
  );
  assert.deepEqual(
    [...h.doc.querySelectorAll(".year")].map((n) => n.value),
    ["2024", "2020"],
    JSON.stringify(h.notes),
  );
});
