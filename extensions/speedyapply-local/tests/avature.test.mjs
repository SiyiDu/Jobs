import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { format, parse } from "date-fns";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource(
  [
    "rich-text-controls",
    "source/content/shared/profile-format.js",
    "source/content/adapters/avature.js",
    "source/content/shared/dom-controls.js",
  ],
  {
    doubles: {
      "source/content/shared/profile-format.js": ["jobsFormatToday"],
      "source/content/shared/dom-controls.js": ["jobsWaitForCssNodes"],
      "source/content/shared/runtime-messages.js": ["jobsReportJobTitle"],
      "automatic-fill": ["JobsAutomatic"],
      "operator-state": ["JobsOperator"],
    },
  },
);

const field = (label, control) =>
  `<div class="fieldSpec"><label class="WizardFieldLabel">${label}</label>${control}</div>`;
const native = (label, type = "text") =>
  field(label, `<input class="WizardFieldInput" type="${type}" required>`);
const rich = (id = "summary", title = "Responsibilities *") =>
  `<div class="fieldSpec"><label class="WizardFieldLabel" for="${id}">${title}</label><textarea id="${id}" class="WizardFieldInput" aria-required="true" style="display:none"></textarea><div class="tox-tinymce"><div class="tox-edit-area"><iframe></iframe></div></div></div>`;
