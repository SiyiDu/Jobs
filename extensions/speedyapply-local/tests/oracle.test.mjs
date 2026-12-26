import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFile } from "node:fs/promises";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { publicJobUrl, publicPageUrl } from "../src/custom/public-job-url.js";
import { JobsJobMatch } from "../src/custom/job-match.js";
const pageSource = await formSource([
  "oracle-controls",
  "source/content/adapters/oracle.js",
  "source/content/shared/oracle-history.js",
  "oracle-records",
]);

test("a history city carries its section and cannot use the applicant's home address", async (t) => {
  const f = fixture(
    t,
    '<section role="region" aria-label="Education">' +
      grid("city", "City") +
      "</section>",
  );

  const row = f.reader.scan()[0];
  const questions = f.w.JobsControlFields.describeQuestions(
    [{ question: "City", node: row.node }],
    { root: f.root },
  );
  assert.equal(questions[0].section, "Education");
  assert.match(questions[0].description, /Section: Education/);
  const result = f.w.JobsAnswerResolver.decide(
    questions[0],
    {
      addressData: { city: "Home City" },
      educationData: [{ school: "Example University" }],
    },
    questions[0],
  );
  assert.equal(result.answer, null);
  assert.equal(result.reason, "server_decision_required");
});
const grid = (name = "country", label = "Country", required = true) =>
  `<div class="input-row input-row--has-picker"><label class="input-row__label ${required ? "input-row__label--required" : ""}" for="${name}-1">${label}</label><div class="cx-select-container"><input class="cx-select-input" role="combobox" name="${name}" id="${name}-1" aria-controls="${name}-1-listbox" aria-expanded="false" aria-invalid="false"></div></div>`;
function fixture(
  t,
  html = grid(),
  url = "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
) {
  const dom = new JSDOM('<main id="main">' + html + "</main>", {
    url,
    runScripts: "outside-only",
  });
  t.after(() => {
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    dom.window.close();
  });
  const w = dom.window,
    doc = w.document;
  w.eval(pageSource);
  w.jobsRegionAliases = (state) =>
    state === "California" ? ["California", "CA"] : [state];

  const reader = w.JobsControlFields.create(
    doc,
    () => doc.querySelector("main"),
    { write: true },
  );
  return { w, doc, reader, root: doc.querySelector("main") };
}
function menu(
  f,
  labels,
  {
    commit = true,
    delay = 0,
    listbox = false,
    input = f.doc.querySelector(".cx-select-input"),
    commitValue = (label) => label,
  } = {},
) {
  const show = () => {
    if (f.doc.getElementById(input.getAttribute("aria-controls"))) return;
    input.setAttribute("aria-expanded", "true");
    const box = f.doc.createElement("div");
    box.id = input.getAttribute("aria-controls");
    box.setAttribute("role", listbox ? "listbox" : "grid");
    box.setAttribute("aria-busy", "false");
    for (const label of labels) {
      const cell = f.doc.createElement("div");
      cell.setAttribute("role", listbox ? "option" : "gridcell");
      cell.textContent = label;
      cell.onclick = () => {
        if (commit) {
          input.value = commitValue(cell.textContent);
          input.closest(".input-row").classList.add("input-row--filled");
          input.setAttribute("aria-expanded", "false");
          box.remove();
        }
      };
      box.append(cell);
    }
    f.root.append(box);
  };
  input.onclick = () => (delay ? setTimeout(show, delay) : show());
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    input.setAttribute("aria-expanded", "false");
    f.doc.getElementById(input.getAttribute("aria-controls"))?.remove();
  });
  return input;
}
test("Oracle waits for the required name row to finish validating before rollback", async (t) => {
  const f = fixture(
    t,
    '<div class="input-row input-row--text input-row--invalid"><label class="input-row__label input-row__label--required" for="preferred">Preferred First Name</label><input name="knownAs" id="preferred" class="input-row__control" aria-invalid="true" aria-required="true"><span class="input-row__validation">This info is required.</span></div>',
  );
  const input = f.doc.querySelector("input");
  const writes = [];
  input.oninput = () => writes.push(input.value);
  input.onblur = () =>
    setTimeout(() => {
      if (!input.value) return;
      input.setAttribute("aria-invalid", "false");
      input.parentElement.classList.replace(
        "input-row--invalid",
        "input-row--filled",
      );
      input.parentElement.querySelector(".input-row__validation").remove();
    }, 60);
  await f.reader.apply(f.reader.field(input), "Taylor");
  assert.equal(f.reader.field(input).public.invalid, false);
  assert.deepEqual(writes, ["Taylor"]);
});

function phoneFixture(t) {
  const f = fixture(
    t,
    `<div class="input-row"><label class="input-row__label input-row__label--required">Phone Number</label>
       <div class="phone-row" role="group">
         <div class="phone-row__prefix"></div>
         <input class="phone-row__input" type="tel" autocomplete="tel-national" aria-required="true">
       </div>
     </div>`,
  );
  const slot = f.root.querySelector(".phone-row__prefix"),
    phone = f.root.querySelector('input[type="tel"]'),
    row = phone.closest(".input-row");
  let selected = false;
  const mountPrefix = () => {
    slot.innerHTML = `<input class="cx-select-input" role="combobox" id="country-codes-test" aria-expanded="false" value="+1">`;
  };
  const selectPrefix = () => {
    selected = true;
    slot.insertAdjacentHTML(
      "beforeend",
      '<button id="country-codes-test-reset-button"></button>',
    );
  };
  const setInvalid = (invalid) => {
    phone.setAttribute("aria-invalid", String(invalid));
    row.classList.toggle("input-row--invalid", invalid);
    row.classList.toggle("input-row--filled", !!phone.value);
  };
  const writes = [];
  phone.addEventListener("input", () => {
    writes.push(selected);
    if (selected)
      phone.value = phone.value.replace(
        /^(\d{3})(\d{3})(\d{4})$/,
        "($1) $2-$3",
      );
    setInvalid(!selected);
  });
  return { ...f, phone, mountPrefix, selectPrefix, setInvalid, writes };
}

