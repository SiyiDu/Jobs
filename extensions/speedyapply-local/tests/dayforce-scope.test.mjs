import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { menuFixture } from "./helpers/menu-fixtures.mjs";

// Synthetic values; structure follows the Sarnova Candidate Info page. The
// footer is outside #jobPostingApplication, and its sections are separate forms.
const candidate = `
  <form id="login"><label>Email<input id="login-email"></label></form>
  <section test-id="manual-application-dayforce-jobs">
    <div class="ant-card-body">
      <div id="jobPostingApplication">
        <div test-id="application-step-candidateinfo">
          <input type="file" id="jobPostingApplication_files_resume" style="display:none">
          <form id="personalInfo">
            <label for="jobPostingApplication_personalInfo_email">Email Address</label>
            <input id="jobPostingApplication_personalInfo_email" required>
            <label for="jobPostingApplication_personalInfo_firstName">First Name</label>
            <input id="jobPostingApplication_personalInfo_firstName" required>
            <label for="jobPostingApplication_personalInfo_middleName">Middle Name</label>
            <input id="jobPostingApplication_personalInfo_middleName">
            <label for="jobPostingApplication_personalInfo_lastName">Last Name</label>
            <input id="jobPostingApplication_personalInfo_lastName" required>
          </form>
          <form id="workHistory-0"><label>Position Title<input id="work-title"></label></form>
          <form id="educationHistory-0"><label>School<input id="school-name"></label></form>
        </div>
      </div>
      <div class="ant-affix"><button type="button" test-id="application-next-step">Next</button></div>
    </div>
  </section>
  <button type="button" test-id="application-next-step">Unrelated Next</button>`;

const setup = (t, html = candidate) =>
  adapterPage(t, {
    site: "dayforce",
    html,
    url: "https://jobs.dayforcehcm.com/en-US/fixture/candidateportal/jobs/1/apply/manualApplication",
  });

test("Dayforce scopes all three forms, uploads and the outside footer to one application", async (t) => {
  const h = await setup(t),
    config = h.w.JobsPlatformConfig,
    root = config.root(h.doc, "dayforce");
  assert.equal(
    root,
    h.doc.querySelector('[test-id="manual-application-dayforce-jobs"]'),
  );
  const reader = h.w.JobsControlFields.create(h.doc, () => root),
    ids = Array.from(reader.scan(), (row) => row.node.id);
  for (const id of [
    "jobPostingApplication_personalInfo_email",
    "work-title",
    "school-name",
  ])
    assert(ids.includes(id), id);
  assert(!ids.includes("login-email"));
  assert(root.contains(h.doc.querySelector('input[type="file"]')));
  const next = config.navigation(h.doc, "dayforce", "next");
  assert.equal(next, root.querySelector('[test-id="application-next-step"]'));
  assert(!h.doc.querySelector("#jobPostingApplication").contains(next));
});

test("Dayforce questionnaire and review stay scoped while ambiguous or missing applications fail closed", async (t) => {
  const h = await setup(t),
    config = h.w.JobsPlatformConfig,
    root = config.root(h.doc, "dayforce");
  assert(root);
  root.querySelector("#jobPostingApplication").innerHTML =
    '<div test-id="application-step-questionnaire"><form><label>Question<input id="question"></label></form></div>';
  assert.equal(config.root(h.doc, "dayforce"), root);
  assert.equal(
    config.navigation(h.doc, "dayforce", "next"),
    root.querySelector("button"),
  );
  const next = root.querySelector("button");
  next.setAttribute("test-id", "application-submit");
  assert.equal(config.navigation(h.doc, "dayforce", "next"), null);
  assert.equal(config.navigation(h.doc, "dayforce", "submit"), next);
  next.disabled = true;
  assert.equal(config.navigation(h.doc, "dayforce", "submit"), null);
  next.disabled = false;
  const duplicate = root.cloneNode(true);
  h.doc.body.append(duplicate);
  assert.equal(config.root(h.doc, "dayforce"), null);
  assert.equal(config.navigation(h.doc, "dayforce", "submit"), null);
  duplicate.hidden = true;
  assert.equal(config.root(h.doc, "dayforce"), root);
  root.remove();
  assert.equal(config.root(h.doc, "dayforce"), null);
  assert.equal(config.navigation(h.doc, "dayforce", "next"), null);
});

