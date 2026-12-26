import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";

const source = await formSource(
  [
    "source/content/shared/dom-controls.js",
    "source/content/shared/account-step.js",
    "source/content/adapters/successfactors.js",
    "source/content/adapters/dayforce.js",
  ],
  {
    doubles: {
      "automatic-fill": ["JobsAutomatic"],
      "source/content/shared/runtime-messages.js": ["jobsReportJobTitle"],
      "source/content/shared/account-step.js": ["runAccountStep"],
      "source/content/shared/dom-controls.js": [
        "jobsWaitForXPathNodes",
        "jobsWaitAndClick",
      ],
    },
  },
);
function fixture(t, html) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://fixture.successfactors.com/apply?company=fixture",
  });
  const w = dom.window;
  w.eval(source);
  const wait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    wait(read, { ...options, timeout: 80, interval: 5 });
  t.after(() => w.close());
  return w;
}

test("SuccessFactors registration uses the resolved Profile email and declines preselected subscriptions", async (t) => {
  for (const [useProfileEmail, marketingConsent, expectedEmail, subscribed] of [
    [true, "no", "profile@example.test", false],
    [false, "yes", "login@example.test", true],
    [false, undefined, "login@example.test", true],
  ]) {
    const w = fixture(
      t,
      `<form>
        <input id="fbclc_userName" type="text" autocomplete="off">
        <input id="fbclc_emailConf" type="text" autocomplete="off">
        <input id="fbclc_pwd" type="password">
        <input id="fbclc_pwdConf" type="password">
        <input id="fbclc_emailEnabled" type="checkbox" checked>
        <input id="fbclc_campaignEmailEnabled" type="checkbox" checked>
        <input id="terms" type="checkbox" required checked>
        <button type="button" id="fbclc_createAccountButton">Create Account</button>
      </form>`,
    );
    w.jobsWaitForXPathNodes = (selector) =>
      selector.includes("userName")
        ? Promise.resolve(true)
        : new Promise(() => {});
    w.jobsWaitAndClick = () => new Promise(() => {});
    const step = new Promise((resolve) => (w.runAccountStep = resolve));
    const input = (id) => w.document.getElementById(id);
    const emailNotice = input("fbclc_emailEnabled");
    const changes = [];
    emailNotice.addEventListener("change", () =>
      changes.push(emailNotice.checked),
    );

    await w.successfactorsRunApplication({
      getProfile: async () => ({
        nameData: {},
        addressData: {},
        contactData: { email: "profile@example.test" },
        applicationData: { marketingConsent },
      }),
      setMessage() {},
      accountSettings: {
        useProfileEmail,
        accountEmail: useProfileEmail ? "" : "login@example.test",
        accountPassword: "fixture-password",
      },
      autofillSettings: {},
    });
    const registration = await step;
    assert.equal(registration.email, expectedEmail);
    await registration.fill(() => true);
    assert.equal(input("fbclc_userName").value, expectedEmail);
    assert.equal(input("fbclc_emailConf").value, expectedEmail);
    assert.equal(input("fbclc_pwdConf").value, "fixture-password");
    assert.equal(emailNotice.checked, subscribed);
    assert.equal(input("fbclc_campaignEmailEnabled").checked, subscribed);
    assert.equal(input("terms").checked, true);
    assert.deepEqual(changes, subscribed ? [] : [false]);
  }
});

test("SuccessFactors registration uses the Profile country on a localized native select", async (t) => {
  for (const [country, selected, expected] of [
    ["United States of America", "", "US"],
    ["United Kingdom", "", "GB"],
    ["United States of America", "GB", "GB"],
    ["United States of America", "", "840"],
    ["", "", ""],
  ]) {
    const olderList = expected === "840";
    const w = fixture(
      t,
      `<form lang="zh-CN">
      <label for="fbclc_country">居住国家/地区 *</label>
      <select id="fbclc_country" required>
        <option value="">- 选择 -</option>
        ${olderList ? '<option value="840">United States</option>' : '<option value="US">??</option>'}
        <option value="GB">??</option>
        <option value="CN">??</option>
      </select>
      <button type="button" id="fbclc_createAccountButton">创建帐户</button>
    </form>`,
    );
    w.jobsWaitForXPathNodes = (selector) =>
      selector.includes("userName")
        ? Promise.resolve(true)
        : new Promise(() => {});
    w.jobsWaitAndClick = () => new Promise(() => {});
    const step = new Promise((resolve) => (w.runAccountStep = resolve));
    const select = w.document.querySelector("#fbclc_country");
    select.value = selected;
    const changes = [];
    select.addEventListener("change", () => changes.push(select.value));
    await w.successfactorsRunApplication({
      getProfile: async () => ({
        nameData: {},
        addressData: { country },
        contactData: {},
      }),
      setMessage() {},
      accountSettings: {},
      autofillSettings: {},
    });
    await (await step).fill(() => true);
    assert.equal(select.value, expected, country);
    assert.deepEqual(changes, selected !== expected ? [expected] : [], country);
  }
});

