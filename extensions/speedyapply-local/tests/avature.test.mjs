import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { format, parse } from "date-fns";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { readTestModule } from "./helpers/module-source.mjs";
import { receiptSite, receiptPosting } from "../src/custom/receipt-sites.js";
const sources = await readCustomModules([
  "control-fields",
  "form-pipeline",
  "menu-controls",
  "aria-controls",
  "rich-text-controls",
  "select2-multiple-controls",
  "operation-context",
]);
const profileFormat = await readTestModule(
  "source/content/shared/profile-format.js",
);
const selectState = await readTestModule("src/custom/select-state.js");
const adapter = await readTestModule("source/content/adapters/avature.js");
const field = (label, control) =>
  `<div class="fieldSpec"><label class="WizardFieldLabel">${label}</label>${control}</div>`;
const native = (label, type = "text") =>
  field(label, `<input class="WizardFieldInput" type="${type}" required>`);
const rich = (id = "summary", title = "Responsibilities *") =>
  `<div class="fieldSpec"><label class="WizardFieldLabel" for="${id}">${title}</label><textarea id="${id}" class="WizardFieldInput" aria-required="true" style="display:none"></textarea><div class="tox-tinymce"><div class="tox-edit-area"><iframe></iframe></div></div></div>`;
const multi = `<div class="fieldSpec"><label class="WizardFieldLabel" for="communication">Preferred method of communication</label><select id="communication" class="select2-hidden-accessible" aria-hidden="true" multiple></select><span class="select2-container"><span class="select2-selection--multiple" role="combobox" aria-expanded="false" aria-required="true"><ul class="select2-selection__rendered"><li><input class="select2-search__field" type="search"></li></ul></span></span></div>`;
function fixture(t, html) {
  const dom = new JSDOM(`<form class="tpt_wizard">${html}</form>`, {
    url: "https://careers.mantech.com/en_US/careers/Register?jobId=67115",
    runScripts: "outside-only",
  });
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector("form");
  w.eval(selectState);
  w.JobsSelectState.observe(doc, { fromStart: true });
  for (const code of sources) w.eval(code);
  w.format = format;
  w.parse = parse;
  w.eval(profileFormat);
  w.eval(adapter);
  const wait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    wait(read, { ...options, timeout: 100, interval: 5 });
  for (const frame of root.querySelectorAll("iframe"))
    frame.contentDocument.body.setAttribute("contenteditable", "true");
  t.after(() => w.close());
  return {
    w,
    doc,
    root,
    reader: w.JobsControlFields.create(doc, () => root, { write: true }),
  };
}
function installMenu(f, { commit = true, cancel } = {}) {
  const { doc, w } = f,
    node = doc.querySelector('[role="combobox"]'),
    input = node.querySelector("input"),
    select = doc.querySelector("select");
  const labels = ["Email", "SMS", "Phone"];
  const clicks = [];
  const close = () => {
    doc.getElementById("communication-results")?.remove();
    input.removeAttribute("aria-controls");
    node.setAttribute("aria-expanded", "false");
  };
  const open = () => {
    doc.getElementById("communication-results")?.remove();
    const menu = doc.createElement("ul");
    menu.id = "communication-results";
    menu.className = "select2-results__options";
    menu.setAttribute("role", "tree");
    for (const label of labels.filter(
      (label) =>
        !input.value || label.toLowerCase().includes(input.value.toLowerCase()),
    )) {
      const option = doc.createElement("li");
      option.className = "select2-results__option";
      option.setAttribute("aria-selected", "false");
      option.textContent = label;
      option.addEventListener("mouseup", () => {
        clicks.push(label);
        if (commit) {
          select.append(new w.Option(label, label, true, true));
          select.dispatchEvent(new w.Event("change", { bubbles: true }));
        }
        close();
      });
      menu.append(option);
    }
    doc.body.append(menu);
    input.setAttribute("aria-controls", menu.id);
    node.setAttribute("aria-expanded", "true");
    cancel?.();
  };
  node.addEventListener("keydown", (event) => {
    if (event.which === 13) open();
    if (event.which === 27) close();
  });
  input.addEventListener("input", open);
  return { node, input, select, clicks };
}
test("Avature discovery scopes native fields and ignores template records", (t) => {
  const f = fixture(
    t,
    native("First name") +
      `<fieldset class="Section"><div class="Separator"><legend class="WizardFieldLabel">Work Experience</legend></div><div class="datasetField"><fieldset class="datasetField__row datasetField__row--sample" hidden>${native("Company")}</fieldset><fieldset class="datasetField__row">${native("Company")}${rich()}</fieldset></div></fieldset>`,
  );
  assert.equal(f.w.JobsPlatformConfig.detect(f.doc).id, "avature");
  const rows = f.reader.scan();
  assert.equal(rows.length, 3);
  assert.deepEqual(
    Array.from(rows, (row) => row.public.question),
    ["Responsibilities *", "First name", "Company"],
  );
  assert(
    rows.find((row) => row.public.question === "Responsibilities *").public
      .supported,
  );
  assert.equal(
    f.w.JobsPlatformConfig.navigation(f.doc, "avature", "submit"),
    null,
  );
});
test("TinyMCE has one readable field, writes plain multiline text and preserves existing edits", async (t) => {
  const f = fixture(t, rich()),
    frame = f.doc.querySelector("iframe"),
    body = frame.contentDocument.body;
  const answer = "First <script>literal</script> line\nSecond line";
  assert(await f.w.JobsControlFields.chooseSpec(frame, answer));
  assert.equal(body.querySelectorAll("p").length, 2);
  assert.equal(body.querySelector("script"), null);
  assert.equal(f.reader.scan().length, 1);
  assert.equal(f.reader.scan()[0].public.filled, true);
  assert.equal(
    await f.w.JobsControlFields.chooseSpec(frame, "Replacement"),
    null,
  );
  assert.equal(
    body.firstChild.textContent,
    "First <script>literal</script> line",
  );
  assert.equal(
    await f.w.JobsRichTextControls.chooseFrom(frame, () => "Replacement", {
      replace: true,
      canProceed: () => false,
    }),
    null,
  );
});
test("TinyMCE rejects page-reverted writes and canceled beforeinput", async (t) => {
  const f = fixture(t, rich()),
    frame = f.doc.querySelector("iframe"),
    body = frame.contentDocument.body;
  const prevent = (event) => event.preventDefault();
  body.addEventListener("beforeinput", prevent);
  assert.equal(
    await f.w.JobsRichTextControls.chooseFrom(frame, () => "Answer"),
    null,
  );
  assert.equal(body.textContent, "");
  body.removeEventListener("beforeinput", prevent);
  body.addEventListener("input", () => body.replaceChildren());
  assert.equal(
    await f.w.JobsRichTextControls.chooseFrom(frame, () => "Answer"),
    null,
  );
  assert.equal(f.reader.scan()[0].public.filled, false);
});
test("Select2 multiple scans once, reads the linked async menu and commits all selections", async (t) => {
  const f = fixture(t, multi),
    m = installMenu(f);
  assert.equal(f.reader.scan().length, 1);
  assert.equal(f.reader.scan()[0].public.type, "select-multiple");
  const options = await f.w.JobsSelect2MultipleControls.readOptions(m.node);
  assert.deepEqual(
    Array.from(options, (item) => item.label),
    ["Email", "SMS", "Phone"],
  );
  assert.equal(m.select.selectedOptions.length, 0);
  assert(
    await f.w.JobsControlFields.chooseSpec(
      m.node,
      { tiers: [], selections: [{ tiers: [["Email"]] }, { tiers: [["SMS"]] }] },
      { replace: true },
    ),
  );
  assert.deepEqual(m.clicks, ["Email", "SMS"]);
  assert.deepEqual(Array.from(f.reader.scan()[0].raw), ["Email", "SMS"]);
  assert.equal(f.reader.scan()[0].public.filled, true);
  assert.equal(f.doc.getElementById("communication-results"), null);
  assert.equal(
    await f.w.JobsControlFields.chooseSpec(m.node, {
      tiers: [],
      selections: [{ tiers: [["Phone"]] }],
    }),
    null,
  );
  assert.deepEqual(m.clicks, ["Email", "SMS"]);
});
test("Select2 search text and clicks without a backing commit never count as an answer", async (t) => {
  const f = fixture(t, multi),
    m = installMenu(f, { commit: false });
  assert.equal(
    await f.w.JobsControlFields.chooseSpec(m.node, {
      tiers: [],
      selections: [{ tiers: [["Email"]] }],
    }),
    null,
  );
  assert.equal(f.reader.scan()[0].public.filled, false);
  assert.equal(m.select.selectedOptions.length, 0);
});
test("Select2 stops if its run is canceled after opening", async (t) => {
  const f = fixture(t, multi);
  let live = true;
  const m = installMenu(f, {
    cancel: () => {
      live = false;
    },
  });
  assert.equal(
    await f.w.JobsSelect2MultipleControls.chooseFrom(m.node, () => ["Email"], {
      canProceed: () => live,
    }),
    null,
  );
  assert.equal(m.clicks.length, 0);
});
const work = () =>
  `<fieldset class="datasetField__row">${native("Company")}${native("Position title")}${field("Is current position?", '<select class="WizardFieldInput"><option selected>No</option><option>Yes</option></select>')}${native("Start date", "month")}${native("End date", "month")}${rich()}</fieldset>`;
