import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { readModule } from "./helpers/module-source.mjs";

const scripts = await Promise.all(
  ["control-fields", "form-pipeline"].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
const shared = await Promise.all(
  ["answer-helpers", "dom-controls"].map((name) =>
    readModule(
      new URL(`../source/content/shared/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
const adapter = await readModule(
  new URL("../source/content/adapters/successfactors.js", import.meta.url),
  "utf8",
);
function fixture(t, html) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://fixture.successfactors.com/apply",
  });
  const w = dom.window;
  for (const code of [...scripts, ...shared, adapter]) w.eval(code);
  const wait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    wait(read, { ...options, timeout: 80, interval: 5 });
  t.after(() => w.close());
  return w;
}
const row = (id, company = "") =>
  `<div id="sectionComponent${id}"><label>Company<input name="company" value="${company}"></label><label>Title<input name="title"></label><div role="button" title="Delete Row"></div></div>`;
test("existing SuccessFactors history survives empty Profiles, reorder and retry", async (t) => {
  const w = fixture(
    t,
    `<div><button class="topBar"><span>Work</span></button></div><div id="sectionContent">${row(1, "Beta")}${row(2, "Manual")}${row(3, "Alpha")}<div role="button" title="Add new"></div></div>`,
  );
  let deleted = 0,
    added = 0;
  w.document.querySelectorAll('[title="Delete Row"]').forEach(
    (button) =>
      (button.onclick = () => {
        deleted++;
        button.parentNode.remove();
      }),
  );
  w.document.querySelector('[title="Add new"]').onclick = () => added++;
  const fill = (entries) =>
    w.successfactorsAddRows(
      "span/text()='Work'",
      entries,
      (entry, scope) =>
        ["company", "title"].map((name) => ({
          name,
          answer: entry[name],
          find: scope + "//input[@name='" + name + "']",
        })),
      { company: "company", title: "title" },
    );
  await fill([]);
  const entries = [
    { company: "Alpha", title: "Engineering" },
    { company: "Beta", title: "Research" },
  ];
  for (let i = 0; i < 2; i++) await fill(entries);
  assert.equal(deleted, 0);
  assert.equal(added, 0);
  assert.deepEqual(
    [...w.document.querySelectorAll('input[name="title"]')].map(
      (el) => el.value,
    ),
    ["Research", "", "Engineering"],
  );
});
const slot = (content) =>
  `<label>Resume</label><div id="resume">${content}</div>`;
const remove = '<span role="button" class="removeAttachments">Remove</span>';
const add = '<span role="button" class="addAttachments">Add</span>';
const resume = { fileName: "bound.pdf", resumeBase64: "JVBERg==" };
test("SuccessFactors preserves an existing attachment and requests review if its name differs", async (t) => {
  for (const name of ["bound.pdf", "other.pdf"]) {
    const w = fixture(t, slot(`<a>${name}</a>${remove}${add}`));
    let clicks = 0;
    w.document.addEventListener("click", () => clicks++);
    const result = await w.successfactorsUploadResume(resume);
    assert.equal(!!result?.hold, name !== "bound.pdf");
    assert.equal(clicks, 0);
  }
});
test("SuccessFactors uses the newly opened picker and requires acknowledgement in the resume slot", async (t) => {
  for (const complete of [false, true]) {
    const w = fixture(
      t,
      `<input type="file" class="fileUpload" id="other"><div class="successBG">Previous file</div>${slot(add)}`,
    );
    w.document.querySelector(".addAttachments").onclick = () =>
      w.document.body.insertAdjacentHTML(
        "beforeend",
        '<input id="new" type="file" class="fileUpload">',
      );
    let target;
    w.jobsUploadResume = (file, find) => {
      target = find().id;
      if (complete)
        w.document
          .querySelector("#resume")
          .insertAdjacentHTML("beforeend", `<a>${file.fileName}</a>${remove}`);
    };
    const result = await w.successfactorsUploadResume(resume);
    assert.equal(target, "new");
    assert.equal(!!result?.hold, !complete);
  }
});
test("a SuccessFactors draft Save button cannot enter the guarded Submit path", async (t) => {
  for (const includeSubmit of [false, true]) {
    const w = fixture(
      t,
      `<span role="button" id="saveBtn">Save</span>${includeSubmit ? '<span role="button" id="submitBtn">Submit</span>' : ""}`,
    );
    w.jobsWaitForXPathNodes = () => new Promise(() => {});
    w.jobsWaitAndClick = async () => true;
    w.jobsReportJobTitle = async () => {};
    const options = new Promise(
      (resolve) => (w.JobsAutomatic = { advance: resolve }),
    );
    await w.successfactorsRunApplication({
      getProfile: async () => ({}),
      setMessage: () => {},
      autofillSettings: { autoSubmit: true },
    });
    const received = await options;
    assert.equal(received.action, includeSubmit ? "submit" : "fill");
    assert.equal(received.target?.id, includeSubmit ? "submitBtn" : undefined);
  }
});
test("a replaced or disabled button stops an in-flight press before more events are sent", (t) => {
  for (const cause of ["blur", "pointerdown", "disabled"]) {
    const w = fixture(t, "<input><button>Continue</button>");
    const button = w.document.querySelector("button"),
      input = w.document.querySelector("input"),
      events = [];
    for (const name of [
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ])
      button.addEventListener(name, () => events.push(name));
    if (cause === "blur") {
      input.focus();
      input.onblur = () => button.replaceWith(button.cloneNode(true));
    }
    if (cause === "pointerdown")
      button.addEventListener("pointerdown", () =>
        button.setAttribute("aria-disabled", "true"),
      );
    if (cause === "disabled") {
      button.disabled = true;
      assert.equal(w.JobsPageActions.click(button), false);
    }
    assert.equal(w.JobsPageActions.press(button), false);
    assert.deepEqual(events, cause === "pointerdown" ? ["pointerdown"] : []);
  }
});

test("Workday keeps a restored panel coupled to the right employer while filling missing fields", async (t) => {
  const adapter = await readModule(
    new URL("../source/content/adapters/workday.js", import.meta.url),
    "utf8",
  );
  const panel = (n, name) =>
    `<div data-automation-id="workExperience-${n}"><label>Company<input name="companyName" value="${name}"></label><label>Job title<input name="jobTitle"></label></div>`;
  const w = fixture(
    t,
    `<div aria-labelledby="Work-section">${panel(1, "Second")}${panel(2, "First")}</div>`,
  );
  w.eval(adapter);
  const entries = ["First", "Second"].map((company) => ({
    company,
    jobTitle: "Role " + company,
  }));
  for (let i = 0; i < 2; i++) await w.workdayFillEmploymentHistory(entries);
  assert.deepEqual(
    [...w.document.querySelectorAll("input")].map((node) => node.value),
    ["Second", "Role Second", "First", "Role First"],
  );
});
test("Dayforce preserves saved records and an open editor, and confirms a newly saved row before continuing", async (t) => {
  const adapter = await readModule(
    new URL("../source/content/adapters/dayforce.js", import.meta.url),
    "utf8",
  );
  const record = (company, title) =>
    `<div test-id="workhistory-record"><span>${company}</span><span>${title}</span><button test-id="workHistory-delete-button">Delete</button></div>`;
  const w = fixture(
    t,
    `${record("First", "Role")}<button test-id="add-workhistory-record">Add</button>`,
  );
  w.eval(adapter);
  const doc = w.document,
    add = doc.querySelector('[test-id="add-workhistory-record"]');
  let added = 0;
  add.onclick = () => {
    added++;
    doc.body.insertAdjacentHTML(
      "beforeend",
      '<form id="workHistory-7"><label>Employer<input id="name"></label><button type="button" test-id="workHistory-update-button">Save</button></form>',
    );
    doc.querySelector("form button").onclick = () => {
      const name = doc.querySelector("#name").value;
      doc.querySelector("form").remove();
      doc.body.insertAdjacentHTML("beforeend", record(name, "Role"));
    };
  };
  const fill = (entries) =>
    w.dayforceFillRecords(
      "workHistory",
      "workhistory",
      entries,
      ["company", "jobTitle"],
      (entry, index) => {
        assert.equal(index, "7");
        return [{ name: "employer", find: "#name", answer: entry.company }];
      },
    );
  const entries = ["First", "Second"].map((company) => ({
    company,
    jobTitle: "Role",
  }));
  await fill([]);
  await fill(entries);
  await fill(entries);
  assert.equal(added, 1);
  assert.equal(
    doc.querySelectorAll('[test-id="workhistory-record"]').length,
    2,
  );
  add.click();
  doc.querySelector("#name").value = "Manual entry";
  assert.ok((await fill(entries)).hold);
  assert.equal(doc.querySelector("#name").value, "Manual entry");
});
