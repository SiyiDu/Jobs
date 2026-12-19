import { functionBlock, readTestModule } from "./helpers/module-source.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { publicJobUrl, publicPageUrl } from "../src/custom/public-job-url.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
const read = (name) =>
  readWithDependencies(new URL("../" + name, import.meta.url), "utf8");
const codes = await Promise.all(
  [
    "job-match-rules",
    "job-match",
    "dom-wait",
    "option-match",
    "profile-answers",
    "oracle-controls",
    "control-fields",
    "form-pipeline",
  ].map((name) => read("src/custom/" + name + ".js")),
);
const adapter = await read("source/content/adapters/oracle.js");
test("a history city carries its section and cannot use the applicant's home address", async (t) => {
  const f = fixture(
    t,
    '<section role="region" aria-label="Education">' +
      grid("city", "City") +
      "</section>",
  );
  f.w.eval(await read("src/custom/answer-resolver.js"));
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
  codes.forEach((code) => w.eval(code));
  w.jobsRegionAliases = (state) =>
    state === "California" ? ["California", "CA"] : [state];
  w.eval(adapter);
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
    commitValue = (label) => label,
  } = {},
) {
  const input = f.doc.querySelector(".cx-select-input");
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
          input.value = commitValue(label);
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
test("Oracle labels and required markers identify pills, text and empty optional fields", (t) => {
  const f = fixture(
    t,
    `<div class="input-row"><label class="input-row__label input-row__label--required">Work authorization</label><ul role="radiogroup" aria-label="Work authorization"><button role="radio" aria-checked="false">Yes</button><button role="radio" aria-checked="false">No</button></ul></div><div class="input-row"><label class="input-row__label" for="first">First Name</label><input id="first"></div>`,
  );
  const rows = f.reader.scan();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].public.required, true);
  assert.equal(rows[0].public.question, "Work authorization");
  assert.equal(rows[1].public.required, false);
});
test("Oracle exact grid selection waits for async options and verifies model commit", async (t) => {
  const f = fixture(t);
  menu(f, ["United Kingdom", "United States"], { delay: 15 });
  await f.reader.apply(f.reader.scan()[0], "United States");
  assert.equal(f.reader.scan()[0].raw, "United States");
  assert.equal(f.reader.state().ready, true);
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

test("Oracle writes the national number once its asynchronous prefix is selected and accepts Oracle formatting", async (t) => {
  const f = phoneFixture(t),
    pipeline = f.w.JobsFormPipeline,
    ledger = pipeline.ledger(f.root),
    filling = pipeline.within({ root: f.root, ledger }, () =>
      f.w.oracleFillContact(f.root, {
        contactData: { phoneNumber: "2025550136" },
      }),
    );
  await f.w.JobsDOMWait.task(f.w);
  f.mountPrefix();
  await f.w.JobsDOMWait.task(f.w);
  assert.deepEqual(f.writes, []);
  f.selectPrefix();
  await filling;
  assert.deepEqual(f.writes, [true]);
  assert.equal(f.phone.value, "(202) 555-0136");
  assert.equal(ledger.peek(f.phone).state, "decided");
  assert.equal(ledger.peek(f.phone).decider, "binding:phone");
  assert.equal(f.reader.state().ready, true);
});

test("Oracle contact retry revalidates the same number and preserves a different existing number", async (t) => {
  const f = phoneFixture(t);
  f.mountPrefix();
  f.selectPrefix();
  f.phone.value = "2025550136";
  f.setInvalid(true);
  await f.w.oracleFillContact(f.root, {
    contactData: { phoneNumber: "2025550140" },
  });
  assert.deepEqual(f.writes, []);
  assert.equal(f.phone.value, "2025550136");
  await f.w.oracleFillContact(f.root, {
    contactData: { phoneNumber: "2025550136" },
  });
  assert.deepEqual(f.writes, [true]);
  assert.equal(f.reader.state().ready, true);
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
test("Oracle never chooses a containing or duplicate label", async (t) => {
  const f = fixture(t, grid("major", "Major"));
  const input = menu(f, ["Applied Physics", "Physics", "Physics"]);
  assert.equal(await chooseAnswer(input, "Physics"), null);
  assert.equal(input.value, "");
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
for (const name of ["educationalEstablishment", "skills"])
  test(`Oracle ${name} searchable grid works when the initial list has no options`, async (t) => {
    const f = fixture(t, grid(name, "Catalog choice"));
    const input = menu(f, []);
    input.addEventListener("input", () => {
      const box = f.doc.getElementById(input.getAttribute("aria-controls"));
      if (!box) return;
      const cell = f.doc.createElement("div");
      cell.setAttribute("role", "gridcell");
      cell.textContent = "Example University";
      cell.onclick = () => {
        input.value = cell.textContent;
        input.closest(".input-row").classList.add("input-row--filled");
        input.setAttribute("aria-expanded", "false");
        box.remove();
      };
      box.replaceChildren(cell);
    });
    await f.reader.apply(f.reader.scan()[0], "Example University");
    assert.equal(f.reader.scan()[0].raw, "Example University");
  });
test("Oracle shared pipeline writes pills and reflects selection, with cancellation", async (t) => {
  const f = fixture(
    t,
    `<div class="input-row"><label class="input-row__label input-row__label--required">Question</label><ul role="radiogroup" aria-label="Question"><button role="radio" aria-checked="false">Yes</button><button role="radio" aria-checked="false">No</button></ul></div>`,
  );
  for (const button of f.doc.querySelectorAll("button"))
    button.onclick = () => button.setAttribute("aria-checked", "true");
  await assert.rejects(f.reader.apply(f.reader.scan()[0], "Yes", () => false));
  await f.reader.apply(f.reader.scan()[0], "Yes");
  assert.equal(f.reader.scan()[0].public.filled, true);
  assert.equal(f.reader.state().ready, true);
});
test("Oracle filled model values are preserved and controls are host scoped", async (t) => {
  const f = fixture(t);
  const input = menu(f, ["United States"]);
  input.value = "Canada";
  input.closest(".input-row").classList.add("input-row--filled");
  await f.w.JobsFormPipeline.bind([
    f.w.oracleBinding(f.root, "country", "input", "United States"),
  ]);
  assert.equal(input.value, "Canada");
  const external = new JSDOM(grid(), { url: "https://example.org" });
  t.after(() => external.window.close());
  assert.equal(
    f.w.JobsOracleControls.isControl(
      external.window.document.querySelector("input"),
    ),
    false,
  );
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
  await f.w.oracleFillContact(f.root, {}, () => true);
  assert.equal(f.doc.querySelector("#sign").value, "");
  await f.w.oracleFillContact(
    f.root,
    { nameData: { firstName: "Alex", middleName: "M", lastName: "Lee" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#sign").value, "Alex M Lee");
  assert.equal(f.reader.state().ready, true);
  await f.w.oracleFillContact(
    f.root,
    { nameData: { firstName: "Other", lastName: "Profile" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#sign").value, "Alex M Lee");
});
test("Oracle first and subsequent fills use shared writes and retain populated contact fields", async (t) => {
  const f = fixture(
    t,
    '<div class="input-row"><label class="input-row__label" for="first">First Name</label><input id="first" name="firstName"></div><div class="input-row"><label class="input-row__label" for="last">Last Name</label><input id="last" name="lastName" value="Keep"></div>',
  );
  await f.w.oracleFillContact(
    f.root,
    { nameData: { firstName: "Test", lastName: "Replacement" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#first").value, "Test");
  assert.equal(f.doc.querySelector("#last").value, "Keep");
  await f.w.oracleFillContact(
    f.root,
    { nameData: { firstName: "Changed" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#first").value, "Test");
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
      await f.w.oracleFillHistory(
        f.root,
        { educationData: [{ school: "Example" }] },
        () => true,
      ),
      false,
    );
  }
});
test("Oracle routes cover job details and applications without moving existing protocol indexes", async () => {
  const source = await readTestModule("source/content/routing.js");
  const dom = new JSDOM("", { runScripts: "outside-only" });
  const oracle = () => {},
    dayforce = () => {};
  dom.window.oracleRunApplication = oracle;
  dom.window.dayforceRunApplication = dayforce;
  dom.window.eval(source);
  const routes = dom.window.jobsAdapterRoutes;
  const { pattern, entry } = routes.find((route) => route.script === oracle);
  assert(
    routes.findIndex((route) => route.script === oracle) >
      routes.findIndex((route) => route.script === dayforce),
  );
  dom.window.close();
  assert(
    pattern.test(
      "https://icbpjb.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/LazardStudentCareers/job/6603/apply/section/1",
    ),
  );
  const detail =
    "https://x.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1";
  assert(pattern.test(detail));
  assert(entry.page.test(detail));
  assert(!entry.page.test(detail + "/apply/section/1"));
  for (const url of [
    "https://x.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/jobs",
    "https://x.taleo.net/job/1/apply",
    "https://oraclecloud.com.evil.test/hcmUI/CandidateExperience/en/sites/Test/job/1/apply",
    "https://careers.oracle.com.evil.test/en/sites/Test/job/1",
    "https://careers.oracle.com/en/sites/Test/jobs",
    "https://careers.oracle.com/en/sites/Test/my-profile/sign-in",
    "https://docs.oracle.com/en/sites/Test/job/1",
    "https://x.oraclecloud.com/en/sites/Test/job/1",
  ])
    assert(!pattern.test(url));
});
test("Oracle Careers keeps its public posting identity across application steps and handles its grid", async (t) => {
  initializeJobMatchRules();
  initializeJobMatch();
  const posting = "https://careers.oracle.com/en/sites/Fixture/job/123";
  const step = posting + "/apply/section/2";
  assert.equal(publicJobUrl(step + "?token=fixture"), posting);
  assert.equal(publicPageUrl(step + "?token=fixture"), step);
  assert.equal(
    JobsJobMatch.key(step),
    JSON.stringify([
      "careers.oracle.com",
      "exact",
      "/en/sites/Fixture/job/123",
      "",
      "",
    ]),
  );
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
test("Oracle adapter always uses the common fill pipeline without final submission", async (t) => {
  const f = fixture(
    t,
    '<div class="input-row"><label for="first" class="input-row__label">First Name</label><input id="first" name="firstName"></div><button class="apply-flow-pagination__submit-button">Submit</button>',
  );
  let pipeline;
  const profile = { nameData: { firstName: "Example" } };
  f.w.JobsAutomatic = {
    release() {},
    advance: async (options) => {
      pipeline = options;
      await options.fill(() => true);
    },
  };
  f.doc.querySelector("button").onclick = () => assert.fail("Must not submit");
  await f.w.oracleRunApplication({
    setMessage() {},
    getProfile: async () => profile,
    autofillSettings: { autoSubmit: true },
    ctx: {},
  });
  assert.equal(pipeline.action, "fill");
  assert.equal(pipeline.root, f.root);
  assert.equal(f.doc.querySelector("input").value, "Example");
});
test("Oracle free-text address is distinct from enum search text", async (t) => {
  const f = fixture(t, grid("addressLine1", "Address Line 1", false));
  const input = f.doc.querySelector("input");
  input.classList.add("cx-select-input--auto-suggest");
  input.addEventListener("focusout", () =>
    input.closest(".input-row").classList.add("input-row--filled"),
  );
  await f.reader.apply(f.reader.scan()[0], "123 Example Street");
  const field = f.reader.scan()[0].public;
  assert.equal(field.filled, true);
  assert.equal(field.commitState, undefined);
});

test("Oracle reset button alone cannot prove a selected option", (t) => {
  const f = fixture(t);
  const input = f.doc.querySelector("input");
  input.value = "Uncommitted search";
  const clear = f.doc.createElement("button");
  clear.id = input.id + "-reset-button";
  input.parentElement.append(clear);
  assert.equal(f.w.JobsOracleControls.value(input), "");
});

test("Oracle replaces leftover search text and accepts subsequent manual selection", async (t) => {
  const f = fixture(t);
  const input = menu(f, ["United States"]);
  f.reader.scan();
  input.value = "United";
  input.dispatchEvent(new f.w.Event("input", { bubbles: true }));
  assert.equal(
    await chooseAnswer(input, "United States", { replace: true }),
    input,
  );
  assert.equal(f.w.JobsOracleControls.value(input), "United States");
  input.value = "United";
  input.dispatchEvent(new f.w.Event("input", { bubbles: true }));
  input.click();
  f.doc.querySelector('[role="gridcell"]').click();
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(f.reader.scan()[0].public.filled, true);
});

test("Oracle school alias matches Berkeley without selecting its business school", async (t) => {
  const f = fixture(t, grid("educationalEstablishment", "School"));
  const input = menu(f, [
    "University of California, Berkeley (UC Berkeley)",
    "University of California, Berkeley, Haas School of Business",
  ]);
  assert.equal(
    f.w.JobsProfileAnswers.schoolMatches(
      "University of California, Berkeley, Haas School of Business",
      "University of California, Berkeley",
    ),
    false,
  );
  // The school rule (the spec), not the component, decides which label is the same school.
  assert.equal(
    await f.w.JobsControlFields.chooseSpec(
      input,
      f.w.JobsProfileAnswers.schoolSpec("University of California, Berkeley"),
    ),
    input,
  );
  assert.equal(input.value, "University of California, Berkeley (UC Berkeley)");
});

test("Oracle composite postal labels commit the short value and match city/state", async (t) => {
  const f = fixture(
    t,
    '<div role="region"><input name="region2" value="CA"><input name="city" value="San Leandro"><div class="geo-hierarchy-form-element">' +
      grid("postalCode", "ZIP Code") +
      "</div></div>",
  );
  const input = menu(f, ["94579, San Leandro, CA", "94579, Wrong City, CA"], {
    commitValue: (label) => label.split(",")[0],
  });
  assert.equal(await chooseAnswer(input, "94579"), input);
  assert.equal(f.w.JobsOracleControls.value(input), "94579");
});

for (const [kind, answer, label] of [
  ["city", "Cedar Bay", "Cedar Bay, Example County, CA"],
  ["postalCode", "91234", "91234, Cedar Bay, Example County, CA"],
])
  test(`Oracle ${kind} waits past a late default catalog for the requested match`, async (t) => {
    const f = fixture(
      t,
      '<div role="region"><input name="region2" value="CA">' +
        (kind === "postalCode" ? '<input name="city" value="Cedar Bay">' : "") +
        '<div class="geo-hierarchy-form-element">' +
        grid(kind, "Location") +
        "</div></div>",
    );
    const input = menu(f, []),
      terms = [],
      clicks = [];
    input.addEventListener("input", () => {
      terms.push(input.value);
      if (input.value !== answer) return;
      const box = f.doc.getElementById(input.getAttribute("aria-controls"));
      const render = (labels) => {
        box.replaceChildren(
          ...labels.map((value) => {
            const cell = f.doc.createElement("div");
            cell.setAttribute("role", "gridcell");
            cell.textContent = value;
            cell.onclick = () => {
              clicks.push(value);
              input.value = value.split(",")[0];
              input.closest(".input-row").classList.add("input-row--filled");
              input.setAttribute("aria-expanded", "false");
              box.remove();
            };
            return cell;
          }),
        );
      };
      // Opening the control starts the unfiltered request. Its response can
      // arrive after typing, before the actual query response.
      setTimeout(
        () => render(Array.from({ length: 500 }, (_, i) => `Other ${i}, CA`)),
        10,
      );
      setTimeout(() => render([label]), 50);
    });
    assert.equal(await chooseAnswer(input, answer), input);
    assert.deepEqual(terms, [answer]);
    assert.deepEqual(clicks, [label]);
    assert.equal(f.reader.field(input).raw, answer);
  });

test("Oracle administrative geography commits the short model value from a full option label", async (t) => {
  const f = fixture(
    t,
    '<div class="geo-hierarchy-form-element">' +
      grid("region1", "County") +
      "</div>",
  );
  const input = menu(f, ["Example County, CA"], {
    commitValue: (label) => label.split(",")[0],
  });
  assert.equal(await chooseAnswer(input, "Example County, CA"), input);
  assert.equal(f.reader.field(input).raw, "Example County");
  assert.equal(f.reader.state().ready, true);
});

test("Oracle waits for a remote response beyond the old debounce allowance", async (t) => {
  const f = fixture(t, grid("educationalEstablishment", "School"));
  const input = menu(f, ["Old University"]);
  input.addEventListener("input", () =>
    setTimeout(() => {
      const box = f.doc.getElementById(input.getAttribute("aria-controls"));
      const cell = f.doc.createElement("div");
      cell.setAttribute("role", "gridcell");
      cell.textContent = "New University";
      cell.onclick = () => {
        input.value = cell.textContent;
        input.setAttribute("aria-expanded", "false");
        input.closest(".input-row").classList.add("input-row--filled");
        box.remove();
      };
      box.replaceChildren(cell);
    }, 900),
  );
  assert.equal(await chooseAnswer(input, "New University"), input);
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

test("Oracle address runs street before dependent geography and commits a shared state-code equivalent", async (t) => {
  const f = fixture(
    t,
    '<input name="addressLine1"><input name="city">' + grid("region2", "State"),
  );
  const calls = [],
    input = menu(f, ["CA", "NY"]);
  const choose = f.w.JobsControlFields.chooseSpec;
  f.w.JobsControlFields.chooseSpec = async (node, spec, options) => {
    if (node) calls.push([`input[name="${node.name}"]`, spec]);
    return choose(node, spec, options);
  };
  await f.w.oracleFillContact(f.root, {
    addressData: {
      line1: "Street",
      state: "California",
      city: "City",
      postalCode: "12345",
      country: "United States",
    },
  });
  const index = (name) =>
    calls.findIndex(([selector]) => selector === `input[name="${name}"]`);
  assert(index("addressLine1") < index("region2"));
  assert(index("region2") < index("city"));
  assert.equal(input.value, "CA");
});

test("Oracle history failure does not suppress unrelated question answers", async (t) => {
  const f = fixture(t, '<div class="input-row"><input name="firstName"></div>');
  let called = false;
  f.w.oracleFillHistory = async () => {
    throw Error("School is pending");
  };
  f.w.JobsAutomatic = {
    release() {},
    advance: async () => {
      called = true;
    },
  };
  await f.w.oracleRunApplication({
    setMessage() {},
    getProfile: async () => ({}),
    ctx: {},
  });
  assert.equal(called, true);
});

test("Oracle finite-menu misses return without typing or waiting for remote search", async (t) => {
  const f = fixture(t, grid("region2", "State"));
  const input = menu(f, ["CA", "NY"]);
  let typed = false;
  input.addEventListener("input", () => {
    typed = true;
  });
  const start = Date.now();
  assert.equal(await chooseAnswer(input, "California"), null);
  assert.equal(typed, false);
  assert(Date.now() - start < 1000);
});

test("Oracle searches a declared remote picker past its default catalog", async (t) => {
  const f = fixture(t, grid("catalogItem", "Subject"));
  const input = menu(f, ["Applied Mechanics"], { listbox: true });
  input.parentElement.parentElement.setAttribute(
    "data-bind",
    "react: { props: { getOptions: getOptions } }",
  );
  const terms = [];
  input.addEventListener("input", () => {
    terms.push(input.value);
    const list = f.doc.getElementById(input.getAttribute("aria-controls"));
    const option = list.firstElementChild.cloneNode();
    option.textContent = "Mechanics";
    option.onclick = () => {
      input.value = option.textContent;
      input.setAttribute("aria-expanded", "false");
      input.closest(".input-row").classList.add("input-row--filled");
      list.remove();
    };
    list.replaceChildren(option);
  });
  assert.equal(await chooseAnswer(input, "Mechanics"), input);
  assert.deepEqual(terms, ["Mechanics"]);
  assert.equal(f.reader.scan()[0].raw, "Mechanics");
});

test("Oracle accepts a selected model with a retired field error and preserves real validation", async (t) => {
  const f = fixture(t, grid("contentItemId", "Qualification"));
  const input = menu(f, ["Certificate"], { listbox: true });
  const box = input.closest(".input-row");
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-describedby", input.id + "-error");
  input.addEventListener("click", () => {
    f.doc.querySelector('[role="option"]').addEventListener("click", () => {
      const clear = f.doc.createElement("button");
      clear.id = input.id + "-reset-button";
      input.parentElement.append(clear);
    });
  });
  assert.equal(f.reader.scan()[0].public.invalid, true);
  assert.equal(await chooseAnswer(input, "Certificate"), input);
  assert.equal(f.reader.state().ready, true);
  const error = f.doc.createElement("p");
  error.id = input.id + "-error";
  error.className = "input-row__validation";
  error.textContent = "Check this selection";
  box.append(error);
  assert.equal(f.reader.scan()[0].public.invalid, true);
  error.remove();
  box.classList.add("input-row--invalid");
  assert.equal(f.reader.scan()[0].public.invalid, true);
});

test("Oracle reads a restored half date and uses the year's own toggle when the month is filled", async (t) => {
  const f = fixture(
    t,
    '<div class="input-row"><label class="input-row__label">Start Date</label>' +
      ["month", "year"]
        .map((part) => {
          const id = part + "-startDate-1";
          return `<div class="cx-select-container"><input id="${id}" name="startDate" role="combobox" class="cx-select-input" aria-expanded="false" aria-controls="${id}-listbox">
        <button type="button" id="${id}-toggle-button" aria-controls="${id}-listbox"></button></div>`;
        })
        .join("") +
      "</div>",
  );
  const [month, year] = f.doc.querySelectorAll("input");
  month.value = "June";
  month.insertAdjacentHTML(
    "afterend",
    `<button id="${month.id}-reset-button"></button>`,
  );
  assert.deepEqual(
    Array.from(f.reader.scan(), (r) => r.raw),
    ["June", ""],
  );
  const toggle = f.doc.getElementById(year.id + "-toggle-button");
  let openings = 0;
  toggle.onclick = () => {
    const id = year.getAttribute("aria-controls");
    if (f.doc.getElementById(id)) {
      f.doc.getElementById(id).remove();
      year.setAttribute("aria-expanded", "false");
      return;
    }
    openings++;
    year.setAttribute("aria-expanded", "true");
    year.insertAdjacentHTML(
      "afterend",
      `<div role="listbox" id="${id}"><div role="option">2024</div></div>`,
    );
    f.doc.querySelector('[role="option"]').onclick = () => {
      year.value = "2024";
      toggle.click();
    };
  };
  const options = await f.w.JobsOracleControls.readOptions(year);
  assert.equal(options[0].label, "2024");
  assert.equal(year.getAttribute("aria-expanded"), "false");
  assert.equal(await chooseAnswer(year, "2024"), year);
  assert.deepEqual(
    Array.from(f.reader.scan(), (r) => r.raw),
    ["June", "2024"],
  );
  assert.equal(openings, 2);
});

test("Oracle resumes a matching education editor and adds only missing employment records", async (t) => {
  const tile = (a, b) =>
    `<article class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">${a}</div><div class="apply-flow-profile-item-tile__summary-subtitle">${b}</div></div><button class="apply-flow-profile-item-tile__edit-item-icon"></button></article>`;
  const f = fixture(
    t,
    `<div role="region" aria-label="Education"><div class="input-row"><label class="input-row__label" for="major">Major</label><input id="major" name="major" value="Physics"></div><div class="input-row"><label class="input-row__label" for="school">School</label><input id="school" name="educationalEstablishment" value="Example University"></div><button class="save-btn">Save</button></div><div role="region" aria-label="Experience">${tile("Engineer", "Existing Co")}<button class="apply-flow-profile-item-tile__new-tile">Add</button></div>`,
  );
  f.w.eval(functionBlock(adapter, "oracleFillHistory"));
  const calls = [];
  f.w.oracleFillHistoryEntry = async (region, label, entry) => {
    calls.push(entry.school || entry.company);
    const values = f.w.oracleHistoryIdentity(label, entry);
    region.querySelector(".save-btn").onclick = () => {
      region.querySelector(".save-btn").remove();
      region.insertAdjacentHTML("afterbegin", tile(...values));
    };
    return true;
  };
  f.doc.querySelector(".apply-flow-profile-item-tile__new-tile").onclick = () =>
    f.doc
      .querySelector('[aria-label="Experience"]')
      .insertAdjacentHTML(
        "beforeend",
        '<div class="input-row"><label class="input-row__label" for="job">Job Title</label><input id="job" value="Developer"></div><button class="save-btn">Save</button>',
      );
  const profile = {
    educationData: [{ fieldOfStudy: "Physics", school: "Example University" }],
    jobData: [
      { company: "Existing Co", jobTitle: "Engineer" },
      { company: "Missing Co", jobTitle: "Developer" },
    ],
  };
  assert.equal(await f.w.oracleFillHistory(f.root, profile, () => true), true);
  assert.deepEqual(calls, ["Example University", "Missing Co"]);
  assert.equal(await f.w.oracleFillHistory(f.root, profile, () => true), true);
  assert.equal(calls.length, 2);
});

test("Oracle unrelated open education editor does not block missing work records", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="Education"><input name="major" value="Other"><button class="save-btn"></button></div><div role="region" aria-label="Experience"><button class="apply-flow-profile-item-tile__new-tile">Add</button></div>',
  );
  let called = false;
  f.doc.querySelector(".apply-flow-profile-item-tile__new-tile").onclick = () =>
    f.doc
      .querySelector('[aria-label="Experience"]')
      .insertAdjacentHTML(
        "beforeend",
        '<button class="save-btn">Save</button>',
      );
  f.w.eval(functionBlock(adapter, "oracleFillHistory"));
  f.w.oracleFillHistoryEntry = async () => {
    called = true;
    throw Error("Unsupported required field");
  };
  assert.equal(
    await f.w.oracleFillHistory(
      f.root,
      {
        educationData: [{ school: "Example", fieldOfStudy: "Physics" }],
        jobData: [{ company: "Company", jobTitle: "Engineer" }],
      },
      () => true,
    ),
    false,
  );
  assert.equal(called, true);
});

test("Oracle history identities strip only a date range and preserve the company", (t) => {
  const f = fixture(t);
  const entry = { jobTitle: "Engineer", company: "Example" };
  assert.equal(
    f.w.oracleHistoryMatches("Experience", entry, [
      "Engineer",
      "Example\n10/2025 - 12/2025",
    ]),
    true,
  );
  assert.equal(
    f.w.oracleHistoryMatches("Experience", entry, [
      "Engineer",
      "Example Consulting\n10/2025 - 12/2025",
    ]),
    false,
  );
});

test("Oracle month commits before its shared date row can become filled", async (t) => {
  const f = fixture(t, grid("startDate", "Start Date"));
  const input = menu(f, ["October"]);
  input.id = "month-startDate-1";
  input.addEventListener("click", () => {
    const cell = f.doc.querySelector('[role="gridcell"]');
    if (cell)
      cell.onclick = () => {
        input.value = "October";
        input.setAttribute("aria-expanded", "false");
        cell.parentElement.remove();
      };
  });
  const start = Date.now();
  assert.equal(await chooseAnswer(input, "October"), input);
  assert.equal(f.w.JobsOracleControls.value(input), "October");
  assert(Date.now() - start < 1000);
  assert.equal(
    input.closest(".input-row").classList.contains("input-row--filled"),
    false,
  );
  input.value = "November";
  input.dispatchEvent(new f.w.Event("input", { bubbles: true }));
  assert.equal(f.w.JobsOracleControls.value(input), "");
});

test("Oracle optional race choices use exact Profile facts and preserve existing selections", async (t) => {
  const f = fixture(
    t,
    '<div role="group" aria-label="Select the races you identify with."><label for="asian">Asian</label><input type="checkbox" id="asian"><label for="white">White</label><input type="checkbox" id="white"></div>',
  );
  await f.w.oracleFillDemographics(
    f.root,
    { employmentData: { ethnicity: "Asian" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#asian").checked, true);
  assert.equal(f.doc.querySelector("#white").checked, false);
  await f.w.oracleFillDemographics(
    f.root,
    { employmentData: { ethnicity: "White" } },
    () => true,
  );
  assert.equal(f.doc.querySelector("#white").checked, false);
});

test("Oracle race aliases use the shared rule inside the labelled group and honor cancellation", async (t) => {
  const f = fixture(
    t,
    '<div role="group" aria-label="Select the races you identify with."><div><label for="asian">Asian or Asian American</label><input type="checkbox" id="asian"></div><div><label for="white">White / Caucasian</label><input type="checkbox" id="white"></div></div><label for="outside">Asian</label><input type="checkbox" id="outside">',
  );
  await f.w.oracleFillDemographics(
    f.root,
    { employmentData: { ethnicity: "Asian" } },
    () => false,
  );
  assert.equal(f.doc.querySelector("input:checked"), null);
  await f.w.oracleFillDemographics(
    f.root,
    { employmentData: { ethnicity: "Asian" } },
    () => true,
  );
  assert.deepEqual(
    [...f.doc.querySelectorAll("input")].map((node) => node.checked),
    [true, false, false],
  );
});

test("Oracle waits for cells added after a non-busy catalog shell", async (t) => {
  const f = fixture(t, grid("region2", "State"));
  const input = menu(f, []);
  input.addEventListener("click", () => {
    const box = f.doc.getElementById(input.getAttribute("aria-controls"));
    setTimeout(() => {
      const cell = f.doc.createElement("div");
      cell.setAttribute("role", "gridcell");
      cell.textContent = "Massachusetts";
      cell.onclick = () => {
        input.value = cell.textContent;
        input.closest(".input-row").classList.add("input-row--filled");
        input.setAttribute("aria-expanded", "false");
        box.remove();
      };
      box.append(cell);
    }, 80);
  });
  assert.equal(await chooseAnswer(input, "Massachusetts"), input);
  assert.equal(f.reader.scan()[0].raw, "Massachusetts");
});

test("Oracle catalogs already showing the requested label do not retype it or wait for a new page", async (t) => {
  const f = fixture(t, grid("groupRef", "Select a division"));
  const input = menu(f, ["North", "South"], { listbox: true });
  const edits = [];
  input.addEventListener("input", () => edits.push(input.value));
  const found = await f.w.JobsOracleControls.readOptions(input, () => true, {
    answer: "North",
  });
  assert.deepEqual(edits, []);
  assert.deepEqual(
    Array.from(found, (option) => option.label),
    ["North", "South"],
  );
  assert.equal(input.value, "");
});

test("Oracle remote reads search despite initial results and retain results before clearing text", async (t) => {
  const f = fixture(t, grid("city", "City"));
  const input = menu(f, ["Albany"]);
  const terms = [];
  input.addEventListener("input", () => {
    terms.push(input.value);
    const cell = f.doc.querySelector('[role="gridcell"]');
    cell.textContent = input.value ? "Boston, Suffolk, MA" : "Albany";
  });
  const found = await f.w.JobsOracleControls.readOptions(input, () => true, {
    answer: "Boston",
  });
  assert.deepEqual(terms, ["Boston", ""]);
  assert.deepEqual(
    Array.from(found, (option) => option.label),
    ["Boston, Suffolk, MA"],
  );
  assert.equal(f.w.JobsOracleControls.cachedOptions(input), found);
  assert.equal(f.w.JobsOracleControls.value(input), "");
});

test("Oracle geography accepts intermediate administrative levels but still checks known facts and ambiguity", (t) => {
  const f = fixture(t);
  for (const [kind, answer, city, labels] of [
    ["city", "Boston", "", ["Boston, MA", "Boston, Suffolk, MA"]],
    [
      "postalCode",
      "02110",
      "Boston",
      ["02110, Boston, MA", "02110, Boston, Suffolk, MA"],
    ],
  ]) {
    const spec = f.w.JobsProfileAnswers.knownSpec("Address", answer, {
      geography: { kind, state: "MA", city },
    });
    for (const label of labels) assert.equal(spec.equals(label, answer), true);
    assert.equal(spec.equals(labels[1].replace("MA", "CA"), answer), false);
    if (kind === "postalCode")
      assert.equal(
        spec.equals(labels[1].replace("Boston", "Cambridge"), answer),
        false,
      );
    assert.equal(f.w.JobsOptionMatch.pick(labels, spec), null);
  }
});

test("Oracle employer location uses the shared history facts for its optional fields", async (t) => {
  const f = fixture(
    t,
    grid("countryCode", "Employer Country", false) +
      '<div class="input-row"><label class="input-row__label" for="employerCity">Employer City</label><input id="employerCity" name="employerCity"></div>',
  );
  menu(f, ["Canada", "United States"]);
  assert.equal(
    await f.w.oracleFillHistoryEntry(f.root, "Experience", {
      location: "Boston, MA",
    }),
    true,
  );
  assert.equal(
    f.doc.querySelector('[name="countryCode"]').value,
    "United States",
  );
  assert.equal(f.doc.querySelector('[name="employerCity"]').value, "Boston");
});

test("Oracle listbox catalogs commit the selected option and refuse duplicate visible labels", async (t) => {
  for (const duplicate of [false, true]) {
    const f = fixture(t, grid("region2", "State"));
    const input = menu(f, duplicate ? ["North", "North"] : ["South", "North"], {
      listbox: true,
    });
    const edits = [];
    input.addEventListener("input", () => edits.push(input.value));
    assert.equal(await chooseAnswer(input, "North"), duplicate ? null : input);
    assert.deepEqual(edits, []);
    assert.equal(f.reader.field(input).raw, duplicate ? "" : "North");
  }
});

test("Oracle contact selects the Profile city and state from same-code postal results before dependent address fields exist", async (t) => {
  const f = fixture(
    t,
    '<div class="geo-hierarchy-form-element">' +
      grid("postalCode", "Postal Code") +
      "</div>",
  );
  const candidates = [
    "91234, Other City, Central County, CA",
    "91234, Cedar Bay, West County, NY",
    "91234, Cedar Bay, West County, CA",
  ];
  const clicks = [];
  const input = menu(f, candidates, {
    commitValue: (label) => {
      clicks.push(label);
      return label.split(",")[0];
    },
  });
  const address = {
    postalCode: "91234",
    city: "Cedar Bay",
    state: "California",
    country: "United States",
  };
  await f.w.oracleFillContact(f.root, { addressData: address });
  assert.deepEqual(clicks, [candidates[2]]);
  assert.equal(f.reader.field(input).raw, "91234");
  const spec = f.w.JobsProfileAnswers.postalPlaceSpec(address),
    pick = (labels) => f.w.JobsOptionMatch.pick(labels, spec);
  assert.equal(
    pick([candidates[2], "91234, Cedar Bay, East County, CA"]),
    null,
  );
  assert.equal(pick(["91234, Cedar Bay, CA, Canada"]), null);
  const fromPage = f.w.JobsProfileAnswers.knownSpec(
    "ZIP Code",
    address.postalCode,
    {
      geography: { kind: "postalCode", ...address },
    },
  );
  for (const rule of [spec, fromPage]) {
    assert.equal(rule.equals("91234, Cedar Bay, West County, CA, USA"), true);
    assert.equal(
      rule.equals("91234, Cedar Bay, West County, CA, Canada"),
      false,
    );
    assert.equal(rule.equals("91234, Cedar Bay, West County, NY, USA"), false);
  }
});

test("Oracle street writes wait for the framework to acknowledge a delayed address", async (t) => {
  const f = fixture(t, grid("addressLine1", "Address", false));
  const input = f.doc.querySelector("input");
  input.classList.add("cx-select-input--auto-suggest");
  input.addEventListener("focusout", () =>
    f.w.setTimeout(
      () => input.closest(".input-row").classList.add("input-row--filled"),
      35,
    ),
  );
  assert.equal(await chooseAnswer(input, "14 Example Lane"), input);
  assert.equal(f.reader.field(input).raw, "14 Example Lane");
});

test("Oracle groups screening checkboxes by their question and preserves independent declarations", async (t) => {
  const group = (key, count, required) =>
    `<div role="group" class="input-row input-row--radiogroup" aria-labelledby="${key}-label"><div class="input-row__label ${required ? "input-row__label--required" : ""}" id="${key}-label">${key}</div>${Array.from({ length: count }, (_, i) => `<div><input type="checkbox" class="input-row__hidden-control" id="${key}-${i}"><label for="${key}-${i}">Option ${i}</label></div>`).join("")}</div>`;
  const f = fixture(
    t,
    '<div class="apply-flow-block--disqualification-questions">' +
      group("Studies", 32, true) +
      group("Source", 14, true) +
      group("Extras", 3, false) +
      '</div><label><input type="checkbox" required>Independent declaration</label>',
  );
  const rows = f.reader.scan();
  assert.deepEqual(
    Array.from(rows, (r) => [
      r.public.question,
      r.public.type,
      r.public.required,
    ]),
    [
      ["Studies", "select-multiple", true],
      ["Source", "select-multiple", true],
      ["Extras", "select-multiple", false],
      ["Independent declaration", "checkbox", true],
    ],
  );
  assert.deepEqual(
    Array.from(rows.slice(0, 3), (r) => r.public.options.length),
    [32, 14, 3],
  );
  await f.reader.apply(rows[0], [
    rows[0].public.options[3].value,
    rows[0].public.options[9].value,
  ]);
  assert.deepEqual(
    [...f.doc.querySelectorAll("input:checked")].map((n) => n.id),
    ["Studies-3", "Studies-9"],
  );
  assert.equal(f.reader.state().ready, false);
});

test("Oracle location multi-select reads committed pills, preserves them and distinguishes optional from required", async (t) => {
  for (const required of [false, true]) {
    const f = fixture(
      t,
      `<div class="input-row"><label for="office" class="input-row__label ${required ? "input-row__label--required" : ""}">Office</label><input class="cx-multi-select-input" id="office" role="combobox" aria-controls="locations" aria-expanded="false"><ul class="cx-multi-select-pill__values"></ul></div>`,
    );
    f.w.eval(await read("src/custom/aria-controls.js"));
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

test("Oracle option reads wait for each multi-select popup to close and preserve a menu already open", async (t) => {
  const f = fixture(
    t,
    ["preferred", "excluded"]
      .map(
        (id) => `
    <div class="input-row">
      <label class="input-row__label" for="${id}">${id} site</label>
      <input class="cx-multi-select-input" id="${id}" role="combobox"
        aria-controls="${id}-list" aria-expanded="false">
      <button type="button" id="button-${id}" aria-controls="${id}-list">Toggle</button>
      <ul class="cx-multi-select-pill__values"></ul>
    </div>
    <ul id="${id}-list" role="listbox" hidden><li role="option">${id} office</li></ul>`,
      )
      .join(""),
  );
  const readers = ["preferred", "excluded"].map((id) => {
    const input = f.doc.getElementById(id);
    const popup = f.doc.getElementById(id + "-list");
    const toggle = f.doc.getElementById("button-" + id);
    toggle.onclick = () => {
      if (input.getAttribute("aria-expanded") === "true") {
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-controls");
        setTimeout(() => {
          popup.hidden = true;
        }, 20);
      } else {
        input.setAttribute("aria-controls", popup.id);
        input.setAttribute("aria-expanded", "true");
        popup.hidden = false;
      }
    };
    return { input, popup, toggle };
  });
  for (const { input, popup } of readers) {
    const result = await f.reader.readOptions(f.reader.field(input));
    assert.deepEqual(
      Array.from(result, (option) => option.label),
      [input.id + " office"],
    );
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(popup.hidden, true);
  }
  const { input, popup, toggle } = readers[0];
  toggle.click();
  const found = await f.reader.readOptions(f.reader.field(input));
  assert.equal(found.length, 1);
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.equal(popup.hidden, false);
});

test("Oracle does not report freshly read options if its popup cannot close", async (t) => {
  const f = fixture(t);
  const input = menu(f, ["Example"]);
  const until = f.w.JobsDOMWait.until;
  f.w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 30 });
  input.addEventListener(
    "keydown",
    (event) => event.stopImmediatePropagation(),
    true,
  );
  const result = await f.w.JobsOracleControls.readOptions(input);
  assert.equal(result.length, 0);
  assert.equal(f.w.JobsOracleControls.cachedOptions(input).length, 0);
  assert.equal(input.getAttribute("aria-expanded"), "true");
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

test("Oracle leaves an unidentified imported job for review without creating a duplicate", async (t) => {
  const f = fixture(
    t,
    '<div role="region" aria-label="Work Experience "><article class="apply-flow-profile-item-tile apply-flow-profile-item-tile--invalid"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">Unnamed Job Title</div><div class="apply-flow-profile-item-tile__summary-validation">Fields to fix: 1</div><button class="apply-flow-profile-item-tile__edit-item-icon"></button></div></article><button class="apply-flow-profile-item-tile__new-tile">ADD EXPERIENCE</button></div>',
  );
  let clicks = 0;
  f.root.addEventListener("click", () => clicks++);
  const result = await f.w.oracleFillApplication(f.root, {
    jobData: [{ company: "Example Co", jobTitle: "Developer" }],
  });
  assert.equal(result?.hold, "oracle_history_pending");
  assert.equal(clicks, 0);
});

test("Oracle discovers Work Experience by its scoped Add action and verifies the saved record", async (t) => {
  const f = fixture(
    t,
    '<section role="region" aria-label="Profile"><section role="region" aria-label="Work Experience "><button class="apply-flow-profile-item-tile__new-tile">ADD EXPERIENCE</button></section></section>',
  );
  const r = f.doc.querySelector('[aria-label="Work Experience "]'),
    button = r.querySelector("button");
  let adds = 0,
    saves = 0;
  button.onclick = () => {
    adds++;
    r.insertAdjacentHTML(
      "beforeend",
      '<div class="editor"><label>Employer<input name="employerName" required></label><label>Title<input name="jobTitle" required></label><button class="save-btn">Save</button></div>',
    );
    r.querySelector(".save-btn").onclick = () => {
      saves++;
      const job = r.querySelector('[name="jobTitle"]').value,
        co = r.querySelector('[name="employerName"]').value;
      r.querySelector(".editor").remove();
      r.insertAdjacentHTML(
        "beforeend",
        `<div class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title">${job}</div><div class="apply-flow-profile-item-tile__summary-subtitle">${co}</div></div></div>`,
      );
    };
  };
  const profile = {
    jobData: [
      { jobTitle: "Developer", company: "Example One" },
      { jobTitle: "Developer", company: "Example Two" },
    ],
  };
  for (let i = 0; i < 2; i++)
    assert.equal(await f.w.oracleFillHistory(f.root, profile), true);
  assert.deepEqual([adds, saves], [2, 2]);
});

for (const [name, question, listbox, count, autocomplete] of [
  ["topicRef", "Choose a course", true, 500],
  ["teamRef", "Preferred department", false, 500],
  ["awardRef", "Award issuer", false, 3, "both"],
  ["termRef", "Preferred term", true, 3],
]) {
  test("Oracle searches beyond initial choices for " + question, async (t) => {
    const f = fixture(t, grid(name, question));
    const input = menu(
      f,
      Array.from({ length: count }, (_, i) => "Other " + i),
      { listbox },
    );
    if (autocomplete) input.setAttribute("aria-autocomplete", autocomplete);
    const terms = [],
      target = "Applied Sciences";
    input.addEventListener("input", () => {
      terms.push(input.value);
      if (input.value !== target) return;
      const box = f.doc.getElementById(input.getAttribute("aria-controls"));
      const result = box.firstElementChild.cloneNode();
      result.textContent = target;
      result.onclick = () => {
        input.value = target;
        input.setAttribute("aria-expanded", "false");
        input.closest(".input-row").classList.add("input-row--filled");
        box.remove();
      };
      box.replaceChildren(result);
    });
    const found = await f.w.JobsOracleControls.readOptions(input, () => true, {
      answer: target,
    });
    assert.equal(found.length, 1);
    assert.equal(found[0].label, target);
    assert.equal(input.value, "");
    assert.equal(await chooseAnswer(input, target), input);
    assert.equal(f.reader.scan()[0].raw, target);
    assert.deepEqual(terms, [target, "", target]);
  });
}
test("Oracle respects a fixed list even if the field used to be a search field", async (t) => {
  const f = fixture(t, grid("city", "Preferred track"));
  const input = menu(f, ["First", "Second"], { listbox: true });
  input.setAttribute("aria-autocomplete", "none");
  let edits = 0;
  input.addEventListener("input", () => edits++);
  const until = f.w.JobsDOMWait.until;
  f.w.JobsDOMWait.until = (read, opts) => until(read, { ...opts, timeout: 60 });
  assert.equal(await chooseAnswer(input, "Third"), null);
  assert.equal(edits, 0);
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
for (const [id, title] of [
  ["interest_82", "Which track?"],
  ["project_1", "Choose a project"],
]) {
  test(
    "Oracle filters a multi-select past its initial page for " + title,
    async (t) => {
      const f = fixture(
        t,
        `<div class="input-row"><label class="input-row__label" for="${id}">${title}</label><input class="cx-multi-select-input" id="${id}" role="combobox" aria-autocomplete="list" aria-controls="choices" aria-expanded="false"><ul class="cx-multi-select-pill__values"></ul></div>`,
      );
      const input = f.doc.querySelector("input"),
        pills = f.doc.querySelector("ul");
      let clicks = 0,
        terms = [];
      const render = () => {
        const box = f.doc.getElementById("choices");
        const opt = f.doc.createElement("li");
        const label = input.value === "Studio" ? "Studio" : "Unrelated";
        opt.textContent = label;
        opt.setAttribute("role", "option");
        opt.onclick = () => {
          clicks++;
          const pill = f.doc.createElement("li");
          pill.textContent = label;
          pills.append(pill);
          box.remove();
          input.value = "";
          input.setAttribute("aria-expanded", "false");
        };
        box.replaceChildren(opt);
      };
      input.onclick = () => {
        if (f.doc.getElementById("choices")) return;
        input.setAttribute("aria-expanded", "true");
        f.root.insertAdjacentHTML(
          "beforeend",
          '<ul id="choices" role="listbox"></ul>',
        );
        render();
      };
      input.oninput = () => {
        terms.push(input.value);
        render();
      };
      input.onkeydown = (e) => {
        if (e.key === "Escape") {
          input.setAttribute("aria-expanded", "false");
          f.doc.getElementById("choices")?.remove();
        }
      };
      const row = f.reader.field(input);
      await f.reader.apply(row, ["Studio"]);
      assert.equal(clicks, 1);
      assert.deepEqual(terms, ["Studio"]);
      assert.deepEqual(Array.from(f.reader.field(input).raw), ["Studio"]);
    },
  );
}

test("Oracle uses the phone prefix widget even for a renamed contact prompt", async (t) => {
  const f = phoneFixture(t);
  f.root.querySelector("label").textContent = "Alternate callback";
  f.mountPrefix();
  f.selectPrefix();
  const row = f.reader.field(f.phone);
  await f.reader.apply(row, "2025550136");
  assert.deepEqual(f.writes, [true]);
  assert.equal(f.phone.value, "(202) 555-0136");
});
