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

for (const [name, caption, answer] of [
  ["public-candidate-work-history-address-0-us-state", "State", "WA"],
  ["public-candidate-choices-0-workshop", "Choose a workshop", "Workshop B"],
])
  test(
    "Paylocity confirms the separate caption after blur for " + caption,
    async (t) => {
      const h = await page(
        t,
        `
    <label for="${name}" data-automation-id="${name}-label"><span data-automation-id="${name}-label-span">${caption}</span>
      <div class="pcty-input-select-full-container" data-automation-id="${name}-input-base" id="wrapper" aria-expanded="false">
        <div class="input-select-input-single-value">${answer}</div><input required id="${name}">
      </div></label>`,
      );
      const reader = h.w.JobsControlFields.create(h.doc);
      const field = () => {
        const rows = reader.scan();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].public.question, caption);
        return rows[0];
      };
      const input = h.doc.getElementById(name);
      const display = h.doc.querySelector(".input-select-input-single-value");
      const wrapper = input.closest(".pcty-input-select-full-container");
      assert.equal(input.validity.valueMissing, true);
      assert.equal(field().raw, answer);
      assert.equal(field().public.completion, "filled");
      // Paylocity restores its selected label into the text box on blur.
      input.value = answer;
      assert.equal(field().public.completion, "filled");
      input.value = "Draft";
      assert.equal(field().public.filled, false);
      input.focus();
      wrapper.setAttribute("aria-expanded", "true");
      input.value = display.textContent = "Wash";
      assert.equal(field().public.completion, "required-empty");
      input.setCustomValidity("Rejected");
      assert.equal(field().public.invalid, true);
      input.setCustomValidity("");
      input.value = display.textContent = "partial";
      input.focus();
      assert.equal(field().public.completion, "required-empty");
      input.blur();
      input.value = display.textContent = "";
      assert.equal(field().public.completion, "required-empty");

      input.addEventListener("input", () => {
        display.textContent = input.value;
        wrapper.setAttribute("aria-expanded", "true");
        const list = h.doc.createElement("div");
        list.id = name + "-dropdown-list-container";
        wrapper.after(list);
        h.w.setTimeout(() => {
          const option = h.doc.createElement("div");
          option.className = "ListItemOdd";
          option.textContent = answer;
          option.onclick = () => {
            // The row accepts the option while the editable input retains focus.
            // Its caption only becomes visible when the search loses focus.
            display.textContent = "";
            input.addEventListener(
              "blur",
              () => {
                input.value = "";
                display.textContent = answer;
              },
              { once: true },
            );
            wrapper.setAttribute("aria-expanded", "false");
            list.remove();
          };
          list.append(option);
        }, 10);
      });
      const selection =
        caption === "State"
          ? h.w.JobsProfileAnswers.regionSpec("Washington", "US")
          : h.w.JobsControlFields.literalSpec(wrapper, answer);
      assert.equal(
        await h.w.JobsControlFields.chooseSpec(wrapper, selection),
        wrapper,
      );
      assert.equal(field().raw, answer);
      assert.equal(field().public.completion, "filled");
    },
  );