test("Oracle closes a leftover prefix grid without picking another country before writing the number", async (t) => {
  const f = phoneFixture(t);
  f.mountPrefix();
  f.selectPrefix();
  const prefix = f.root.querySelector('[role="combobox"]');
  prefix.setAttribute("aria-expanded", "true");
  prefix.setAttribute("aria-controls", "country-grid");
  prefix.insertAdjacentHTML(
    "afterend",
    '<div id="country-grid" role="grid"><button type="button">Another country</button></div>',
  );
  const grid = f.doc.getElementById("country-grid");
  let selections = 0;
  grid.onclick = () => selections++;
  prefix.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    prefix.setAttribute("aria-expanded", "false");
    grid.hidden = true;
  };
  await f.w.oracleFillContact(f.root, {
    contactData: { phoneNumber: "2025550136" },
  });
  assert.equal(selections, 0);
  assert.equal(grid.hidden, true);
  assert.equal(prefix.value, "+1");
  assert.deepEqual(f.writes, [true]);
  assert.equal(f.phone.value, "(202) 555-0136");
  const check = (phoneNumber) =>
    f.w.oracleFillContact(f.root, { contactData: { phoneNumber } });
  assert((await check("2025550136")).includes(f.phone));
  assert(!(await check("2025550137")).includes(f.phone));
  assert(!(await check("+12025550136")).includes(f.phone));
  assert.deepEqual(f.writes, [true], "do not rewrite a restored phone");
});
test("Oracle does not fill a national number when its country picker never commits", async (t) => {
  const f = phoneFixture(t),
    until = f.w.JobsDOMWait.until;
  f.w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 40 });
  f.mountPrefix();
  await f.w.oracleFillContact(f.root, {
    contactData: { phoneNumber: "2025550136" },
  });
  assert.deepEqual(f.writes, []);
  assert.equal(f.reader.field(f.phone).public.filled, false);
  assert.equal(f.reader.state().ready, false);
});
test("Oracle text typed into a closed dropdown is not a committed choice", (t) => {
  const f = fixture(t),
    input = f.doc.querySelector("input");
  f.reader.scan();
  input.value = "United States";
  input.dispatchEvent(new f.w.Event("input", { bubbles: true }));
  input.setAttribute("aria-expanded", "false");
  input.closest(".input-row").classList.add("input-row--filled");
  const row = f.reader.scan()[0];
  assert.equal(row.public.filled, false);
  assert.equal(row.public.commitState, "unconfirmed");
  assert.equal(f.reader.state().ready, false);
});
test("Oracle signature name uses the current Profile and preserves an existing value", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="E-Signature "><div class="input-row"><label class="input-row__label input-row__label--required" for="sign">Full Name</label><input id="sign" name="fullName"></div></div>',
  );
  const field = f.reader.scan()[0].public;
  assert.equal(field.supported, true);
  assert.equal(field.required, true);
  assert.equal(f.reader.state().ready, false);
  await f.w.oracleFillApplication(f.root, {}, () => true);
  assert.equal(f.doc.querySelector("#sign").value, "");
  await f.w.oracleFillApplication(
    f.root,
    { nameData: { firstName: "Alex", middleName: "M", lastName: "Lee" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#sign").value, "Alex M Lee");
  assert.equal(f.reader.state().ready, true);
  await f.w.oracleFillApplication(
    f.root,
    { nameData: { firstName: "Other", lastName: "Profile" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#sign").value, "Alex M Lee");
});
test("Oracle never duplicates existing history or takes over an open editor", async (t) => {
  for (const markup of [
    '<button class="apply-flow-profile-item-tile__edit-item-icon"></button>',
    '<button class="save-btn"></button>',
  ]) {
    const f = fixture(
      t,
      '<div role="region" aria-label="Education ">' +
        markup +
        '<button class="apply-flow-profile-item-tile__new-tile">Add</button></div>',
    );
    f.doc.querySelector(".apply-flow-profile-item-tile__new-tile").onclick =
      () => assert.fail("duplicate history");
    assert.equal(
      (await f.w.oracleFillHistory(
        f.root,
        { educationData: [{ school: "Example" }] },
        () => true,
      )) === true,
      false,
    );
  }
});
test("Oracle Careers keeps its public posting identity across application steps and handles its grid", async (t) => {
  const preview =
    "https://example.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Fixture/jobs/preview/123";
  assert.equal(
    publicJobUrl(preview + "/apply/email?mode=location"),
    preview.replace("/jobs/preview/", "/job/"),
  );
  assert.equal(
    publicPageUrl(preview + "/apply/section/1"),
    preview + "/apply/section/1",
  );
  const posting = "https://careers.oracle.com/en/sites/Fixture/job/123";
  const step = posting + "/apply/section/2";
  assert.equal(publicJobUrl(step + "?token=fixture"), posting);
  assert.equal(publicPageUrl(step + "?token=fixture"), step);
  assert(JobsJobMatch.same(step, posting + "?utm_source=test"));
  assert(!JobsJobMatch.same(step, posting.replace("123", "456")));
  assert(!JobsJobMatch.same(step, posting.replace("Fixture", "Other")));
  const f = fixture(t, grid(), step);
  menu(f, ["Canada", "United States"]);
  await f.reader.apply(f.reader.scan()[0], "United States");
  assert.equal(
    f.w.JobsOracleControls.value(f.doc.querySelector("input")),
    "United States",
  );
});

test("Oracle never returns an unchanged alphabetical list as a search response", async (t) => {
  const f = fixture(t, grid("educationalEstablishment", "School"));
  const input = menu(f, ["Unrelated College"]);
  const until = f.w.JobsDOMWait.until;
  f.w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 80 });
  const result = await f.w.JobsOracleControls.readOptions(input, () => true, {
    answer: "Example",
  });
  assert.equal(result.length, 0);
  assert.equal(input.value, "");
  assert.equal(f.w.JobsOracleControls.value(input), "");
});

test("Oracle searches past a filled School instruction, preserving real choices", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="Education"><label>Major<input name="major" value="Physics"></label>' +
      grid("educationalEstablishment", "School", false) +
      '<button type="button" class="save-btn">Add Education</button></div>',
  );
  const region = f.root.firstElementChild;
  const school = menu(f, ["Another University", "Additional College"], {
    listbox: true,
  });
  school.closest(".input-row").classList.add("input-row--filled");
  school.setAttribute("aria-autocomplete", "list");
  school.placeholder = "Start typing to see suggestions";
  for (const value of [
    "Other",
    "Not listed",
    "Select College",
    "Example University",
  ]) {
    school.value = value;
    assert.equal(f.w.JobsOracleControls.value(school), value);
  }
  for (const prompt of [
    "Please select an option",
    "Enter employer if not listed",
    "Enter school if not listed",
  ]) {
    school.value = prompt;
    assert.equal(f.w.JobsOracleControls.value(school), "");
  }
  const events = [];
  school.oninput = () => {
    events.push("search");
    f.doc.getElementById(
      school.getAttribute("aria-controls"),
    ).firstElementChild.textContent = schoolEntry.school;
  };
  region.querySelector("button").onclick = () => {
    events.push(school.value);
    region.innerHTML = historyCard("Physics", school.value);
  };
  assert.equal(
    await f.w.oracleFillHistory(f.root, { educationData: [schoolEntry] }),
    true,
  );
  assert.deepEqual(events, ["search", schoolEntry.school]);
});

