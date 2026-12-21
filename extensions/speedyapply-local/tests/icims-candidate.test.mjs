import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(["icims-controls"], {
  start: ["initializeAiReview"],
  doubles: { "review-presenter": ["JobsReviewPresenter"] },
});

const choices = (
  id,
  label,
  required = false,
  search = false,
) => `<div class="iCIMS_FieldRow"><div class="iCIMS_InfoField"><label id="label_${id}" for="${id}">${label}</label></div><div class="iCIMS_InfoData">
<select id="${id}" icimsdropdown-enabled="1" icimsdropdown-search="${+search}" ${required ? 'i_required="true" class="iCIMS_Forms_RequiredField dropdown-hide"' : 'class="dropdown-hide"'}><option value=""></option></select>
<a id="${id}_icimsDropdown" role="combobox" aria-labelledby="label_${id}" aria-expanded="false"><span class="dropdown-text"><span class="dropdown-placeholder">— Make a Selection —</span></span></a>
<div class="dropdown-container dropdown-invisible"><input class="dropdown-search" ${search ? "" : 'aria-hidden="true"'}><ul><li role="option" dropdown-index="-1">— Make a Selection —</li>${["Yes", "No"].map((x, i) => `<li role="option" dropdown-index="${i}" title="${x}">${x}</li>`).join("")}</ul></div></div></div>`;
const date = (
  required = false,
) => `<div role="group" aria-labelledby="availability_label" class="iCIMS_FieldRow"><div class="iCIMS_InfoField"><label id="availability_label">Availability</label><label>(Month / Day / Year)</label>${required ? '<span class="Field_Required">*</span>' : ""}</div><div class="iCIMS_InfoData"><div class="iCIMS_Forms_DateOnlyField">
<label>Month<select class="iCIMS_Forms_MonthInput"><option value="0"></option>${Array.from({ length: 12 }, (_, i) => `<option value="${String(i + 1).padStart(2, "0")}">${i + 1}</option>`).join("")}</select></label>
<label>Day<select class="iCIMS_Forms_DayInput"><option value="0"></option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}</select></label>
<label>Year<input class="iCIMS_Forms_YearInput" maxlength="4"></label></div></div></div>`;

function setup(html) {
  const dom = new JSDOM(
      `<style>.dropdown-hide,.dropdown-invisible{display:none}</style><form>${html}</form>`,
      {
        url: "https://fixture.icims.com/jobs/1/candidate",
        runScripts: "outside-only",
      },
    ),
    w = dom.window,
    doc = w.document;
  w.TextEncoder = TextEncoder;
  w.chrome = {
    runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) },
  };
  w.eval(pageSource);
  for (const trigger of doc.querySelectorAll('a[role="combobox"]')) {
    const host = trigger.parentElement,
      select = host.querySelector("select"),
      menu = host.querySelector(".dropdown-container");
    doc.addEventListener("mousedown", (event) => {
      if (event.target !== trigger) return;
      const opened = trigger.getAttribute("aria-expanded") === "true";
      trigger.setAttribute("aria-expanded", String(!opened));
      menu.classList.toggle("dropdown-invisible", opened);
    });
    for (const li of menu.querySelectorAll("li[title]"))
      li.onclick = () => {
        select.replaceChildren(new w.Option(li.title, li.title, true, true));
        trigger.querySelector(".dropdown-text").textContent = li.title;
        trigger.setAttribute("aria-expanded", "false");
        menu.classList.add("dropdown-invisible");
      };
  }
  return {
    w,
    doc,
    reader: w.JobsControlFields.create(doc, () => doc.querySelector("form"), {
      write: true,
    }),
    close: () => w.close(),
  };
}