const education = () =>
  `<fieldset class="datasetField__row">${field("Type of degree", '<select class="WizardFieldInput"><option value="">Select</option><option>Bachelor of Science</option></select>')}${native("Field of Study")}${native("University")}${native("Year Received")}</fieldset>`;
test("Avature binds two employment records by row and only awarded education", async (t) => {
  const f = fixture(
    t,
    `<div class="datasetField" id="work">${work()}<button class="action--add" type="button">Add another</button></div><div class="datasetField" id="education">${education()}</div>`,
  );
  f.doc.querySelector(".action--add").onclick = () => {
    const row = f.doc.createElement("div");
    row.innerHTML = work();
    const entry = row.firstElementChild;
    f.doc
      .querySelector("#work")
      .insertBefore(entry, f.doc.querySelector(".action--add"));
    entry.querySelector("textarea").id = "summary-2";
    entry.querySelector('label[for="summary"]').htmlFor = "summary-2";
    entry
      .querySelector("iframe")
      .contentDocument.body.setAttribute("contenteditable", "true");
  };
  const profile = {
    jobData: [
      {
        company: "Example One",
        jobTitle: "Developer",
        currentlyWorkHere: false,
        startDate: "2021-02",
        endDate: "2022-05",
        description: "Built fixtures.",
      },
      {
        company: "Example Two",
        jobTitle: "Engineer",
        currentlyWorkHere: true,
        startDate: "2023-03",
        description: "Maintains systems.",
      },
    ],
    educationData: [
      {
        school: "Future College",
        degree: "Bachelor of Science",
        fieldOfStudy: "Physics",
        endDate: "2099-05",
      },
      {
        school: "Example College",
        degree: "Bachelor of Science",
        fieldOfStudy: "Physics",
        graduationDate: "2020-06-15",
      },
    ],
  };
  const book = f.w.JobsFormPipeline.ledger(f.root);
  await f.w.JobsFormPipeline.within({ root: f.root, ledger: book }, () =>
    f.w.avatureFillApplication(profile, f.root),
  );
  const rows = f.doc.querySelectorAll("#work .datasetField__row");
  assert.equal(rows.length, 2);
  for (let i = 0; i < rows.length; i++) {
    assert.equal(
      f.w.avatureField(rows[i], "Company").value,
      profile.jobData[i].company,
    );
    assert.equal(
      f.w.avatureField(rows[i], "Start date").value,
      profile.jobData[i].startDate,
    );
    assert.equal(
      f.w.JobsRichTextControls.describe(rows[i].querySelector("iframe")).value,
      profile.jobData[i].description,
    );
  }
  assert.equal(f.w.avatureField(rows[1], "Is current position?").value, "Yes");
  assert.equal(f.w.avatureField(rows[1], "End date").value, "");
  assert.equal(
    f.w.avatureField(f.doc.querySelector("#education"), "University").value,
    "Example College",
  );
  assert.equal(
    f.w.avatureField(f.doc.querySelector("#education"), "Year Received").value,
    "2020",
  );
  assert.equal(
    book.get(f.w.avatureField(rows[0], "Company")).decider,
    "binding:company",
  );
});
test("Avature registration resolves to the same posting without establishing a receipt", () => {
  const url = "https://careers.mantech.com/en_US/careers/Register?jobId=67115";
  assert.equal(receiptSite(url), "avature");
  assert.equal(
    receiptPosting(url)?.jobUrl,
    "https://careers.mantech.com/en_US/careers/JobDetail/67115",
  );
  assert.equal(
    receiptSite(
      "https://careers.mantech.com.evil.test/en_US/careers/Register?jobId=67115",
    ),
    "",
  );
});