test("Oracle resumes a matching education editor and adds only missing employment records", async (t) => {
  const tile = (a, b) =>
    `<article class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">${a}</div><div class="apply-flow-profile-item-tile__summary-subtitle">${b}</div></div><button class="apply-flow-profile-item-tile__edit-item-icon"></button></article>`;
  const f = fixture(
    t,
    `<div role="region" aria-label="Education"><div class="input-row"><label class="input-row__label" for="major">Major</label><input id="major" name="major" value="Physics"></div><div class="input-row"><label class="input-row__label" for="school">School</label><input id="school" name="educationalEstablishment" value="Example University"></div><button class="save-btn">Save</button></div><div role="region" aria-label="Experience">${tile("Engineer", "Existing Co")}<button class="apply-flow-profile-item-tile__new-tile">Add</button></div>`,
  );
  const calls = [];
  const education = f.root.querySelector('[aria-label="Education"]');
  const experience = f.root.querySelector('[aria-label="Experience"]');
  education.querySelector(".save-btn").onclick = () => {
    calls.push(
      education.querySelector("[name=educationalEstablishment]").value,
    );
    education.innerHTML = tile("Physics", "Example University");
  };
  experience.querySelector(
    "button.apply-flow-profile-item-tile__new-tile",
  ).onclick = () => {
    const form = f.doc.createElement("div");
    form.innerHTML =
      '<label>Employer Name<input name="employerName"></label><label>Job Title<input name="jobTitle"></label><button class="save-btn">Add Experience</button>';
    experience.append(form);
    form.querySelector(".save-btn").onclick = () => {
      const company = form.querySelector("[name=employerName]").value;
      calls.push(company);
      experience.insertAdjacentHTML(
        "afterbegin",
        tile(form.querySelector("[name=jobTitle]").value, company),
      );
      form.remove();
    };
  };
  const profile = {
    educationData: [{ fieldOfStudy: "Physics", school: "Example University" }],
    jobData: [
      { company: "Existing Co", jobTitle: "Engineer" },
      { company: "Missing Co", jobTitle: "Developer" },
    ],
  };
  const stages = [];
  const current = () => true;
  const result = await f.w.JobsFormPipeline.within(
    {
      root: f.root,
      canProceed: current,
      onSection: (name, state) => stages.push([name, state]),
    },
    () => f.w.oracleFillHistory(f.root, profile, current),
  );
  assert.equal(result, true);
  assert.deepEqual(calls, ["Example University", "Missing Co"]);
  assert.deepEqual(stages, [
    ["education", "running"],
    ["education", "checked"],
    ["experience", "running"],
    ["experience", "checked"],
  ]);
  assert.equal(await f.w.oracleFillHistory(f.root, profile, () => true), true);
  assert.equal(calls.length, 2);
});

test("Oracle location multi-select reads committed pills, preserves them and distinguishes optional from required", async (t) => {
  for (const required of [false, true]) {
    const f = fixture(
      t,
      `<div class="input-row"><label for="office" class="input-row__label ${required ? "input-row__label--required" : ""}">Office</label><input class="cx-multi-select-input" id="office" role="combobox" aria-controls="locations" aria-expanded="false"><ul class="cx-multi-select-pill__values"></ul></div>`,
    );

    const input = f.doc.querySelector("input"),
      pills = f.doc.querySelector("ul");
    let clicks = 0;
    input.onclick = () => {
      if (f.doc.getElementById("locations")) return;
      input.setAttribute("aria-expanded", "true");
      const menu = f.doc.createElement("ul");
      menu.id = "locations";
      menu.setAttribute("role", "listbox");
      for (const label of ["North", "South", "West"]) {
        const opt = f.doc.createElement("li");
        opt.setAttribute("role", "option");
        opt.textContent = label;
        menu.append(opt);
        opt.onclick = () => {
          clicks++;
          pills.insertAdjacentHTML(
            "beforeend",
            `<li>${label}<button>Remove</button></li>`,
          );
          menu.remove();
          input.value = "";
          input.setAttribute("aria-expanded", "false");
        };
      }
      f.root.append(menu);
    };
    input.value = "uncommitted search";
    const row = f.reader.field(input);
    assert.equal(row.public.component, "oracle-multi-select");
    assert.equal(row.public.requiredKnown, true);
    assert.equal(row.public.required, required);
    assert.equal(row.public.filled, false);
    assert.equal(f.reader.state().ready, !required);
    await f.reader.apply(row, ["North", "West"]);
    assert.deepEqual(Array.from(f.reader.field(input).raw), ["North", "West"]);
    assert.equal(f.reader.state().ready, true);
    assert.equal(clicks, 2);
    await assert.rejects(f.reader.apply(f.reader.field(input), ["South"]));
    assert.equal(clicks, 2);
    input.setAttribute("aria-invalid", "true");
    assert.equal(f.reader.state().ready, false);
  }
});

test("Oracle education distinguishes projected completion, confirmed graduation and attendance end", async (t) => {
  for (const [entry, expected] of [
    [
      { currentlyAttending: true, endDate: "2035-06" },
      "projectedCompletionDate",
    ],
    [{ graduationDate: "2023-06", endDate: "2023-05" }, "dateAcquired"],
    [{ currentlyAttending: false, endDate: "2023-06" }, null],
  ]) {
    const f = fixture(
      t,
      ["dateAcquired", "projectedCompletionDate"]
        .map(
          (name) =>
            `<div class="input-row"><label for="year-${name}">Year</label><input id="year-${name}" name="${name}"></div>`,
        )
        .join(""),
    );
    await f.w.oracleFillHistoryEntry(f.root, "Education", entry);
    for (const input of f.doc.querySelectorAll("input"))
      assert.equal(
        input.value,
        input.name === expected
          ? (entry.graduationDate || entry.endDate).slice(0, 4)
          : "",
      );
  }
});

test("Oracle inspects a blank invalid job and never adds over an editor that failed to open", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="Work Experience "><article class="apply-flow-profile-item-tile apply-flow-profile-item-tile--invalid"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">Unnamed Job Title</div><div class="apply-flow-profile-item-tile__summary-validation">Fields to fix: 1</div><button class="apply-flow-profile-item-tile__edit-item-icon"></button></div></article><button class="apply-flow-profile-item-tile__new-tile">ADD EXPERIENCE</button></div>',
  );
  const clicks = [];
  f.root.addEventListener("click", (e) => clicks.push(e.target.className));
  f.w.JobsDOMWait.until = async (read) => read();
  const result = await f.w.oracleFillApplication(f.root, {
    jobData: [{ company: "Example Co", jobTitle: "Developer" }],
  });
  assert.equal(result?.hold, "oracle_history_pending");
  assert.deepEqual(clicks, ["apply-flow-profile-item-tile__edit-item-icon"]);
});

test("Oracle leaves a later edit alone if the query changes while results load", async (t) => {
  const f = fixture(t, grid("city", "Local office"));
  const input = menu(f, ["Old"]);
  input.setAttribute("aria-autocomplete", "list");
  input.addEventListener("input", () => {
    if (input.value === "Expected") input.value = "User draft";
  });
  const until = f.w.JobsDOMWait.until;
  f.w.JobsDOMWait.until = (read, opts) => until(read, { ...opts, timeout: 60 });
  const found = await f.w.JobsOracleControls.readOptions(input, () => true, {
    answer: "Expected",
  });
  assert.equal(found.length, 0);
  assert.equal(input.value, "User draft");
});