test("recovered SMS consent exposes Yes and No without a cached option read or automatic answer", async () => {
  const h = setup(
    choices(
      "sms",
      "Do you consent to receiving SMS text message updates throughout the application and hiring process?",
      true,
    ),
  );
  const root = h.doc.querySelector("form"),
    profile = {},
    views = [];
  let clicks = 0;
  h.doc.addEventListener("click", () => clicks++);
  h.w.JobsReviewPresenter = {
    show: (data) => {
      if (data) views.push(data);
    },
  };
  h.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.type, "jobs:tab-profile");
    return { data: { id: "fixture", profile } };
  };
  try {
    assert.equal(
      h.w.JobsIcimsControls.cachedOptions(
        h.doc.getElementById("sms_icimsDropdown"),
      ),
      undefined,
    );
    await h.w.JobsAutomatic.advance({
      root,
      profile,
      recover: true,
      action: "fill",
      fill: () => assert.fail("Recovery must preserve the form"),
    });
    const item = views
      .at(-1)
      .items.find((item) => item.question.includes("consent to receiving SMS"));
    assert.equal(item.editor?.kind, "buttons");
    assert.deepEqual(
      Array.from(item.editor.options, (option) => option.label),
      ["Yes", "No"],
    );
    assert.equal(h.doc.getElementById("sms").value, "");
    assert.equal(clicks, 0);
    const review = h.w.JobsAIReview.remoteState(root);
    const result = await h.w.JobsAIReview.remoteAnswer(
      root,
      review.id,
      item.id,
      { version: item.editor.version, value: "No" },
      () => true,
    );
    assert.equal(result.error, undefined);
    assert.equal(h.doc.getElementById("sms").value, "No");
    assert.equal(
      h.w.JobsIcimsControls.value(h.doc.getElementById("sms_icimsDropdown")),
      "No",
    );
  } finally {
    h.close();
  }
});

test("a candidate date requires a valid full date and respects site validation", async () => {
  const h = setup(date(true));
  try {
    const row = h.reader.scan()[0];
    assert.equal(row.public.question, "Availability");
    assert.equal(row.public.type, "date");
    assert.equal(row.public.required, true);
    assert.equal(row.public.filled, false);
    assert.equal(row.dateParts.length, 3);
    for (const answer of ["2027-05", "2027-02-30"])
      await assert.rejects(h.reader.apply(row, answer));
    assert.equal(row.dateParts[0].value, "0");
    assert.equal(row.dateParts[2].value, "");
    const known = h.w.JobsProfileAnswers.resolve(
      "Availability",
      { applicationData: { earliestStartDate: "2027-05-17" } },
      { inputType: "date" },
    );
    assert.equal(known.answer, "2027-05-17");
    assert.equal(
      h.w.JobsProfileAnswers.resolve(
        "Availability",
        { applicationData: { earliestStartDate: "2027-05-17" } },
        { inputType: "text" },
      ),
      null,
      "Generic free-form availability is not assumed to be a start date",
    );
    await h.reader.apply(row, known.answer);
    assert.equal(h.reader.scan()[0].raw, "2027-05-17");
    const year = row.dateParts[2];
    year.value = "Example Person";
    assert.equal(h.reader.scan()[0].public.invalid, true);
    assert.equal(h.reader.state().ready, false);
    year.value = "2027";
    row.node.closest(".iCIMS_FieldRow").classList.add("iCIMS_HasError");
    assert.equal(h.reader.state().phase, "complete-required");
    row.node.closest(".iCIMS_FieldRow").classList.remove("iCIMS_HasError");
    assert.equal(h.reader.state().ready, true);
  } finally {
    h.close();
  }
});

test("address cascades use their own collection and defer State until Country commits", async () => {
  const group = (index) =>
    `<fieldset class="iCIMS_CollectionGroup">${choices(index + "_country", "Country", true) + choices(index + "_state", "State/Province", true)}</fieldset>`;
  const h = setup(group(1) + group(2));
  try {
    for (const state of h.doc.querySelectorAll('select[id$="_state"]'))
      state.setAttribute("data-ddd-parent-link", "country");
    let rows = h.reader.scan();
    assert.equal(
      rows.filter((r) => h.w.JobsControlFields.needsAnswer(r.public)).length,
      2,
    );
    const country = rows.find((r) => r.node.id === "1_country_icimsDropdown");
    await h.reader.apply(country, "Yes");
    rows = h.reader.scan();
    assert.equal(
      rows.find((r) => r.node.id === "1_state_icimsDropdown").public
        .dependencyBlocked,
      false,
    );
    assert.equal(
      rows.find((r) => r.node.id === "2_state_icimsDropdown").public
        .dependencyBlocked,
      true,
    );
    assert.deepEqual(
      Array.from(
        rows.find((r) => r.node.id === "1_state_icimsDropdown").public
          .dependsOn,
      ),
      [country.public.id],
    );
  } finally {
    h.close();
  }
});