const multi = `<div class="fieldSpec"><label class="WizardFieldLabel" for="communication">Preferred method of communication</label><select id="communication" class="select2-hidden-accessible" aria-hidden="true" multiple></select><span class="select2-container"><span class="select2-selection--multiple" role="combobox" aria-expanded="false" aria-required="true"><ul class="select2-selection__rendered"><li><input class="select2-search__field" type="search"></li></ul></span></span></div>`;
function fixture(
  t,
  html,
  url = "https://careers.mantech.com/en_US/careers/Register?jobId=67115",
) {
  const dom = new JSDOM(`<form class="tpt_wizard">${html}</form>`, {
    url,
    runScripts: "outside-only",
  });
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector("form");
  w.eval(pageSource);
  w.JobsSelectState.observe(doc, { fromStart: true });

  w.format = format;
  w.parse = parse;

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
const work = () =>
  `<fieldset class="datasetField__row">${native("Company")}${native("Position title")}${field("Is current position?", '<select class="WizardFieldInput"><option selected>No</option><option>Yes</option></select>')}${native("Start date", "month")}${native("End date", "month")}${rich()}</fieldset>`;
const education = () =>
  `<fieldset class="datasetField__row">${field("Type of degree", '<select class="WizardFieldInput"><option value="">Select</option><option>Bachelor of Science</option></select>')}${native("Field of Study")}${native("University")}${native("Year Received")}</fieldset>`;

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

test("Avature expands a collapsed required checkbox list as one multi-select", async (t) => {
  const labels = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta"];
  const items = labels.map(
    (label, i) =>
      `<div class="WizardFieldInput" ${i >= 3 ? 'style="display:none"' : ""}>
        <input id="42_${i}" name="42[]" type="checkbox" required aria-required="true" role="checkbox" aria-labelledby="label-${i}">
        <label id="label-${i}" for="42_${i}">${label}</label></div>`,
  );
  const f = fixture(
    t,
    field(
      "Topics *",
      `<div class="CheckBoxListFormField" id="42">${items.join("")}
        <a class="CheckBoxListFormField_more" id="showHiddenElements_42" role="button" href="#">more</a></div>`,
    ) + native("Consent", "checkbox"),
  );
  let clicks = 0;
  f.root.querySelector("a").onclick = (event) => {
    event.preventDefault();
    clicks++;
    f.w.queueMicrotask(() => {
      for (const item of f.root.querySelectorAll("div.WizardFieldInput"))
        item.style.display = "";
    });
  };
  f.reader.scan();
  assert.equal(clicks, 0);
  await f.w.avatureFillApplication({}, f.root);
  await f.w.avatureFillApplication({}, f.root);
  assert.equal(clicks, 1);
  const rows = f.reader.scan();
  assert.equal(rows.length, 2);
  const [row, consent] = rows;
  assert.equal(consent.public.type, "checkbox");
  assert.equal(row.public.type, "select-multiple");
  assert.equal(row.public.required, true);
  assert.deepEqual(Array.from(row.public.options, (o) => o.label), labels);
  await f.reader.apply(row, [
    row.public.options[1].value,
    row.public.options[6].value,
  ]);
  const after = f.reader.scan()[0];
  assert.equal(after.public.filled, true);
  assert.equal(after.public.invalid, false);
  assert.equal(f.reader.response(after).response, "Beta; Eta");
});

test("Avature accepts a Next-only notice but keeps registration behind password checks", async (t) => {
  const f = fixture(t, `<div class="fieldSpec formContainer"><div class="formContainer tc_formField">Check your details</div></div>
    <button type="submit" name="next" class="nextButton">Next</button>`);
  f.w.history.replaceState({}, "", "/careers/Register?jobId=123");
  f.w.jobsWaitForCssNodes = async () => [f.root];
  f.w.jobsReportJobTitle = () => {};
  let step;
  f.w.JobsAutomatic = { advance: async (options) => { step = options; } };
  const run = () => f.w.avatureRunApplication({
    getProfile: async () => ({}),
    setMessage() {},
    autofillSettings: { autoClickNextPage: true, autoSubmit: true },
  });
  await run();
  assert.equal(f.w.JobsPlatformConfig.detect(f.doc).id, "avature");
  assert.equal(step.action, "next");
  assert.equal(step.review, true);
  assert.equal(f.reader.state({ review: step.review, next: true }).ready, true);
  f.root.insertAdjacentHTML("afterbegin", native("Email", "email"));
  await run();
  assert.equal(step.review, false);
  f.root.innerHTML = native("Email", "email") +
    '<input type="password" autocomplete="new-password" required>'.repeat(2) +
    '<button type="submit" name="save" class="saveButton">Submit</button>';
  await run();
  assert.equal(step.action, "fill");
  assert.equal(step.stopBefore, "submit");
  assert.equal((await step.fill(() => true)).phase, "registration-incomplete");
  const passwords = f.root.querySelectorAll('input[type="password"]');
  passwords[0].value = "example";
  passwords[1].value = "different";
  assert.equal((await step.fill(() => true)).phase, "registration-incomplete");
  passwords[1].value = passwords[0].value;
  assert.equal((await step.fill(() => true))?.hold, undefined);
});

test("Avature fills unmarked registration passwords only for the matching account and leaves Submit manual", async (t) => {
  const f = fixture(
    t,
    native("Email", "email") +
      field("Password", '<input type="password" required>') +
      field("Password Confirmation", '<input type="password" required>') +
      '<button type="submit" name="save" class="saveButton">submit</button>',
    "https://another.avature.net/careers/Register?jobId=17794",
  );
  const accountSettings = {
    accountEmail: "fixture@example.invalid",
    accountPassword: "fixture-password",
  };
  const email = f.root.querySelector('input[type="email"]');
  const passwords = [...f.root.querySelectorAll('input[type="password"]')];
  const values = () => passwords.map((node) => node.value);
  let submits = 0;
  f.root.addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  f.w.jobsWaitForCssNodes = async () => [f.root];
  f.w.jobsReportJobTitle = () => {};
  let step;
  f.w.JobsAutomatic = {
    advance: async (options) => {
      step = options;
    },
  };
  const run = () =>
    f.w.avatureRunApplication({
      getProfile: async () => ({}),
      setMessage() {},
      accountSettings,
      autofillSettings: { autoClickNextPage: true, autoSubmit: true },
    });
  await run();
  assert.equal(step.action, "fill");
  assert.equal(step.stopBefore, "submit");

  for (const address of ["", "personal@example.invalid"]) {
    email.value = address;
    assert.equal(
      (await step.fill(() => true)).phase,
      "registration-incomplete",
    );
    assert.deepEqual(values(), ["", ""]);
    assert.equal(email.value, address);
  }

  email.value = "Fixture@Example.Invalid";
  passwords[0].value = "personal-password";
  await step.fill(() => true);
  assert.deepEqual(values(), ["personal-password", ""]);
  passwords[0].value = "";

  passwords[0].addEventListener(
    "input",
    () => {
      email.value = "personal@example.invalid";
    },
    { once: true },
  );
  assert.equal((await step.fill(() => true)).phase, "registration-incomplete");
  assert.equal(passwords[1].value, "");

  email.value = "Fixture@Example.Invalid";
  assert.equal((await step.fill(() => true))?.hold, undefined);
  assert.deepEqual(values(), Array(2).fill(accountSettings.accountPassword));
  assert.equal(email.value, "Fixture@Example.Invalid");
  assert.equal(submits, 0);

  passwords[1].hidden = true;
  passwords[0].value = "";
  for (const autocomplete of ["", "current-password", "new-password"]) {
    passwords[0].autocomplete = autocomplete;
    await run();
    const result = await step.fill(() => true);
    const allowed = autocomplete === "new-password";
    assert.equal(passwords[0].value, allowed ? accountSettings.accountPassword : "");
    assert.equal(result?.phase, allowed ? undefined : "registration-incomplete");
  }
  passwords.forEach((node) => (node.hidden = true));
  f.root.querySelector("button").textContent = "Submit application";
  await run();
  assert.equal(step.resolveNavigation().action, "fill");
});

test("Intuit repairs a parsed contact header even while registration is held", async (t) => {
  const url = "https://intuit.avature.net/en_US/externalCareers/Register?pipelineId=123";
  const email = "fixture@example.invalid";
  const linkedin = "https://www.linkedin.com/in/fixture";
  const f = fixture(
    t,
    native("Email", "email") +
      field("Professional site URL (i.e. LinkedIn)",
        `<input type="text" class="WizardFieldInput" autocomplete="url" aria-invalid="true" value="Name | ${email} | linkedin.com/in/fixture | Education">`) +
      '<input type="password" autocomplete="new-password" required>'.repeat(2) +
      '<button type="submit">Next</button>',
    url,
  );
  const site = f.root.querySelector('[autocomplete="url"]');
  const passwords = [...f.root.querySelectorAll('[type="password"]')];
  f.root.querySelector('[type="email"]').value = email;
  f.w.jobsWaitForCssNodes = async () => [f.root];
  f.w.jobsReportJobTitle = () => {};
  let step;
  f.w.JobsAutomatic = { advance: (options) => { step = options; } };
  const accountSettings = { accountEmail: email, accountPassword: "" };
  await f.w.avatureRunApplication({
    getProfile: async () => ({ contactData: { email }, websiteData: { linkedin } }),
    setMessage() {},
    accountSettings,
  });
  assert.equal(step.action, "fill");
  assert.equal((await step.fill(() => true)).phase, "registration-incomplete");
  assert.equal(site.value, linkedin);
  assert.equal(f.reader.field(site).public.invalid, true);
  site.removeAttribute("aria-invalid");
  site.value = site.defaultValue;
  await f.w.avatureFillApplication(
    { contactData: { email }, websiteData: { linkedin } },
    f.root,
  );
  assert.equal(site.value, linkedin);
  site.value = "https://portfolio.example.invalid";
  accountSettings.accountPassword = "fixture-password";
  assert.equal((await step.fill(() => true))?.hold, undefined);
  assert(passwords.every((node) => node.value === accountSettings.accountPassword));
  assert.equal(site.value, "https://portfolio.example.invalid");
});