test("Paylocity keeps the address caption stable while its nested suggestions change", async (t) => {
  const name = "public-site-address-address-1";
  const h = await page(
    t,
    `<label>Address Line 1
      <div class="pcty-input-select-full-container" data-automation-id="${name}-input-base" aria-expanded="false">
        <div class="input-select-input-single-value"></div><input required>
      </div>
      <div id="${name}-dropdown-list-container" hidden></div>
    </label>`,
  );
  const wrapper = h.doc.querySelector('[data-automation-id$="-input-base"]');
  const input = wrapper.querySelector("input");
  const display = wrapper.querySelector(".input-select-input-single-value");
  const popup = h.doc.getElementById(name + "-dropdown-list-container");
  const reader = h.w.JobsControlFields.create(h.doc);
  const field = () => reader.scan().find((row) => row.node === wrapper);
  const before = field().public;
  let opened,
    selections = 0;
  const address = "100 Example Avenue";
  input.addEventListener("input", () => {
    wrapper.setAttribute("aria-expanded", "true");
    popup.hidden = false;
    const option = h.doc.createElement("div");
    option.className = "ListItemOdd";
    option.textContent = address;
    option.onclick = () => {
      selections++;
      display.textContent = address;
      input.value = "";
      wrapper.setAttribute("aria-expanded", "false");
      popup.replaceChildren();
      popup.hidden = true;
    };
    popup.replaceChildren(option);
    opened = field().public;
  });

  const answer = h.w.JobsProfileAnswers.streetAddressSpec({ line1: address });
  assert.equal(
    await h.w.JobsControlFields.chooseSpec(wrapper, answer),
    wrapper,
  );
  assert.equal(opened.question, "Address Line 1");
  assert.equal(opened.id, before.id);
  assert.equal(field().public.question, before.question);
  assert.equal(field().public.completion, "filled");
  assert.equal(selections, 1);
});