test("Oracle accepts a sole saved major-only education card without duplicating it", async (t) => {
  const entry = { fieldOfStudy: "Computing", school: "Example College" };
  const tile = (extra = "") =>
    '<div class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">Computing</div>' +
    extra +
    '<button class="apply-flow-profile-item-tile__edit-item-icon"></button></div></div>';
  for (const [cards, educationData, expected] of [
    [tile(), [entry], true],
    [tile(), [{ ...entry, fieldOfStudy: "Music" }], false],
    [tile(), [entry, { ...entry, school: "Other College" }], false],
    [tile() + tile(), [entry], false],
    [
      tile(
        '<span class="apply-flow-profile-item-tile__summary-validation">Error</span>',
      ),
      [entry],
      false,
    ],
    [tile() + '<button class="save-btn">Save</button>', [entry], false],
  ]) {
    const f = fixture(
      t,
      '<div role="region" aria-label="Education History ">' +
        cards +
        '<button class="apply-flow-profile-item-tile__new-tile">ADD EDUCATION</button></div>',
    );
    let clicks = 0;
    f.root.addEventListener("click", () => clicks++);
    assert.equal(
      (await f.w.oracleFillHistory(f.root, { educationData })) === true,
      expected,
    );
    assert.equal(clicks, 0);
  }
});

const newTile = "apply-flow-profile-item-tile__new-tile";
const cardClass = "apply-flow-profile-item-tile";
const historyCard = (title, subtitle = "", invalid = false) =>
  `<article class="${cardClass} ${invalid ? cardClass + "--invalid" : ""}">
    <div class="${cardClass}__summary"><span class="${cardClass}__summary-title">${title}</span>
      <span class="${cardClass}__summary-subtitle">${subtitle}</span>
      ${invalid ? '<span class="' + cardClass + '__summary-validation">Fields to fix: 1</span>' : ""}
    </div><button class="${cardClass}__edit-item-icon">Edit</button></article>`;
const schoolEntry = {
  school: "Example University",
  degree: "Bachelor of Arts",
  fieldOfStudy: "Physics",
  currentlyAttending: true,
  endDate: "2035-05",
};

test("Oracle repairs imported empty tiles in place, then re-reads newly imported records before Add", async (t) => {
  const f = fixture(
    t,
    `<div role="region" aria-label="Education ">${historyCard("Unnamed Major", "", true)}<button class="${newTile}">Add Education</button></div>
    <div role="region" aria-label="Experience ">${historyCard("Unnamed Job Title", "", true)}<button class="${newTile}">Add Experience</button></div>`,
  );
  const profile = {
    educationData: [schoolEntry],
    jobData: [
      { company: "Example", jobTitle: "Engineer" },
      { company: "Another", jobTitle: "Engineer" },
    ],
  };
  const changes = [];
  for (const region of f.root.children) {
    const edu = region.getAttribute("aria-label").trim() === "Education";
    const old = region.querySelector("article");
    region.querySelector("." + newTile).onclick = () =>
      changes.push("unexpected add");
    old.querySelector("button").onclick = () => {
      old.hidden = true;
      old.classList.add(cardClass + "--active");
      const form = f.doc.createElement("div");
      const controls = edu
        ? `<div class="input-row"><label class="input-row__label input-row__label--required">Degree</label>
      <ul role="radiogroup" aria-label="Degree"><li><button role="radio" aria-checked="false">Bachelor's Degree</button></li><li><button role="radio" aria-checked="false">Master's Degree</button></li></ul></div>
      <label>Major<input name="major"></label><label>School<input name="educationalEstablishment"></label>`
        : '<label>Employer Name<input required name="employerName"></label><label>Job Title<input name="jobTitle"></label>';
      form.innerHTML = controls + '<button class="save-btn">Save</button>';
      region.append(form);
      for (const choice of form.querySelectorAll("[role=radio]"))
        choice.onclick = () => choice.setAttribute("aria-checked", "true");
      form.querySelector(".save-btn").onclick = () => {
        const field = (name) =>
          form.querySelector('[name="' + name + '"]').value;
        const title = field(edu ? "major" : "jobTitle"),
          subtitle = field(edu ? "educationalEstablishment" : "employerName");
        changes.push([
          title,
          subtitle,
          form.querySelector("[aria-checked=true]")?.textContent,
        ]);
        form.remove();
        old.outerHTML =
          historyCard(title, subtitle) +
          (edu ? "" : historyCard("Engineer", "Another"));
      };
    };
  }
  assert.equal(
    await f.w.oracleFillHistory(f.root, profile),
    true,
    JSON.stringify(changes),
  );
  assert.equal(await f.w.oracleFillHistory(f.root, profile), true);
  assert.deepEqual(changes, [
    ["Physics", "Example University", "Bachelor's Degree"],
    ["Engineer", "Example", undefined],
  ]);
});

test("Oracle reads hidden degree fallback cards before resuming a partially filled editor", async (t) => {
  for (const count of [0, 1, 2]) {
    const f = fixture(
      t,
      `<div role="region" aria-label="Education">
      <div hidden>${historyCard("Bachelors", schoolEntry.school).repeat(count)}<article class="${cardClass} ${cardClass}--active"></article></div>
      <label>Degree<input name="contentItemId" value="Bachelors"></label>
      <label>Major<input name="major"></label>
      <label>School<input name="educationalEstablishment" value="${schoolEntry.school}"></label>
      <button class="save-btn">Add Education</button></div>`,
    );
    const region = f.root.firstElementChild;
    const major = region.querySelector("[name=major]");
    let saves = 0;
    region.querySelector(".save-btn").onclick = () => {
      saves++;
      region.innerHTML = historyCard(major.value, schoolEntry.school);
    };
    assert.equal(
      (await f.w.oracleFillHistory(f.root, {
        educationData: [schoolEntry],
      })) === true,
      count === 0,
    );
    assert.equal(saves, count ? 0 : 1);
    assert.equal(major.value, count ? "" : "Physics");
  }
});

test("Oracle scopes date ranges to one stint and refuses repeated unidentifiable jobs", (t) => {
  const { w } = fixture(t, "");
  const jobs = ["2024", "2025"].map((y) => ({
    company: "Example",
    jobTitle: "Intern",
    startDate: y + "-05",
    endDate: y + "-08",
  }));
  const plan = (...values) =>
    w.planOracleRecords(
      "Experience",
      jobs,
      values.map((v) =>
        w.oracleCard("Experience", "Intern", "Example" + v, false),
      ),
    );
  assert.equal(plan("\n05/2025 - 08/2025").entry, jobs[0]);
  assert.equal(plan(" 05/2025 - 08/2025", " 5/2024 - 8/2024").kind, "done");
  assert.equal(plan("").kind, "review");
  assert.equal(plan(" 05/2025 - 10/2025").kind, "review");
  assert.equal(plan(" 05/2025 - 08/2025", " 5/2025 - 8/2025").kind, "review");
});

test("Oracle waits through a replaced default grid and commits the later exact major", async (t) => {
  const f = fixture(t, grid("major", "Major", false));
  const input = menu(f, ["Applied Physics"]);
  input.setAttribute("aria-autocomplete", "list");
  input.addEventListener("input", () => {
    if (!input.value) return;
    const list = f.doc.getElementById(input.getAttribute("aria-controls"));
    list.remove();
    input.setAttribute("aria-expanded", "false");
    setTimeout(() => {
      input.setAttribute("aria-expanded", "true");
      list.firstElementChild.textContent = "Physics";
      list.firstElementChild.onclick = () => {
        input.value = "Physics";
        input.closest(".input-row").classList.add("input-row--filled");
        input.setAttribute("aria-expanded", "false");
        list.remove();
      };
      f.root.append(list);
    }, 30);
  });
  assert.equal(
    await f.w.oracleFillHistoryEntry(f.root, "Education", schoolEntry),
    true,
  );
  assert.equal(f.w.JobsOracleControls.value(input), "Physics");
});