test("a trusted edit inside TinyMCE transfers that field and its later writes stay preserved", async (t) => {
  const f = fixture(t, rich()),
    frame = f.doc.querySelector("iframe"),
    doc = frame.contentDocument,
    body = doc.body;
  const listeners = new Map(),
    add = doc.addEventListener.bind(doc),
    remove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, handler, ...args) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(handler);
    return add(type, handler, ...args);
  };
  doc.removeEventListener = (type, handler, ...args) => {
    listeners.get(type)?.delete(handler);
    return remove(type, handler, ...args);
  };
  f.w.JobsOperator = { read: () => ({ mode: "person" }) };
  body.removeAttribute("contenteditable");
  assert.equal(f.reader.scan()[0].public.supported, false);
  assert.equal(f.reader.scan()[0].public.required, true);
  assert.equal(f.reader.scan()[0].public.filled, false);
  const book = f.w.JobsFormPipeline.ledger(f.root);
  const operation = f.w.JobsOperationContext.create({
    root: f.root,
    profile: {},
  });
  // TinyMCE may initialize the body after its iframe load event.
  body.setAttribute("contenteditable", "true");
  for (const handler of listeners.get("keydown") || [])
    handler({ isTrusted: true, target: body, type: "keydown", key: "x" });
  assert.equal(book.get(frame).decider, "user");
  assert.equal(operation.current(), true);
  body.textContent = "User's own explanation";
  await f.w.JobsFormPipeline.within({ root: f.root, ledger: book }, () =>
    f.w.JobsFormPipeline.bind([
      { name: "summary", find: () => frame, answer: "Automatic explanation" },
    ]),
  );
  assert.equal(body.textContent, "User's own explanation");
  operation.release();
  assert.equal(listeners.get("keydown").size, 0);
});