test("Dayforce reads requiredness from labelled Ant Select fields and compact inputs", async (t) => {
  const combo = (id, label = "", selection = "") => `
    <div class="ant-select">
      <input id="${id}" type="search" role="combobox" aria-controls="${id}-list" ${label ? `aria-label="${label}"` : ""}>
      ${selection ? `<span class="ant-select-selection-item">${selection}</span>` : ""}
    </div>`;
  const row = (id, title, control, required = false) => `
    <div class="ant-form-item">
      <div class="ant-form-item-label"><label for="${id}" class="${required ? "ant-form-item-required" : ""}">${title}</label></div>
      <div class="ant-form-item-control">${control}</div>
    </div>`;
  const phone = (id, title, selection) =>
    row(
      id,
      title,
      `<div class="ant-space-compact">
      ${combo(`${id}-code`, "Country dialing code", selection)}
      <input id="${id}">
    </div>`,
      !!selection,
    );
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs">
    ${row("prefix", "Prefix", combo("prefix"))}
    ${row("suffix", "Suffix", combo("suffix"))}
    ${phone("other", "Other Phone", "")}
    ${phone("mobile", "Mobile Phone", "+1")}
    ${row("unrelated", "Unrelated", `<input id="unrelated" value="filled">${combo("unlabelled", "Other select")}`, true)}
  </section>`,
  );
  const root = h.w.JobsPlatformConfig.root(h.doc, "dayforce");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const completion = (id) =>
    reader.scan().find((field) => field.node.id === id).public.completion;
  for (const id of ["prefix", "suffix", "other-code"])
    assert.equal(completion(id), "optional-empty", id);
  assert.equal(completion("mobile-code"), "filled");
  assert.equal(completion("unlabelled"), "unknown-requiredness");
  h.doc.querySelector("#mobile-code + span").remove();
  assert.equal(completion("mobile-code"), "required-empty");
});

const privacyModal = `
  <div role="dialog" aria-modal="true" aria-labelledby="privacy-title">
    <h2 id="privacy-title">Applicant Privacy Policy</h2>
    <form id="privacy-form">
      <label><input type="checkbox">I agree to the Privacy Statement</label>
      <button test-id="client-privacy-policy-modal-save-button" type="submit">Save</button>
    </form>
  </div>`;

test("Dayforce identifies a portaled privacy dialog outside the field scan and stops navigation", async (t) => {
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs">
    <label>Email<input type="email" required value="applicant@example.test"></label>
    <button type="button" test-id="application-next-step">Next</button>
  </section>${privacyModal}`,
  );
  const root = h.w.JobsPlatformConfig.root(h.doc, "dayforce");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const next = root.querySelector("button");
  let clicks = 0;
  next.onclick = () => clicks++;
  assert.equal(reader.scan().length, 1);
  assert.equal(
    reader.state({ next: true }).dialog.title,
    "Applicant Privacy Policy",
  );
  const advanced = await h.w.JobsAutomatic.advance({
    root,
    profile,
    action: "next",
    target: next,
    setMessage: (phase) => h.phases.push(phase),
  });
  assert.equal(advanced, false);
  assert.equal(h.phases.at(-1), "application-dialog");
  assert.equal(clicks, 0);
  assert.equal(h.doc.querySelector('[type="checkbox"]').checked, false);
  h.doc.querySelector('[role="dialog"]').hidden = true;
  assert.equal(reader.state({ next: true }).ready, true);
});