test("Oracle waits for a visibly lingering grid after its ARIA link disappears", async (t) => {
  const f = fixture(t);
  const input = menu(f, ["Example"]);
  let popup;
  input.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      popup = f.doc.getElementById(input.getAttribute("aria-controls"));
      input.removeAttribute("aria-controls");
      input.setAttribute("aria-expanded", "false");
      popup.setAttribute("aria-hidden", "true");
      f.w.setTimeout(() => popup.remove(), 20);
    },
    true,
  );
  const options = await f.reader.readOptions(f.reader.scan()[0]);
  assert.equal(popup.isConnected, false);
  assert.equal(options[0]?.label, "Example");
});

test("Oracle chooses the nested label in a search-only skill list and waits for the enabled saved tile", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="Skills"><div class="profile-item-list profile-item-list--disabled"></div>' +
      grid("skills", "Skill") +
      '<button type="button" class="save-btn">Add Skill</button></div>',
  );
  const region = f.root.firstElementChild;
  const input = region.querySelector("input");
  const events = [];
  input.oninput = () => {
    if (!input.value) return;
    events.push(input.value);
    const popup = f.doc.createElement("div");
    popup.id = input.getAttribute("aria-controls");
    popup.setAttribute("role", "status");
    popup.textContent = "1 matches found";
    input.setAttribute("aria-expanded", "true");
    region.append(popup);
    setTimeout(() => {
      popup.setAttribute("role", "listbox");
      popup.innerHTML =
        '<div tabindex="-1" role="option" aria-selected="false" class="cx-select__list-item"><div class="cx-select__list-item-container"><span class="cx-select__list-item--content"><span class="highlight">Java</span><span></span></span></div></div>';
      popup.firstElementChild.onclick = () => {
        events.push("option");
        popup.remove();
        input.setAttribute("aria-expanded", "false");
        setTimeout(
          () => input.closest(".input-row").classList.add("input-row--filled"),
          30,
        );
      };
    }, 30);
  };
  region.querySelector(".save-btn").onclick = () => {
    events.push("save");
    region.innerHTML =
      '<div class="profile-item-list profile-item-list--disabled">' +
      historyCard(input.value) +
      "</div>";
    setTimeout(() => {
      events.push("enabled");
      region.firstElementChild.classList.remove("profile-item-list--disabled");
    }, 40);
  };
  assert.equal(
    await f.w.oracleFillHistory(f.root, { skillsData: ["Java"] }),
    true,
  );
  assert.deepEqual(events, ["Java", "option", "save", "enabled"]);
});

for (const retained of [true, false])
  test(
    "Oracle checks the custom skill after blur before saving a null-row search, retained=" +
      retained,
    async (t) => {
      const f = fixture(
        t,
        '<div role="region" aria-label="Skills Required"><div class="profile-item-list profile-item-list--disabled"></div>' +
          '<div class="input-row input-row--text"><label class="input-row__label input-row__label--required" for="skills-50">Skill</label>' +
          '<div class="cx-single-select-combo-box"><div class="cx-select-container">' +
          '<input name="skills" class="cx-select-input" id="skills-50" role="combobox" aria-autocomplete="list" aria-controls="skills-50-listbox" aria-expanded="false" aria-invalid="false">' +
          '</div></div></div><div class="profile-item-footer"><button type="button" class="save-btn">Add Skill</button></div></div>',
      );
      const region = f.root.firstElementChild;
      const input = region.querySelector("input");
      const events = [];
      input.oninput = () => {
        if (!input.value) return;
        events.push(input.value);
        const popup = f.doc.createElement("div");
        popup.id = input.getAttribute("aria-controls");
        popup.setAttribute("role", "listbox");
        popup.setAttribute("aria-busy", "true");
        popup.className = "cx-select__list";
        input.setAttribute("aria-expanded", "true");
        region.append(popup);
        setTimeout(() => {
          popup.innerHTML =
            '<div role="option" class="cx-select__list-item"><span class="cx-select__list-item--content">null</span></div>';
          popup.firstElementChild.onclick = () => events.push("clicked null");
          popup.setAttribute("aria-busy", "false");
        }, 10);
        input.onblur = () => {
          events.push("blur");
          input.setAttribute("aria-expanded", "false");
          popup.remove();
          if (!retained) {
            input.value = "";
            return;
          }
          input.setAttribute("aria-invalid", "true");
          setTimeout(() => {
            input.setAttribute("aria-invalid", "false");
            input.insertAdjacentHTML(
              "afterend",
              '<button type="button" id="skills-50-reset-button">Remove value</button>',
            );
            events.push("retained");
          }, 20);
        };
      };
      region.querySelector(".save-btn").onclick = () => {
        events.push("save " + input.value);
        region.innerHTML =
          '<div class="profile-item-list profile-item-list--disabled"></div>';
        setTimeout(() => {
          events.push("card");
          region.firstElementChild.classList.remove(
            "profile-item-list--disabled",
          );
          region.firstElementChild.innerHTML = historyCard(input.value);
        }, 10);
      };
      const data = { skillsData: ["JavaScript"] };
      if (!retained) {
        assert.equal(
          (await f.w.oracleFillHistory(f.root, data)).manualReview,
          true,
        );
        assert.deepEqual(events, ["JavaScript", "blur"]);
        assert.equal(f.w.JobsOracleControls.value(input), "");
        return;
      }
      assert.equal(
        await f.w.oracleFillHistory(f.root, data),
        true,
        JSON.stringify(events),
      );
      assert.equal(await f.w.oracleFillHistory(f.root, data), true);
      assert.deepEqual(events, [
        "JavaScript",
        "blur",
        "retained",
        "save JavaScript",
        "card",
      ]);
    },
  );

test("Oracle reports the empty skill response instead of the initial page count", async (t) => {
  const f = fixture(t, grid("skills", "Skill"));
  const input = menu(
    f,
    Array.from({ length: 497 }, (_, i) => "Other " + i),
    { listbox: true },
  );
  input.setAttribute("aria-autocomplete", "list");
  input.oninput = () => {
    if (!input.value) return;
    const list = f.doc.getElementById(input.getAttribute("aria-controls"));
    list.setAttribute("role", "status");
    list.textContent = "No results were found.";
  };
  const counts = [];
  await f.w.JobsOracleControls.chooseFrom(
    input,
    (labels) => {
      counts.push(labels.length);
      return null;
    },
    { query: "TypeScript" },
  );
  assert.equal(counts[0], 497);
  assert.equal(counts.at(-1), 0);
  assert.equal(f.w.JobsOracleControls.dismissedSearch(input)?.kind, "filtered");
});