test("future-only education removes an untouched awarded-degree row but preserves manual education", async (t) => {
  for (const manual of [false, true]) {
    const f = fixture(t, `<div class="datasetField">${education()}</div>`),
      row = f.doc.querySelector(".datasetField__row");
    const remove = f.doc.createElement("button");
    remove.type = "button";
    remove.className = "action--remove";
    remove.onclick = () => row.remove();
    row.append(remove);
    if (manual)
      f.w.avatureField(row, "University").value = "Manually entered college";
    await f.w.avatureFillApplication(
      { educationData: [{ school: "Future College", endDate: "2099-05" }] },
      f.root,
    );
    assert.equal(row.isConnected, manual);
  }
});

test("the current-position default can be corrected, while an explicitly chosen No is preserved", async (t) => {
  const f = fixture(t, `<div class="datasetField">${work()}</div>`),
    select = f.doc.querySelector("select");
  select.dispatchEvent(new f.w.Event("change", { bubbles: true }));
  await f.w.avatureFillApplication(
    { jobData: [{ company: "Example", currentlyWorkHere: true }] },
    f.root,
  );
  assert.equal(select.value, "No");
});

test("restoring a reordered history binds each title and date to its existing employer on both runs", async (t) => {
  const f = fixture(t, `<div class="datasetField">${work()}${work()}</div>`);
  const rows = [...f.root.querySelectorAll(".datasetField__row")],
    jobs = [
      { company: "Alpha", jobTitle: "Engineer", startDate: "2020-03" },
      { company: "Beta", jobTitle: "Analyst", startDate: "2023-10" },
    ];
  rows.forEach(
    (row, i) => (f.w.avatureField(row, "Company").value = jobs[1 - i].company),
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    await f.w.avatureFillApplication({ jobData: jobs }, f.root);
    rows.forEach((row, i) => {
      assert.equal(
        f.w.avatureField(row, "Position title").value,
        jobs[1 - i].jobTitle,
      );
      assert.equal(
        f.w.avatureField(row, "Start date").value,
        jobs[1 - i].startDate,
      );
    });
  }
});
test("ambiguous employer and occupied unidentified rows preserve edits and stop navigation", async (t) => {
  for (const label of ["Company", "Start date"]) {
    const f = fixture(
      t,
      `<div class="datasetField">${work()}<button class="action--add" type="button">Add</button></div>`,
    );
    const row = f.root.querySelector(".datasetField__row");
    f.w.avatureField(row, label).value =
      label === "Company" ? "Same employer" : "2020-03";
    let added = 0;
    f.root.querySelector("button").onclick = () => added++;
    const result = await f.w.avatureFillApplication(
      {
        jobData: ["First", "Second"].map((jobTitle) => ({
          company: "Same employer",
          jobTitle,
        })),
      },
      f.root,
    );
    assert.ok(result.hold);
    assert.equal(f.w.avatureField(row, "Position title").value, "");
    assert.equal(added, 0);
  }
});
test("an end of attendance or a future day this month does not supply a year received", async (t) => {
  const f = fixture(t, `<div class="datasetField">${education()}</div>`);
  f.w.jobsFormatToday = () => "2026-11-17";
  await f.w.avatureFillApplication(
    {
      educationData: [
        { school: "Attendance only", endDate: "2020-05" },
        { school: "Later this month", graduationDate: "2026-11-30" },
        { school: "Graduated today", graduationDate: "2026-11-17" },
      ],
    },
    f.root,
  );
  assert.equal(f.w.avatureField(f.root, "University").value, "Graduated today");
});