test("Dayforce review names a new privacy dialog and lets the person save it while keeping the review", async (t) => {
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs">
    <label>Email<input type="email" required value="applicant@example.test"></label>
    <button type="button" test-id="application-next-step">Next</button>
  </section>`,
  );
  const root = h.w.JobsPlatformConfig.root(h.doc, "dayforce");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const shown = [];
  const presenter = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...presenter,
    show(data, action, allow) {
      shown.push(data);
      presenter.show(data, action, allow);
    },
  };
  const review = h.w.JobsAIReview;
  review.summary(root, reader, []);
  let confirmations = 0;
  review.ready(async (_nodes, release) => {
    confirmations++;
    release();
    return true;
  }, "next");
  const id = shown.at(-1).id;
  h.doc.body.insertAdjacentHTML("beforeend", privacyModal);
  await h.w.JobsDOMWait.until(() => shown.at(-1)?.blockers.length, {
    timeout: 400,
  });
  assert.equal(shown.at(-1).blockers[0].question, "Applicant Privacy Policy");
  assert.equal(shown.at(-1).blockers[0].reason, "application-dialog");
  assert.equal(shown.at(-1).canConfirm, false);
  assert.equal(review.remoteState(root).ready, false);
  assert.equal(await review.confirm(), false);
  const dialog = h.doc.querySelector('[role="dialog"]');
  const save = h.doc.querySelector("#privacy-form button");
  let saves = 0;
  h.doc.querySelector("#privacy-form").onsubmit = (event) => {
    event.preventDefault();
    saves++;
    dialog.remove();
  };
  dialog.querySelector("input").click();
  save.click();
  assert.equal(saves, 1);
  await h.w.JobsDOMWait.until(() => shown.at(-1)?.canConfirm, { timeout: 400 });
  assert.equal(shown.at(-1).id, id);
  assert.equal(shown.at(-1).blockers.length, 0);
  assert.equal(shown.at(-1).canConfirm, true);
  assert.equal(await review.confirm(), true);
  assert.equal(confirmations, 1);
});

for (const middleName of [undefined, "", "Middle"]) {
  test(`Dayforce begins filling the multi-form page and uses only its actual middle name (${String(middleName)})`, async (t) => {
    const h = await setup(t),
      current = {
        ...profile,
        nameData: {
          ...profile.nameData,
          middleName,
          preferredName: true,
          preferredFirstName: "Preferred",
        },
      },
      root = h.w.JobsPlatformConfig.root(h.doc, "dayforce");
    await h.fill((w) => w.dayforceFillPersonalInformation(current), {
      root,
      current,
    });
    assert.equal(
      h.value("#jobPostingApplication_personalInfo_email"),
      current.contactData.email,
    );
    assert.equal(
      h.value("#jobPostingApplication_personalInfo_firstName"),
      current.nameData.firstName,
    );
    assert.equal(
      h.value("#jobPostingApplication_personalInfo_lastName"),
      current.nameData.lastName,
    );
    assert.equal(
      h.value("#jobPostingApplication_personalInfo_middleName"),
      middleName || "",
    );
    assert.equal(h.value("#login-email"), "");
    assert.equal(
      h.notes.filter((note) => note.type === "auto_step_started").length,
      1,
    );
    assert(!h.notes.some((note) => note.type === "auto_blocked"));
  });
}

test("Dayforce leaves an unknown required middle name unresolved and preserves a manual answer", async (t) => {
  for (const manual of ["", "Owner entry"]) {
    const h = await setup(t),
      node = h.doc.querySelector(
        "#jobPostingApplication_personalInfo_middleName",
      );
    node.required = true;
    node.value = manual;
    await h.fill((w) => w.dayforceFillPersonalInformation(profile), {
      root: h.w.JobsPlatformConfig.root(h.doc, "dayforce"),
    });
    assert.equal(node.value, manual);
    if (!manual)
      assert(
        h.requests.some((request) =>
          request.fields.some((field) => field.question === "Middle Name"),
        ),
      );
  }
});

test("Dayforce keeps saved history entries separate from the next editor", async (t) => {
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs">
    <button type="button" test-id="add-workhistory-record">Add Employment History</button>
    <div id="records"></div></section>`,
  );
  const current = {
    ...profile,
    educationData: [],
    jobData: [
      {
        jobTitle: "Engineer",
        company: "First Example",
        location: "Seattle, WA",
        description: "First duties",
        startDate: "2025-05",
        endDate: "2025-08",
      },
      {
        jobTitle: "Engineer",
        company: "Second Example",
        location: "Toronto, ON",
        description: "Second duties",
        startDate: "2024-05",
        endDate: "2024-08",
      },
    ],
  };
  const saved = [];
  h.doc.querySelector("button").onclick = () => {
    const index = h.doc.querySelectorAll("form").length;
    const form = h.doc.createElement("form");
    form.id = `workHistory-${index}`;
    form.setAttribute("test-id", "workhistory-record");
    form.innerHTML =
      [
        ["title", "Position Title"],
        ["companyName", "Employer Name"],
        ["description", "Duties and Responsibilities"],
      ]
        .map(
          ([name, label]) =>
            `<label>${label}<input id="jobPostingApplication_workHistory_${index}_${name}" required></label>`,
        )
        .join("") +
      `<label>Start Date<input type="date" id="jobPostingApplication_workHistory_${index}_effectiveStart"></label>
       <label>End Date<input type="date" id="jobPostingApplication_workHistory_${index}_effectiveEnd"></label>
       <label>Country<select id="jobPostingApplication_workHistory_${index}_countryCode"><option value=""></option><option value="US">United States of America</option><option value="CA">Canada</option></select></label>
       <label>State/Province<select disabled id="jobPostingApplication_workHistory_${index}_stateCode"><option value=""></option></select></label>
       <label>City<input id="jobPostingApplication_workHistory_${index}_city"></label>
       <button type="button" test-id="workHistory-update-button">Update</button>`;
    const country = form.querySelector("select");
    country.addEventListener("change", () =>
      h.w.setTimeout(() => {
        const state = form.querySelector("select[disabled]");
        if (!state) return;
        state.innerHTML +=
          country.value === "US"
            ? '<option value="WA">Washington</option>'
            : '<option value="ON">Ontario</option>';
        state.disabled = false;
      }, 30),
    );
    form.querySelector("button").onclick = () => {
      const values = [...form.querySelectorAll("input[required]")].map(
        (n) => n.value,
      );
      if (values.some((v) => !v)) return;
      const expected =
        index === 0
          ? ["2025-05-12", "2025-08-11"]
          : ["2024-05-13", "2024-08-12"];
      assert.deepEqual(
        [...form.querySelectorAll("input[type=date]")].map(
          (date) => date.value,
        ),
        expected,
      );
      assert.deepEqual(
        [...form.querySelectorAll("select")].map((n) => n.value),
        index === 0 ? ["US", "WA"] : ["CA", "ON"],
      );
      assert.equal(
        form.querySelector(`[id$="_city"]`).value,
        index === 0 ? "Seattle" : "Toronto",
      );
      saved.push(values);
      form.replaceChildren(h.doc.createTextNode("Saved record"));
    };
    h.doc.querySelector("#records").prepend(form);
  };
  await h.fill((w, live) => w.dayforceFillApplication(current, live), {
    root: h.doc.querySelector("section"),
    current,
  });
  assert.deepEqual(saved, [
    ["Engineer", "First Example", "First duties"],
    ["Engineer", "Second Example", "Second duties"],
  ]);
  assert(!h.notes.some((n) => n.type === "auto_duplicate_decider"));
});