for (const mode of ["finite", "remote", "timeout"])
  test(`Oracle searches missing skills and verifies saved cards with a ${mode} catalog`, async (t) => {
    const h = await adapterPage(t, {
      site: "oracle",
      url: "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
      html: `<form><div role="region" aria-label="Skills">${historyCard("Python Programming Language")}<button type="button" class="${newTile}">Add More Skills</button></div>
        <label>First Name<input name="firstName" required></label><button type="button" id="next">Next</button></form>`,
      waitCap: 120,
    });
    const f = { ...h, root: h.doc.querySelector("form") };
    const region = f.root.firstElementChild,
      queries = [],
      events = [];
    f.doc.querySelector("#next").onclick = () => events.push(["next"]);
    region.querySelector("." + newTile).onclick = () => {
      // With an unconfirmed editor the site may never enable navigation.
      if (mode === "timeout") f.doc.querySelector("#next").disabled = true;
      const form = f.doc.createElement("div");
      form.innerHTML =
        grid("skills", "Skill") +
        '<button type="button" class="cancel-btn">Cancel</button><button type="button" class="save-btn">Add Skill</button>';
      region.append(form);
      const input = menu(
        f,
        ["Application Development", "Java Programming Language"],
        {
          listbox: mode !== "finite",
        },
      );
      if (mode !== "finite") input.setAttribute("aria-autocomplete", "list");
      input.oninput = () => {
        const term = input.value;
        if (!term) return;
        queries.push(term);
        if (mode === "timeout" && term === "TypeScript") return;
        const box = f.doc.getElementById(input.getAttribute("aria-controls"));
        box.setAttribute("aria-busy", "true");
        f.w.setTimeout(() => {
          const results = {
            JavaScript: [
              "Javascript Programming Language",
              "Javascript Object Notation",
            ],
            React: ["React Native", "React.js"],
            Express: ["Oracle Application Express", "Express.js"],
            Spring: ["Spring MVC", "Spring Development"],
            "C Programming": [
              "C++ Programming Language",
              "C Programming Language",
            ],
            Git: ["Digital Marketing", "Git Version Control"],
            Hive: ["Archive", "Archiving"],
          }[term];
          if (results) {
            results.forEach(
              (label, i) => (box.children[i].textContent = label),
            );
          } else {
            box.setAttribute("role", "status");
            box.textContent = "No results were found.";
          }
          box.setAttribute("aria-busy", "false");
        }, 10);
      };
      form.querySelector(".cancel-btn").onclick = () => {
        events.push([
          "cancel",
          input.value,
          input.getAttribute("aria-expanded"),
        ]);
        form.remove();
      };
      form.querySelector(".save-btn").onclick = () => {
        events.push(["saved", input.value]);
        region.insertAdjacentHTML("afterbegin", historyCard(input.value));
        form.remove();
      };
    };
    const current = {
      ...profile,
      skillsData: [
        "Python",
        "TypeScript",
        "JavaScript",
        "React",
        "Express",
        "Java",
        "Spring Boot",
        "C",
        "Git",
        "Hive",
      ],
    };
    await f.fill((w, live) => w.oracleFillApplication(f.root, current, live), {
      current,
      action: "next",
      selector: "#next",
    });
    if (mode === "finite") {
      assert.deepEqual(queries, []);
      assert.deepEqual(events, [
        ["saved", "Java Programming Language"],
        ["next"],
      ]);
      return;
    }
    assert.deepEqual(queries, [
      "TypeScript",
      "JavaScript",
      "React",
      "Express",
      "Spring Boot",
      "Spring",
      "C Programming",
      "Git",
      "Hive",
    ]);
    assert.deepEqual(
      events,
      [
        ["saved", "Javascript Programming Language"],
        ["saved", "React.js"],
        ["saved", "Express.js"],
        ["saved", "Java Programming Language"],
        ["saved", "Spring Development"],
        ["saved", "C Programming Language"],
        ["saved", "Git Version Control"],
        ["cancel", "", "false"],
        ...(mode === "timeout" ? [] : [["next"]]),
      ],
      f.phases.join(","),
    );
    if (mode === "timeout") assert.ok(f.phases.includes("complete-manually"));
  });

test("Oracle labelled pills commit one answer and refuse to merge separate radio groups", async (t) => {
  const f = fixture(
    t,
    `<div role="radiogroup" aria-label="Choose a session" aria-required="true">
    <label for="a">Morning</label><input type="radio" name="session" id="a" hidden>
    <label for="b">Evening</label><input type="radio" name="session" id="b" hidden>
  </div>`,
  );
  const [row] = f.reader.scan();
  await f.reader.apply(row, "Evening");
  assert.equal(f.doc.querySelector("#b").checked, true);
  assert.equal(f.reader.scan()[0].public.completion, "filled");
  f.root.insertAdjacentHTML(
    "beforeend",
    '<input type="radio" name="session" hidden>',
  );
  assert.equal(f.reader.scan()[0].public.supported, false);
});

test("Oracle reuses a blank Skill editor left open by validation and verifies the saved catalog value", async (t) => {
  const f = fixture(
    t,
    `<div role="region" aria-label="Skills">${grid("skills", "Skill")}<button type="button" class="save-btn">Add Skill</button></div>`,
  );
  const region = f.root.firstElementChild;
  const input = menu(f, ["Other", "Java Programming Language"]);
  let saved;
  region.querySelector(".save-btn").onclick = () => {
    saved = input.value;
    region.innerHTML = historyCard(saved);
  };
  assert.equal(
    await f.w.oracleFillHistory(f.root, { skillsData: ["Java"] }),
    true,
  );
  assert.equal(saved, "Java Programming Language");
});

test("Oracle rechecks a remounted language before filling proficiency and saving", async (t) => {
  const f = fixture(
    t,
    `<div role="region" aria-label="Languages"><button class="${newTile}">Add Language</button></div>`,
  );
  const region = f.root.firstElementChild;
  const levels = ["Reading", "Writing", "Speaking"];
  let saved;
  region.querySelector("button").onclick = () => {
    region.innerHTML =
      grid("contentItemId", "Language") +
      levels.map((name) => grid(name, name, false)).join("") +
      '<button class="save-btn">Add Language</button>';
    const language = menu(f, ["English"], {
      commitValue(label) {
        const row = language.closest(".input-row");
        const replacement = row.cloneNode(true);
        replacement.classList.add("input-row--filled");
        const input = replacement.querySelector("input");
        input.value = label;
        input.setAttribute("aria-expanded", "false");
        row.replaceWith(replacement);
        return label;
      },
    });
    for (const name of levels)
      menu(f, ["Full Professional Proficiency"], {
        input: region.querySelector(`input[name="${name}"]`),
      });
    region.querySelector(".save-btn").onclick = () => {
      saved = [...region.querySelectorAll("input")].map((node) => node.value);
      region.innerHTML = historyCard(saved[0]);
    };
  };
  const proficiency = "Full Professional Proficiency";
  const result = await f.w.oracleFillHistory(f.root, {
    languageData: [{ language: "English", proficiency }],
  });
  assert.deepEqual(saved, ["English", proficiency, proficiency, proficiency]);
  assert.equal(result, true);
});