test("Avature advances through its Next button only when enabled and there is no visible registration prompt", async (t) => {
  const f = fixture(
    t,
    `<div hidden><input type="password" autocomplete="new-password"></div>
     <button class="nextButton WizardButtonPrimary" type="submit" name="step-2">Next</button>`,
  );
  const { w, root } = f;
  const next = root.querySelector("button");
  const runs = [];
  w.jobsWaitForCssNodes = async () => [root];
  w.jobsReportJobTitle = () => {};
  w.JobsAutomatic = { advance: async (options) => runs.push(options) };
  const run = (autoClickNextPage) =>
    w.avatureRunApplication({
      getProfile: async () => ({}),
      setMessage: () => {},
      autofillSettings: { autoClickNextPage },
    });
  await run(true);
  await run(false);
  root.querySelector("div").hidden = false;
  await run(true);
  next.textContent = "Submit";
  await run(true);
  assert.deepEqual(
    runs.map(({ action, stopBefore, target }) => [action, stopBefore, target]),
    [
      ["next", "next", next],
      ["fill", "next", next],
      ["fill", undefined, next],
      ["fill", undefined, null],
    ],
  );
  next.name = "next";
  next.textContent = "Continue";
  assert.equal(w.JobsPlatformConfig.navigation(f.doc, "avature", "next"), next);
});