test("Dayforce history fields cannot borrow personal address or expected salary answers", async (t) => {
  const h = await adapterPage(t, {
    site: "dayforce",
    url: "https://jobs.dayforcehcm.com/example/apply/manualApplication",
    saved: [{ question: "Address Line 1", response: "Saved personal address" }],
    html: `<section test-id="manual-application-dayforce-jobs">
      <form id="personalInfo"><label>Address Line 1<input id="personal-address"></label></form>
      <form id="workHistory-1" test-id="workhistory-record">
        <label>Address Line 1<input id="employer-address"></label>
        <label>City<input id="employer-city"></label>
        <label>Salary<input id="past-salary"></label>
        <label>Country<select id="employer-country"><option value=""></option><option>United States</option></select></label>
      </form>
      <form id="educationHistory-0" test-id="educationhistory-record"><label>City<input id="school-city"></label></form>
    </section>`,
  });
  const current = {
    ...profile,
    applicationData: { salaryPreference: "posted_range" },
  };
  await h.fill(() => {}, { root: h.doc.querySelector("section"), current });
  assert.equal(h.value("#personal-address"), profile.addressData.line1);
  for (const id of [
    "employer-address",
    "employer-city",
    "past-salary",
    "employer-country",
    "school-city",
  ])
    assert.equal(h.value("#" + id), "", id);
});