test("Oracle saves independent work while School and Skill wait for one review before Next", async (t) => {
  const h = await adapterPage(t, {
    site: "oracle",
    url: "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
    html:
      '<form><div role="region" aria-label="Education"><button type="button" class="' +
      newTile +
      '">Add Education</button></div>' +
      '<div role="region" aria-label="Experience"><button type="button" class="' +
      newTile +
      '">Add Experience</button></div>' +
      '<div role="region" aria-label="Skills"><button type="button" class="' +
      newTile +
      '">Add Skill</button></div>' +
      '<label>First Name<input name="firstName" required></label><button type="button" id="next">Next</button></form>',
  });
  const root = h.doc.querySelector("form"),
    [education, work, region] = root.children;
  const current = {
    ...profile,
    educationData: [schoolEntry],
    jobData: [{ company: "Example", jobTitle: "Engineer" }],
    skillsData: ["React"],
  };
  const events = [];
  const options = ["Another University", "Another College"];
  education.firstElementChild.onclick = () => {
    education.innerHTML =
      '<label>Major<input name="major"></label>' +
      grid("educationalEstablishment", "School", false) +
      '<button type="button" class="save-btn">Add Education</button>';
    const school = menu({ ...h, root }, options);
    school.setAttribute("aria-autocomplete", "none");
    education.querySelector("button").onclick = () => {
      events.push(school.value);
      education.innerHTML = historyCard("Physics", school.value);
    };
  };
  work.firstElementChild.onclick = () => {
    work.innerHTML =
      '<label>Employer<input name="employerName"></label><label>Job Title<input name="jobTitle"></label><button type="button" class="save-btn">Save</button>';
    work.querySelector("button").onclick = () => {
      events.push(h.value("[name=employerName]"));
      work.innerHTML = historyCard(h.value("[name=jobTitle]"), "Example");
    };
  };
  region.firstElementChild.onclick = () => {
    region.innerHTML =
      grid("skills", "Skill") +
      '<button type="button" class="save-btn">Add Skill</button>';
    const input = menu({ ...h, root }, ["Application Development", "Design"], {
      input: region.querySelector("input"),
    });
    region.querySelector(".save-btn").onclick = () => {
      events.push(input.value);
      region.innerHTML = historyCard(input.value);
    };
  };
  root.querySelector("#next").onclick = () => events.push("next");
  await h.fill((w, live) => w.oracleFillApplication(root, current, live), {
    current,
    action: "next",
    selector: "#next",
  });
  assert.equal(h.requests.length, 0);
  assert.deepEqual(events, ["Example"]);
  const review = h.w.JobsAIReview;
  const state = review.remoteState(root);
  assert.equal(state?.items.length, 2, h.phases.join(","));
  options.push(schoolEntry.school);
  const first = state.items[0];
  const schoolAnswer = await review.remoteAnswer(
    root,
    state.id,
    first.itemId,
    { version: first.version, value: schoolEntry.school },
    () => true,
  );
  assert.equal(schoolAnswer.ok, true, schoolAnswer.error);
  const item = review.remoteState(root).items[1];
  const result = await review.remoteAnswer(
    root,
    state.id,
    item.itemId,
    { version: item.version, value: "Application Development" },
    () => true,
  );
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(events, ["Example"]);
  const ok = await review.remoteConfirm(root, state.id, () => true);
  assert.equal(
    ok,
    true,
    JSON.stringify(
      h.notes.slice(-15).map(({ type, detail }) => [type, detail]),
    ),
  );
  assert.deepEqual(
    events,
    ["Example", schoolEntry.school, "Application Development", "next"],
    h.phases.join(","),
  );
  assert.deepEqual(current.skillsData, ["React"]);
});

test("Oracle keeps the skill editor when a click did not commit or the user took over", async (t) => {
  for (const takeover of [false, true]) {
    const f = fixture(
      t,
      `<div role="region" aria-label="Skills"><button class="${newTile}">Add Skill</button></div>`,
    );
    const region = f.root.firstElementChild;
    const until = f.w.JobsDOMWait.until;
    f.w.JobsDOMWait.until = (read, opts) =>
      until(read, { ...opts, timeout: 80 });
    const clicks = [];
    region.querySelector("button").onclick = () => {
      region.insertAdjacentHTML(
        "beforeend",
        grid("skills", "Skill") +
          '<button class="cancel-btn">Cancel</button><button class="save-btn">Save</button>',
      );
      const input = menu(f, [takeover ? "Other" : "Java"], { commit: false });
      input.setAttribute("aria-autocomplete", "list");
      if (takeover)
        input.oninput = () => {
          input.value = "My draft";
        };
    };
    f.root.addEventListener("click", ({ target }) => {
      if (target.matches(".save-btn,.cancel-btn,[role=gridcell]"))
        clicks.push(target.textContent);
    });
    const result = await f.w.oracleFillHistory(f.root, {
      skillsData: ["Java"],
    });
    assert.equal(result.historySection, "Skills");
    assert.deepEqual(clicks, takeover ? [] : ["Java"]);
    assert.equal(
      region.querySelector("input").value,
      takeover ? "My draft" : "",
    );
  }
});

test("Oracle never writes a home city or a guessed employer in an unidentified open job", async (t) => {
  const f = fixture(
    t,
    `<div role="region" aria-label="Experience"><label>City<input name="city"></label><label>Job Title<input name="jobTitle" value="Engineer"></label><label>Employer Name<input name="employerName"></label><button class="save-btn">Save</button></div>
  <div role="region" aria-label="Address"><label>City<input name="city"></label></div>`,
  );
  const result = await f.w.oracleFillApplication(f.root, {
    jobData: [{ company: "Example", jobTitle: "Engineer" }],
    addressData: { city: "Home City" },
  });
  assert.equal(result.historySection, "Experience");
  assert.equal(
    result.canSupplement(f.doc.querySelector("[name=employerName]"), {
      required: true,
    }),
    false,
  );
  assert.deepEqual(
    [...f.doc.querySelectorAll("input")].map((node) => node.value),
    ["", "Engineer", "", "Home City"],
  );
});

test("Oracle does not confirm a collapsed invalid save or click Add twice", async (t) => {
  const f = fixture(
    t,
    `<div role="region" aria-label="Education"><button class="${newTile}">Add Education</button></div>`,
  );
  const region = f.root.firstElementChild;
  const clicks = [];
  f.w.JobsDOMWait.until = async (read) => read();
  region.querySelector("button").onclick = () => {
    clicks.push("open");
    region.insertAdjacentHTML(
      "beforeend",
      '<div><label>School<input name="educationalEstablishment"></label><label>Major<input name="major"></label><button class="save-btn">Add Education</button></div>',
    );
    const save = region.querySelector(".save-btn");
    save.onclick = () => {
      clicks.push("save");
      save.parentElement.outerHTML = historyCard(
        "Physics",
        schoolEntry.school,
        true,
      );
    };
  };
  const result = await f.w.oracleFillHistory(f.root, {
    educationData: [schoolEntry],
  });
  assert.deepEqual(clicks, ["open", "save"]);
  assert.equal(result.historySection, "Education");
  assert.equal(result.manualReview, true);
});