test("Avature Personal Info fills typed contact facts, distinct employment rows and enrollment", async (t) => {
  const yesNo = (label) =>
    field(
      label,
      '<select class="WizardFieldInput"><option value="">Select</option><option>Yes</option><option>No</option></select>',
    );
  const job = `<fieldset class="datasetField__row">${native("Employer")}${native("Position title")}${yesNo("Current position?")}${native("Start date", "month")}${native("End date", "month")}</fieldset>`;
  const f = fixture(
    t,
    [
      native("Mobile phone number", "tel"),
      native("Home phone number", "tel"),
      native("Professional site URL (i.e. LinkedIn)"),
      field(
        "Home country *",
        '<select><option value="">Select</option><option>United States</option></select>',
      ),
      field(
        "Home state/province",
        '<select><option value="">Select</option><option>California</option></select>',
      ),
      native("Home city"),
      native("Home zip code/postal code"),
      `<div class="datasetField">${job}${job}</div>`,
      `<div class="datasetField"><fieldset class="datasetField__row">
      ${field("Degree", '<select class="WizardFieldInput"><option value="">Select</option><option>Bachelor\'s Degree</option></select>')}
      ${field('University/School <span aria-hidden="true">Select an option</span>', "<div hidden><input></div>")}
      ${field("Major", "<div hidden><input></div>")}
      ${yesNo("Did you graduate?")}${yesNo("Are you actively pursuing this degree?")}
    </fieldset></div>`,
    ].join(""),
  );
  const { w, root } = f;
  const school = w.avatureField(root, "University/School");
  const major = w.avatureField(root, "Major");
  w.avatureField(root, "Degree").addEventListener("change", () => {
    school.parentElement.hidden = major.parentElement.hidden = false;
  });
  const jobs = [
    {
      company: "First Employer",
      jobTitle: "Developer",
      currentlyWorkHere: false,
      startDate: "2021-02",
      endDate: "2023-03",
    },
    {
      company: "Second Employer",
      jobTitle: "Analyst",
      currentlyWorkHere: true,
      startDate: "2024-05",
    },
  ];
  const profile = {
    jobData: jobs,
    contactData: { phoneDeviceType: "Mobile", phoneNumber: "4155550101" },
    websiteData: { linkedin: "https://www.linkedin.com/in/example" },
    addressData: {
      city: "Example City",
      state: "CA",
      country: "US",
      postalCode: "94103",
    },
    educationData: [
      {
        school: "Example University",
        degree: "Bachelor of Science",
        fieldOfStudy: "Physics",
        currentlyAttending: true,
      },
    ],
  };
  const book = w.JobsFormPipeline.ledger(root);
  const outcome = await w.JobsFormPipeline.within({ root, ledger: book }, () =>
    w.avatureFillApplication(profile, root),
  );
  assert.equal(outcome, undefined);
  for (const [label, value] of [
    ["Mobile phone number", "4155550101"],
    ["Home phone number", ""],
    ["Professional site URL (i.e. LinkedIn)", profile.websiteData.linkedin],
    ["Home country", "United States"],
    ["Home state/province", "California"],
    ["Home city", "Example City"],
    ["Home zip code/postal code", "94103"],
    ["Degree", "Bachelor's Degree"],
    ["University/School", "Example University"],
    ["Major", "Physics"],
    ["Did you graduate?", "No"],
    ["Are you actively pursuing this degree?", "Yes"],
  ])
    assert.equal(w.avatureField(root, label).value, value, label);
  const rows = root.querySelectorAll(".datasetField__row");
  assert.equal(w.avatureField(rows[0], "Current position?").value, "No");
  assert.equal(w.avatureField(rows[0], "End date").value, "2023-03");
  assert.equal(w.avatureField(rows[1], "Current position?").value, "Yes");
  assert.equal(w.avatureField(rows[1], "End date").value, "");
});

test("Avature reads a description-only radio prompt and holds for a visible step error", (t) => {
  const f = fixture(
    t,
    `<div class="fieldSpec fieldSpec--label--hidden isRequired">
    <fieldset><legend class="requiredField WizardEmptyLabel WizardFieldLabel" hidden>*</legend>
      <div class="WizardFieldDescription">Would you like to receive recruiting updates?</div>
      <div class="WizardFieldInput"><input type="radio" name="community" id="yes" value="yes"><label for="yes">Yes</label></div>
      <div class="WizardFieldInput"><input type="radio" name="community" id="no" value="no" checked><label for="no">No</label></div>
    </fieldset></div>`,
  );
  assert.equal(
    f.reader.scan()[0].public.question,
    "Would you like to receive recruiting updates?",
  );
  assert.equal(f.reader.state().ready, true);
  const error = f.doc.createElement("div");
  error.innerHTML =
    "There are some errors, please correct them. <a>Show details</a><ul hidden><li>Field rejected</li></ul>";
  f.root.before(error);
  assert.equal(f.reader.state().phase, "form-error");
  error.hidden = true;
  assert.equal(f.reader.state().ready, true);
});

test("Avature's final application step uses autoSubmit independently of autoNext", async (t) => {
  const f = fixture(t, '<button type="submit">Submit application</button>');
  f.w.history.replaceState({}, "", "/en_US/careers/JobApplication?jobId=67115");
  const actions = [];
  f.w.jobsWaitForCssNodes = async () => [f.root];
  f.w.jobsReportJobTitle = () => {};
  f.w.JobsAutomatic = {
    advance: async (options) => actions.push(options.action),
  };
  for (const autoSubmit of [false, true]) {
    await f.w.avatureRunApplication({
      getProfile: async () => ({}),
      setMessage() {},
      autofillSettings: { autoClickNextPage: !autoSubmit, autoSubmit },
    });
  }
  assert.deepEqual(actions, ["fill", "submit"]);
});

