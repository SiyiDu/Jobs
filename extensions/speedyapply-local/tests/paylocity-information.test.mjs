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

function dropdown(id, caption, value) {
  return `<div class="rw-dropdownlist rw-widget" id="${id}" data-for="${caption}"
    role="combobox" aria-expanded="false"><div class="rw-input">${value}</div></div>`;
}

test("Paylocity reports the actual missing selections and field errors", async (t) => {
  const h = await page(
    t,
    `
    <div class="form-group form-required"><label>Send updates?<em> (required)</em></label>
      <div>${dropdown("info.consent", "Send updates?", "--")}</div></div>
    <div class="form-group"><label>Returning applicant?</label>
      ${dropdown("info.returning", "Returning applicant?", "No")}</div>
    <div class="form-group"><label>Skills</label><div class="react-tagsinput"><span>
      <span class="react-tagsinput-tag">Example</span><input class="react-tagsinput-input"></span></div></div>
    <div class="form-group"><label>Country</label>
      ${dropdown("educationHistory.country.0", "Country", "TEST COUNTRY")}</div>
    <div class="form-group"><label>State</label>
      ${dropdown("educationHistory.state.0", "State", "--")}</div>
    <div class="form-group form-required"><label>Desired Salary<em> (required)</em></label>
      <input data-for="Desired Salary"></div>
    <div class="form-group form-error"><label>GPA</label><input value="3.7/4.0" data-for="GPA">
      <div class="type-footnote show">Must be a numeric value</div></div>
    <div class="form-group"><label>Start Date</label><div><input placeholder="MM/YYYY"></div></div>`,
  );
  const reader = h.w.JobsControlFields.create(h.doc);
  const fields = Object.fromEntries(
    reader.scan().map(({ public: f }) => [f.question, f]),
  );
  for (const title of ["Returning applicant?", "Country", "Skills"]) {
    assert.equal(fields[title].completion, "filled", title);
    assert.equal(fields[title].requiredKnown, true, title);
  }
  for (const title of ["Send updates?", "Desired Salary"])
    assert.equal(fields[title].completion, "required-empty", title);
  assert.equal(fields.State.component, "paylocity-dropdown");
  assert.equal(fields.State.requiredKnown, true);
  assert.equal(fields["Start Date"].required, false);
  assert.equal(fields.GPA.invalid, true);
  assert.equal(fields.GPA.type, "number");
  h.doc.querySelector(".form-error").classList.remove("form-error");
  assert.equal(
    reader.scan().find((r) => r.public.question === "GPA").public.invalid,
    false,
  );
});

test("Paylocity country and region are one field per widget, with a stable title and separate search input validity", async (t) => {
  const name = "public-candidate-work-history-address-0-us-state";
  const h = await page(
    t,
    `
    <label for="${name}" data-automation-id="${name}-label"><span data-automation-id="${name}-label-span">State</span>
      <div class="pcty-input-select-full-container" data-automation-id="${name}-input-base" id="wrapper" aria-expanded="false">
        <div class="input-select-input-single-value">WA</div><input required id="${name}">
      </div></label>`,
  );
  const reader = h.w.JobsControlFields.create(h.doc);
  const field = () => {
    const rows = reader.scan();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].public.question, "State");
    return rows[0];
  };
  const input = h.doc.getElementById(name);
  assert.equal(input.validity.valueMissing, true);
  assert.equal(field().raw, "WA");
  assert.equal(field().public.completion, "filled");
  input.setCustomValidity("Rejected");
  assert.equal(field().public.invalid, true);
  input.setCustomValidity("");
  const display = h.doc.querySelector(".input-select-input-single-value");
  input.value = display.textContent = "partial";
  assert.equal(field().public.completion, "required-empty");
  input.value = display.textContent = "";
  assert.equal(field().public.completion, "required-empty");

  const wrapper = input.closest(".pcty-input-select-full-container");
  input.addEventListener("input", () => {
    display.textContent = input.value;
    wrapper.setAttribute("aria-expanded", "true");
    const list = h.doc.createElement("div");
    list.id = name + "-dropdown-list-container";
    wrapper.after(list);
    h.w.setTimeout(() => {
      const option = h.doc.createElement("div");
      option.className = "ListItemOdd";
      option.textContent = "WA";
      option.onclick = () => {
        input.value = "";
        display.textContent = "WA";
        wrapper.setAttribute("aria-expanded", "false");
        list.remove();
      };
      list.append(option);
    }, 10);
  });
  const selection = h.w.JobsProfileAnswers.regionSpec("Washington", "US");
  assert.equal(
    await h.w.JobsControlFields.chooseSpec(wrapper, selection),
    wrapper,
  );
  assert.equal(field().raw, "WA");
  assert.equal(field().public.completion, "filled");
});

function work(index) {
  const address = `public-candidate-work-history-address-${index}`;
  return `<div class="work-history-group"><div class="section-heading">Work History ${index + 1}</div>
    <div class="form-group"><label>Company Name</label><input data-automation-id="workHistoryCompanyName${index}"></div>
    <label>City<input required data-automation-id="${address}-city"></label>
    <label>Address Line 1<input required data-automation-id="${address}-address-1"></label>
    <label>Zip Code<input required data-automation-id="${address}-zip"></label></div>`;
}

test("Paylocity fills each employer's recorded city, scopes missing addresses to that employer and formats its numeric GPA", async (t) => {
  const h = await page(
    t,
    `
    <div data-automation-id="public-site-address"><label>City<input required data-automation-id="public-site-address-city"></label></div>
    <button type="button" data-automation-id="btnAddWorkHistory"></button>${work(0)}${work(1)}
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