test("Dayforce phone country matches a flag and leading dial code without confusing shared codes", async (t) => {
  const h = await setup(t);
  const options = [
    "🇨🇦 +1 Canada",
    "🇺🇸 +1 United States of America",
    "United States Minor Outlying Islands",
  ];
  const spec = h.w.JobsProfileAnswers.countrySpec("USA");
  assert.equal(h.w.JobsOptionMatch.pick(options, spec)?.label, options[1]);
  assert.equal(h.w.JobsOptionMatch.pick(["🇨🇦 +1 Canada", "+1"], spec), null);
  assert.equal(
    h.w.JobsOptionMatch.pick(["United States (+1)"], spec)?.label,
    "United States (+1)",
  );
});

test("Dayforce Ant Select commits the named country rather than the first shared-code option", async () => {
  const labels = ["🇨🇦 +1 Canada", "🇺🇸 +1 United States of America"];
  const h = menuFixture("dayforce", { labels, nativeBacking: false });
  try {
    assert(
      await h.w.JobsControlFields.chooseSpec(
        h.node,
        h.w.JobsProfileAnswers.countrySpec("USA"),
      ),
    );
    assert.equal(h.w.JobsMenuControls.value(h.node), labels[1]);
    assert.equal(
      h.trace.filter((s) => s === "target:option:click:" + labels[0]).length,
      0,
    );
    assert.equal(
      h.trace.filter((s) => s === "target:option:click:" + labels[1]).length,
      1,
    );
  } finally {
    h.close();
  }
});

test("Dayforce leaves optional home country empty and verifies the bound mobile country's short display", async (t) => {
  const h = await setup(t);
  const form = h.doc.querySelector("#personalInfo");
  const labels = ["🇨🇦 +1 Canada", "🇺🇸 +1 United States of America"];
  for (const kind of ["home", "mobile"]) {
    const box = h.doc.createElement("div");
    box.className = "ant-select";
    box.setAttribute("test-id", `personal-info-${kind}-phone-dropdown`);
    box.innerHTML = `<input id="${kind}-country" role="combobox" aria-label="Country dialing code" aria-required="false" aria-controls="${kind}-countries">`;
    form.append(box);
    const menu = h.doc.createElement("div");
    menu.id = `${kind}-countries`;
    menu.setAttribute("role", "listbox");
    menu.hidden = true;
    h.doc.body.append(menu);
    const input = box.querySelector("input");
    input.addEventListener("click", () => {
      menu.hidden = false;
    });
    for (const label of labels) {
      const option = h.doc.createElement("div");
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.textContent = label;
      option.addEventListener("click", () => {
        for (const row of menu.children)
          row.setAttribute("aria-selected", String(row === option));
        const marker = h.doc.createElement("span");
        marker.className = "ant-select-selection-item";
        marker.textContent = label === labels[1] ? "🇺🇸 +1" : "🇨🇦 +1";
        box.querySelector(".ant-select-selection-item")?.remove();
        box.append(marker);
        input.value = "";
        menu.hidden = true;
      });
      menu.append(option);
    }
  }
  await h.fill((w) => w.dayforceFillPersonalInformation(profile), {
    root: h.w.JobsPlatformConfig.root(h.doc, "dayforce"),
  });
  const home = h.doc.getElementById("home-country");
  assert.equal(h.w.JobsMenuControls.value(home), "");
  assert.equal(h.doc.getElementById("home-countries").hidden, true);
  const mobile = h.doc.getElementById("mobile-country");
  assert.equal(h.w.JobsMenuControls.value(mobile), labels[1]);
  const outcome = h.w.JobsFormPipeline.outcome(mobile);
  assert.equal(outcome.state, "decided");
  assert.equal(outcome.by, "binding");
  assert(
    !h.requests.some((request) =>
      request.fields.some((field) => field.question === "Country dialing code"),
    ),
  );
});