test("resuming Paylocity corrects the numeric format of a rejected GPA in place", async (t) => {
  const h = await page(
    t,
    `
    <input id="kept" value="Existing draft">
    <div class="education-history-group">
      <div class="form-group form-error"><label>GPA</label><input value="3.9/4.0" data-automation-id="educationHistoryGpa0">
        <div class="type-footnote show">Must be a numeric value</div></div>
    </div>
    <div class="education-history-group">
      <div class="form-group"><label>GPA</label><input value="3.2/5.0" data-automation-id="educationHistoryGpa1"></div>
    </div>`,
  );
  const root = h.doc.querySelector("form");
  const input = root.querySelector(
    '[data-automation-id="educationHistoryGpa0"]',
  );
  input.addEventListener("change", () => {
    if (input.value === "3.9")
      input.parentElement.classList.remove("form-error");
  });
  const resumed = h.w.JobsAutomatic.observe({
    jobsRecovery: true,
    getProfile: async () => profile,
    setMessage() {},
  });
  await h.w.JobsAutomatic.advance({
    profile,
    root,
    action: "fill",
    setMessage: resumed.setMessage,
    fill: () => assert.fail("Reconnection must not replay the full form fill"),
    repairOnResume: h.w.paylocityRepairInformationPage,
  });
  assert.equal(input.value, "3.9");
  assert.equal(
    h.value('[data-automation-id="educationHistoryGpa1"]'),
    "3.2/5.0",
  );
  assert.equal(h.value("#kept"), "Existing draft");
  assert.equal(h.requests.length, 0);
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

test("explicitly required worksite address parts come from the matching employment record", async (t) => {
  const h = await page(
    t,
    `<button type="button" data-automation-id="btnAddWorkHistory"></button>${work(0, true)}${work(1, true)}`,
  );
  const current = {
    ...profile,
    jobData: [
      {
        company: "First fixture",
        location: "Boston, MA",
        line1: "15 Example Way",
        county: "Fixture County",
        postalCode: "02111",
      },
      { company: "Second fixture", location: "Boston, MA" },
    ],
  };
  await h.fill((w, live) => w.paylocityFillInformationPage(current, live), {
    current,
  });
  for (const [suffix, value] of [
    ["address-1", "15 Example Way"],
    ["county", "Fixture County"],
    ["zip", "02111"],
  ]) {
    assert.equal(
      h.value(
        `[data-automation-id="public-candidate-work-history-address-0-${suffix}"]`,
      ),
      value,
    );
    assert.equal(
      h.value(
        `[data-automation-id="public-candidate-work-history-address-1-${suffix}"]`,
      ),
      "",
    );
  }
});

test("Paylocity reads the posting's requirements across an applicant address, not Citrus defaults", async (t) => {
  const fields = [
    ["address-1", "Address Line 1"],
    ["city", "City"],
    ["county", "County"],
    ["zip", "Zip Code"],
  ];
  const h = await page(
    t,
    `<div data-automation-id="public-site-address">
      ${fields.map(([key, label]) => `<label><span data-automation-id="public-site-address-${key}-label-span">${label}</span><input required id="${key}" data-automation-id="public-site-address-${key}"></label>`).join("")}
      <label>State<div class="pcty-input-select-full-container" data-automation-id="public-site-address-us-state-input-base" aria-expanded="false">
        <div class="input-select-input-single-value"></div><input required id="region">
      </div></label>
    </div>
    <button type="button" id="next">Next Step</button>`,
  );
  const reader = h.w.JobsControlFields.create(h.doc);
  const rows = reader.scan();
  assert.equal(rows.length, fields.length + 1);
  for (const { public: field } of rows) {
    assert.equal(field.requiredKnown, true, field.question);
    assert.equal(field.completion, "optional-empty", field.question);
  }
  let clicks = 0;
  h.doc.getElementById("next").onclick = () => clicks++;
  const current = { ...profile, addressData: { city: "Boston" } };
  const advanced = await h.fill(
    (w) => w.paylocityFillPersonalInformation(current),
    { current, action: "next", selector: "#next" },
  );
  assert.equal(h.value("#city"), "Boston");
  for (const id of ["county", "address-1", "zip", "region"])
    assert.equal(h.value("#" + id), "");
  assert.equal(h.w.JobsAIReview.pending(), false);
  assert.equal(advanced, true, h.phases.join(", "));
  assert.equal(clicks, 1);
});

test("Paylocity keeps explicit address requirements, validation and reference names actionable", async (t) => {
  const h = await page(
    t,
    `<div data-automation-id="public-site-reference">
      <label>City (required)<input id="city" required data-automation-id="public-site-reference-city"></label>
      <label>Zip Code<input id="zip" required aria-required="true" data-automation-id="public-site-reference-zip"></label>
      <label>County<input id="county" required data-automation-id="public-site-reference-county"></label>
    </div>
    <div class="form-group form-required"><label>Name (required)</label><input id="name"></div>
    <div class="form-group"><label>Email Address</label><input id="email"></div>`,
  );
  const reader = h.w.JobsControlFields.create(h.doc);
  const status = (id) =>
    reader.field(h.doc.getElementById(id)).public.completion;
  for (const id of ["city", "zip", "name"])
    assert.equal(status(id), "required-empty", id);
  assert.equal(status("email"), "optional-empty");
  assert.equal(status("county"), "optional-empty");
  const county = h.doc.getElementById("county");
  county.setCustomValidity("Rejected");
  assert.equal(status("county"), "invalid");
  county.setCustomValidity("");
  county.setAttribute("aria-invalid", "true");
  assert.equal(status("county"), "invalid");
  county.removeAttribute("aria-invalid");
  assert.equal(status("county"), "optional-empty");
});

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

test("Paylocity can mark just one address part as required with a CSS caption", async (t) => {
  const h = await page(
    t,
    `<div data-automation-id="public-site-address">
      <label><span data-automation-id="public-site-address-city-label-span">City</span><input required></label>
      <label><span data-automation-id="public-site-address-zip-label-span">Zip Code</span><input required></label>
    </div>`,
  );
  // JSDOM has no pseudo-element styles. Reproduce the employer's ::after rule.
  const style = h.w.getComputedStyle.bind(h.w);
  h.w.CSS.supports = (query) => query === "selector(::after)";
  h.w.getComputedStyle = (node, pseudo) =>
    pseudo === "::after"
      ? { content: node.textContent === "City" ? '" (required)"' : "none" }
      : style(node, pseudo);
  const reader = h.w.JobsControlFields.create(h.doc);
  const [city, zip] = reader.scan();
  assert.equal(city.public.completion, "required-empty");
  assert.equal(zip.public.completion, "optional-empty");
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