test("Oracle replays the two-column timeline, inline replacement and delayed restoration", async (t) => {
  const f = fixture(
    t,
    await readFile(
      new URL("./fixtures/oracle-timeline.html", import.meta.url),
      "utf8",
    ),
  );
  const region = f.root.querySelector("[role=region]");
  const list = region.querySelector("beautiful-timeline");
  Object.defineProperty(f.doc, "hidden", { value: false });
  const buttons = list.previousElementSibling;
  const clone = (id) =>
    f.doc.getElementById(id).content.firstElementChild.cloneNode(true);
  const actions = [];
  const data = {
    jobData: [
      {
        jobTitle: "Intern",
        company: "One",
        startDate: "2031-05",
        endDate: "2031-08",
      },
      {
        jobTitle: "Intern",
        company: "Two",
        description: "Completed a project.",
        startDate: "2030-05",
        endDate: "2030-08",
      },
    ],
    educationData: [
      {
        ...schoolEntry,
        degree: "Bachelor's Degree",
        startDate: "2030-08",
        endDate: "2035-05",
        currentlyAttending: true,
      },
    ],
  };
  const card = (title, subtitle, dates) => {
    const item = clone("card");
    item.querySelector(".beautiful-timeline-item__title").textContent = title;
    const detail = item.querySelector(".beautiful-timeline-item__subtitle");
    if (subtitle) detail.textContent = subtitle;
    else detail.remove();
    item.querySelector(".oj-helper-hidden-accessible").textContent = dates;
    return item;
  };
  const left = list.querySelector(".beautiful-timeline__column--left");
  const right = list.querySelector(".beautiful-timeline__column--right");
  assert.equal(f.reader.state().ready, false);
  // An imported row appears after the initially empty ruler. The two
  // identical job titles can only be distinguished by the hidden period.
  setTimeout(
    () => left.append(card("Intern", "", "From May 2031 to August 2031")),
    30,
  );
  const openEditor = (button, editing = false) => {
    const work = button.id.includes("experience");
    actions.push(editing ? "edit-education" : button.id);
    const editor = clone("editor");
    const fields = editor.querySelector("timeline-form-builder");
    fields.append(
      f.doc.getElementById(work ? "work" : "education").content.cloneNode(true),
    );
    for (const name of ["startDate", "endDate"]) {
      const pair = clone("date-pair");
      pair.querySelector("label").textContent =
        name === "startDate" ? "Start Date" : "End Date";
      for (const part of pair.querySelectorAll("input")) {
        part.id = part.getAttribute("aria-label").toLowerCase() + "-" + name;
        part.name = name;
        part.setAttribute("aria-controls", part.id + "-listbox");
      }
      fields.append(pair);
    }
    buttons.hidden = true;
    list.replaceWith(editor);
    for (const input of fields.querySelectorAll("[role=combobox]")) {
      const labels =
        input.name === "contentItemId"
          ? ["Bachelor's Degree"]
          : input.id.startsWith("month")
            ? ["May", "August"]
            : ["2030", "2031", "2035"];
      menu(f, labels, { listbox: true, input });
    }
    const save = editor.querySelector(".save-btn");
    save.textContent = button.textContent;
    save.onclick = (event) => {
      event.preventDefault();
      const value = (name) => fields.querySelector("[name=" + name + "]").value;
      const date = (name) =>
        ["month", "year"]
          .map((k) => fields.querySelector("#" + k + "-" + name).value)
          .join(" ");
      const title = value(work ? "jobTitle" : "major");
      const subtitle = work ? "" : value("educationalEstablishment");
      if (work) {
        assert.equal(value("achievements"), data.jobData[1].description);
        assert.equal(fields.querySelector("textarea:not([name])").value, "");
      }
      actions.push(work ? value("employerName") : subtitle);
      const item = card(
        title,
        subtitle,
        "From " + date("startDate") + " to " + date("endDate"),
      );
      const existing = [...left.children];
      left.replaceChildren();
      editor.replaceWith(list);
      buttons.hidden = false;
      setTimeout(() => (work ? left : right).append(item), 10);
      setTimeout(() => left.prepend(...existing), 40);
    };
  };
  for (const button of buttons.querySelectorAll("button"))
    button.onclick = () => openEditor(button);
  const result = await f.w.oracleFillHistory(f.root, data);
  assert.equal(
    result,
    true,
    JSON.stringify([
      actions,
      left.textContent,
      right.textContent,
      result?.historySection,
    ]),
  );
  assert.equal(f.reader.state().ready, true);
  assert.equal(await f.w.oracleFillHistory(f.root, data), true);
  assert.deepEqual(actions, [
    "timeline-add-experience-button",
    "Two",
    "timeline-add-education-button",
    schoolEntry.school,
  ]);
  assert.equal(left.children.length, 2);
  assert.equal(right.children.length, 1);
  assert.equal(
    right.querySelector(".oj-helper-hidden-accessible").textContent,
    "From August 2030 to May 2035",
  );
  // Fortinet can restore a real school with its major and no dates. Its
  // accessible placeholder is explicit, unlike a partly mounted card.
  const school = right.querySelector(".beautiful-timeline-item");
  const period = school.querySelector(".oj-helper-hidden-accessible");
  period.textContent = "From No date provided to No date provided";
  const schoolName = school.querySelector(".beautiful-timeline-item__subtitle");
  schoolName.textContent = "";
  assert.equal((await f.w.oracleFillHistory(f.root, data)).manualReview, true);
  assert.equal(
    actions.length,
    4,
    "a major alone cannot authorize a date repair",
  );
  schoolName.textContent = schoolEntry.school;
  school.onclick = () => {
    const edit = f.doc.createElement("button");
    edit.type = "button";
    edit.className = "beautiful-timeline-item__edit-icon";
    edit.setAttribute("aria-label", "Edit");
    school.append(edit);
    edit.onclick = (event) => {
      event.stopPropagation();
      openEditor(buttons.querySelector("#timeline-add-education-button"), true);
      const editor = region.querySelector("timeline-form-inline");
      const schoolInput = editor.querySelector(
        "[name=educationalEstablishment]",
      );
      schoolInput.value = schoolEntry.school;
      editor.querySelector("[name=major]").value = schoolEntry.fieldOfStudy;
      right.replaceChildren();
    };
  };
  assert.equal(await f.w.oracleFillHistory(f.root, data), true);
  assert.deepEqual(actions.slice(4), ["edit-education", schoolEntry.school]);
  assert.equal(left.children.length, 2);
  assert.equal(right.children.length, 1);
  assert.equal(
    right.querySelector(".oj-helper-hidden-accessible").textContent,
    "From August 2030 to May 2035",
  );
  assert.equal(await f.w.oracleFillHistory(f.root, data), true);
  left.querySelector(".oj-helper-hidden-accessible").textContent = "Unknown";
  assert.equal(f.reader.state().ready, false);
  assert.equal((await f.w.oracleFillHistory(f.root, data)).manualReview, true);
  assert.equal(actions.length, 6);
});