test("Dayforce optional supplementation follows current requiredness and validation", async (t) => {
  const h = await setup(t);
  const node = h.doc.getElementById(
    "jobPostingApplication_personalInfo_middleName",
  );
  const reader = h.w.JobsControlFields.create(h.doc, () =>
    h.w.JobsPlatformConfig.root(h.doc, "dayforce"),
  );
  const field = () => reader.scan().find((row) => row.node === node).public;
  assert.equal(field().required, false);
  assert.equal(field().supplement, false);
  node.required = true;
  assert.equal(field().required, true);
  assert.notEqual(field().supplement, false);
  node.required = false;
  node.setAttribute("aria-invalid", "true");
  assert.equal(field().invalid, true);
  assert.notEqual(field().supplement, false);
});

test("history location resolves each recorded location without personal address fallback", async (t) => {
  const h = await setup(t);
  const read = (entry) =>
    JSON.parse(JSON.stringify(h.w.JobsProfileAnswers.historyLocation(entry)));
  assert.deepEqual(read({ location: "San Jose, CA" }), {
    city: "San Jose",
    state: "CA",
    country: "US",
  });
  assert.deepEqual(read({ location: "Toronto, ON" }), {
    city: "Toronto",
    state: "ON",
    country: "CA",
  });
  assert.deepEqual(read({ location: "London, United Kingdom" }), {
    city: "London",
    country: "United Kingdom",
  });
  assert.deepEqual(read({ location: "Remote" }), {});
  assert.deepEqual(read({}), {});
  assert.deepEqual(
    read({
      location: "Seattle, WA",
      country: "Canada",
      city: "Ottawa",
      state: "ON",
    }),
    { city: "Ottawa", state: "ON", country: "Canada" },
  );
});

test("Dayforce current employment preserves exact start date and leaves end date empty", async (t) => {
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs"><button test-id="add-workhistory-record">Add</button></section>`,
  );
  h.doc.querySelector("button").onclick = () => {
    const form = h.doc.createElement("form");
    form.id = "workHistory-0";
    form.innerHTML =
      '<label>Start Date<input type="date" id="jobPostingApplication_workHistory_0_effectiveStart"></label><label>End Date<input type="date" id="jobPostingApplication_workHistory_0_effectiveEnd"></label><label>Current Job<input type="checkbox" id="jobPostingApplication_workHistory_0_isCurrent"></label>';
    h.doc.querySelector("section").append(form);
  };
  const current = {
    ...profile,
    educationData: [],
    jobData: [
      { startDate: "2025-05-22", endDate: "2025-08", currentlyWorkHere: true },
    ],
  };
  await h.fill((w, live) => w.dayforceFillApplication(current, live), {
    root: h.doc.querySelector("section"),
    current,
  });
  assert.equal(
    h.value("#jobPostingApplication_workHistory_0_effectiveStart"),
    "2025-05-22",
  );
  assert.equal(
    h.value("#jobPostingApplication_workHistory_0_effectiveEnd"),
    "",
  );
  assert.equal(h.doc.querySelector("[type=checkbox]").checked, true);
});
