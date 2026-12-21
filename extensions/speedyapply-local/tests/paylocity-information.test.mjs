import assert from "node:assert/strict";
import test from "node:test";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const page = (t, html) =>
  adapterPage(t, {
    site: "paylocity",
    url: "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/123",
    html: `<form>${html}</form>`,
    ai: () => ({ state: "needs_input" }),
  });

function work(index, addressRequired = false) {
  const address = `public-candidate-work-history-address-${index}`;
  const requirement = addressRequired ? 'aria-required="true"' : "";
  return `<div class="work-history-group"><div class="section-heading">Work History ${index + 1}</div>
    <div class="form-group"><label>Company Name</label><input data-automation-id="workHistoryCompanyName${index}"></div>
    <label>City<input required data-automation-id="${address}-city"></label>
    <label>Address Line 1<input required ${requirement} data-automation-id="${address}-address-1"></label>
    <label>County<input required ${requirement} data-automation-id="${address}-county"></label>
    <label>Zip Code<input required ${requirement} data-automation-id="${address}-zip"></label></div>`;
}

test("Paylocity keeps the applicant's contact details out of blank reference fields", async (t) => {
  const h = await page(
    t,
    `<div id="pcty-wr-apply-references">
      <span class="reference-group">
        <div class="section-heading">Reference 1</div>
        <div class="form-group form-required"><label>Name (required)</label><input id="ref-name"></div>
        <div class="form-group"><label>Email Address</label><input id="ref-email" type="email"></div>
        <div class="form-group"><label>Phone Number</label><input id="ref-phone" type="tel"></div>
      </span>
    </div><button id="next" type="button">Next Step</button>`,
  );
  let clicks = 0;
  h.doc.getElementById("next").onclick = () => clicks++;
  await h.fill(() => {}, { action: "next", selector: "#next" });
  for (const id of ["ref-email", "ref-phone", "ref-name"])
    assert.equal(h.value("#" + id), "", id);
  const fields = h.requests.flatMap((message) => message.fields);
  assert.equal(fields.length, 3);
  assert(fields.every((field) => field.section === "Reference 1"));
  const missing = h.doc.querySelectorAll("[data-jobs-ai-review]");
  assert.equal(missing.length, 1);
  assert.equal(missing[0].id, "ref-name");
  assert.equal(clicks, 0);
});

test("Paylocity proceeds with optional worksite street, county and ZIP blank, even when the inputs say required", async (t) => {
  const h = await page(
    t,
    `<button type="button" data-automation-id="btnAddWorkHistory"></button>${work(0)}
    <button type="button" id="next">Next Step</button>`,
  );
  const root = h.doc.querySelector("form");
  const street = root.querySelector('[data-automation-id$="-address-1"]');
  street.setAttribute("role", "combobox");
  street.setAttribute("aria-autocomplete", "list");
  const inputs = [
    street,
    root.querySelector('[data-automation-id$="-county"]'),
    root.querySelector('[data-automation-id$="-zip"]'),
  ];
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const current = {
    ...profile,
    jobData: [
      {
        company: "Fixture",
        location: "Boston, MA",
        line1: "12 Example St",
        county: "Example County",
        postalCode: "02110",
      },
    ],
  };
  let next = 0;
  root.querySelector("#next").onclick = () => next++;
  for (const input of inputs) {
    assert.equal(input.validity.valueMissing, true);
    assert.equal(reader.field(input).public.completion, "optional-empty");
  }
  const proceeded = await h.fill(
    (w, live) => w.paylocityFillInformationPage(current, live),
    { current, action: "next", selector: "#next" },
  );
  assert.equal(proceeded, true, h.phases.join(", "));
  assert.equal(next, 1);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(
    inputs.map((input) => input.value),
    ["", "", ""],
  );
  street.setAttribute("aria-invalid", "true");
  assert.equal(reader.field(street).public.completion, "invalid");
  assert.equal(reader.state().ready, false);
  street.removeAttribute("aria-invalid");
  const applicant = root.appendChild(h.doc.createElement("input"));
  applicant.required = true;
  applicant.dataset.automationId = "public-site-address-zip";
  assert.equal(reader.field(applicant).public.completion, "required-empty");
});

test("Paylocity fills each employer's recorded city, scopes missing addresses to that employer and formats its numeric GPA", async (t) => {
  const h = await page(
    t,
    `
    <div data-automation-id="public-site-address"><label>City<input required data-automation-id="public-site-address-city"></label></div>
    <button type="button" data-automation-id="btnAddWorkHistory"></button>${work(0, true)}${work(1, true)}
    <button type="button" data-automation-id="btnAddEducationHistory"></button>
    <div class="education-history-group"><div class="section-heading">Education History 1</div>
      <div class="form-group"><label>GPA</label><input data-for="GPA" data-automation-id="educationHistoryGpa0"></div></div>`,
  );
  const current = {
    ...profile,
    jobData: [
      { company: "Fixture North", location: "Seattle, WA" },
      { company: "Fixture South", location: "Remote" },
    ],
    educationData: [{ gpa: "3.75/4.00" }],
  };
  await h.fill((w, live) => w.paylocityFillInformationPage(current, live), {
    current,
  });
  const cities = Array.from(
    h.doc.querySelectorAll('[data-automation-id$="-city"]'),
    (n) => n.value,
  );
  assert.deepEqual(cities, [profile.addressData.city, "Seattle", ""]);
  assert.equal(h.value('[data-for="GPA"]'), "3.75");
  const gaps = h.requests.flatMap((request) => Array.from(request.fields));
  for (const [i, employer] of current.jobData.entries()) {
    const section = `Work History ${i + 1} — ${employer.company}`;
    for (const title of ["Address Line 1", "Zip Code", ...(i ? ["City"] : [])])
      assert(
        gaps.some(
          (field) => field.section === section && field.question === title,
        ),
        section + " " + title,
      );
  }
  for (const n of h.doc.querySelectorAll(
    '[data-automation-id$="-address-1"],[data-automation-id$="-zip"]',
  ))
    assert.equal(n.value, "");
});