test("Avature folder forms keep the posting and bind distinct employment and current study fields", async (t) => {
  const site = "https://jobs.siemens.com/en_US/externaljobs/";
  const form = site + "Register?folderId=123";
  assert.equal(receiptPosting(form).jobUrl, site + "JobDetail/123");
  assert.equal(receiptPosting(form + "&folderId=456"), null);
  assert.equal(receiptPosting(site + "SearchJobs?folderId=123"), null);
  const yesNo = (label) =>
    field(
      label,
      '<select class="WizardFieldInput"><option value="">Select an option</option><option>Yes</option><option>No</option></select>',
    );
  const dataset = (contents) =>
    `<div class="fieldSpec datasetField"><label class="WizardFieldLabel"></label><fieldset class="datasetField__row">${contents}</fieldset></div>`;
  const { w, root, doc } = fixture(
    t,
    field(
      "Country / Region of residence",
      '<select class="WizardFieldInput"><option value="">Select</option><option>United States</option></select>',
    ) +
      native("State / Province / County") +
      dataset(
        native("Job Title") +
          native("Company") +
          field("Description", "<textarea></textarea>") +
          native("Location") +
          native("Start Date", "month") +
          native("End Date", "month") +
          yesNo("Is current position?"),
      ) +
      dataset(
        native("School") +
          native("Degree") +
          native("Major") +
          native("Start Date", "date") +
          native("End Date", "date") +
          yesNo("Is current study?"),
      ) +
      '<button class="saveButton WizardButtonPrimary" name="save" type="submit">Continue &gt;</button>',
  );
  const profile = {
    addressData: { country: "US", state: "California" },
    jobData: [
      {
        jobTitle: "Researcher",
        company: "Fixture",
        description: "Example work",
        location: "Boston",
        startDate: "2024-02",
        endDate: "2024-05",
        currentlyWorkHere: false,
      },
    ],
    educationData: [
      {
        school: "Example University",
        degree: "Master of Science",
        fieldOfStudy: "Physics",
        startDate: "2025-08-21",
        currentlyAttending: true,
        graduationDate: "2099-05",
      },
    ],
  };
  const book = w.JobsFormPipeline.ledger(root);
  const result = await w.JobsFormPipeline.within({ root, ledger: book }, () =>
    w.avatureFillApplication(profile, root),
  );
  assert(!result?.hold);
  const [work, study] = root.querySelectorAll("fieldset");
  for (const [group, name, expected] of [
    [root, "Country / Region of residence", "United States"],
    [root, "State / Province / County", "California"],
    [work, "Job Title", "Researcher"],
    [work, "Company", "Fixture"],
    [work, "Location", "Boston"],
    [work, "Description", "Example work"],
    [work, "End Date", "2024-05"],
    [work, "Is current position?", "No"],
    [study, "School", "Example University"],
    [study, "Degree", "Master of Science"],
    [study, "Major", "Physics"],
    [study, "Start Date", "2025-08-21"],
    [study, "End Date", ""],
    [study, "Is current study?", "Yes"],
  ])
    assert.equal(w.avatureField(group, name).value, expected, name);
  assert.equal(
    w.JobsPlatformConfig.navigation(doc, "avature", "next"),
    root.querySelector("button"),
  );
});

test("Avature recognizes renamed rich text and Select2 fields without their backing controls leaking", async (t) => {
  const f = fixture(
    t,
    rich("workshop", "Outline your workshop") +
      multi
        .replace("Preferred method of communication", "Notification channels")
        .replaceAll("communication", "channels"),
  );
  const m = installMenu(f);
  const [editor, channels] = f.reader.scan();
  assert.equal(editor.public.question, "Outline your workshop");
  assert.equal(channels.public.question, "Notification channels");
  await f.reader.apply(editor, "Example outline");
  await f.reader.apply(channels, ["SMS", "Phone"]);
  const rows = f.reader.scan();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].raw, "Example outline");
  assert.deepEqual(Array.from(rows[1].raw), ["SMS", "Phone"]);
  assert.deepEqual(m.clicks, ["SMS", "Phone"]);
});