test("SuccessFactors checks the registration privacy receipt before reporting ready", async (t) => {
  const notice =
    "Consent to process applicant data. ".repeat(730) +
    "End of privacy notice.";
  for (const scenario of [
    "accepted",
    "unrecorded",
    "declined",
    "changed",
    "missing-country",
  ]) {
    const missingCountry = scenario === "missing-country";
    const w = fixture(
      t,
      `<form>
      <input id="fbclc_userName" value="fixture@example.test">
      <input id="fbclc_pwd" type="password" value="fixture-password">
      ${missingCountry ? '<label>Country of residence <select id="fbclc_country" required><option value="">Select</option></select></label>' : ""}
      <input id="fbclc_dpcsId" type="hidden" value="${missingCountry ? "42" : ""}">
      <a id="dataPrivacyId" aria-haspopup="dialog" role="button">Read and accept the data privacy statement.</a>
      <button type="button" id="fbclc_createAccountButton">Create Account</button>
    </form>`,
    );
    const doc = w.document;
    const clicks = [];
    doc.querySelector("#dataPrivacyId").onclick = () => {
      clicks.push("open");
      w.setTimeout(() => {
        doc.body.insertAdjacentHTML(
          "beforeend",
          `<div role="dialog">
          <div class="dpcs2DialogContent"></div>
          <button type="button" id="dlgButton_42:">Accept</button>
          <button type="button" id="dlgButton_43:">Decline</button>
        </div>`,
        );
        const dialog = doc.querySelector('[role="dialog"]');
        dialog.querySelector(".dpcs2DialogContent").innerText = notice;
        dialog.querySelector("button").onclick = () => {
          clicks.push("accept");
          dialog.remove();
          if (scenario === "accepted")
            w.setTimeout(
              () => (doc.querySelector("#fbclc_dpcsId").value = "42"),
              0,
            );
        };
      }, 0);
    };
    doc.querySelector("#fbclc_createAccountButton").onclick = () =>
      clicks.push("create-account");
    w.chrome = {
      runtime: {
        sendMessage: async (message) => {
          if (message.type === "jobs:sign-in-memory") {
            assert.equal(message.action, "read");
            return { data: { active: true, mode: "unknown", flow: {} } };
          }
          assert.equal(message.type, "jobs:account-consents");
          assert.equal(message.fields.length, 1);
          const [field] = message.fields;
          assert.equal(
            field.description,
            "Accept the employer's privacy notice for processing applicant data during recruiting.",
          );
          assert(!JSON.stringify(message).includes("End of privacy notice."));
          assert(!JSON.stringify(message).includes("fixture-password"));
          if (scenario === "changed")
            doc.querySelector(".dpcs2DialogContent").innerText =
              notice + " Updated terms.";
          return {
            data: {
              answers: [
                confirmedAnswer(field, {
                  fieldId: field.fieldId,
                  value: scenario !== "declined",
                }),
              ],
            },
          };
        },
      },
    };
    w.jobsWaitForXPathNodes = (selector) =>
      selector.includes("userName")
        ? Promise.resolve(true)
        : new Promise(() => {});
    w.jobsWaitAndClick = () => new Promise(() => {});
    const run = w.runAccountStep;
    const step = new Promise((resolve) => (w.runAccountStep = resolve));
    const phases = [];
    await w.successfactorsRunApplication({
      getProfile: async () => ({
        nameData: {},
        addressData: {},
        contactData: {},
      }),
      setMessage: (phase) => phases.push(phase),
      accountSettings: {
        accountEmail: "fixture@example.test",
        accountPassword: "fixture-password",
      },
      autofillSettings: {
        autoClickNextPage: scenario !== "accepted" && !missingCountry,
      },
    });
    await run(await step);
    assert.deepEqual(
      clicks,
      missingCountry
        ? []
        : [
            "open",
            ...(["accepted", "unrecorded"].includes(scenario)
              ? ["accept"]
              : []),
          ],
      scenario,
    );
    assert.equal(
      phases.at(-1),
      scenario === "accepted"
        ? "ready-register"
        : missingCountry
          ? "complete-required"
          : "review-registration-terms",
      scenario,
    );
  }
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

test("Dayforce preserves saved records and an open editor, and confirms a newly saved row before continuing", async (t) => {
  const record = (company, title) =>
    `<div test-id="workhistory-record"><span>${company}</span><span>${title}</span><button test-id="workHistory-delete-button">Delete</button></div>`;
  const w = fixture(
    t,
    `${record("First", "Role")}<button test-id="add-workhistory-record">Add</button>`,
  );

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

test("Dayforce updates an imported education row after supplemental answers without adding a row", async (t) => {
  const w = fixture(
    t,
    `<form id="educationHistory-0" test-id="educationhistory-record">
    <input id="jobPostingApplication_educationHistory_0_schoolName" value="College">
    <input id="jobPostingApplication_educationHistory_0_majorName" value="Physics">
    <input required id="state">
    <button type="button" test-id="educationHistory-update-button">Update</button>
  </form>`,
  );
  const row = w.document.querySelector("form");
  row.querySelector("button").onclick = () => {
    row.textContent = "College Physics";
  };
  const fill = () =>
    w.dayforceFillRecords(
      "educationHistory",
      "educationhistory",
      [{ school: "College", fieldOfStudy: "Physics" }],
      ["school", "fieldOfStudy"],
      () => [],
    );
  const pending = await fill();
  assert.ok((await pending.continueFill(() => true)).hold);
  row.querySelector("#state").value = "CA";
  assert.equal(await pending.continueFill(() => true), undefined);
  assert.equal(row.textContent, "College Physics");
});
