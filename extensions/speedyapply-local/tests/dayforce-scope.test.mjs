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

const acknowledgementDeclaration =
  "By submitting this information, I confirm that the information submitted is true and complete to the best of my knowledge.";

async function setupAcknowledgement(t) {
  const h = await setup(
    t,
    `<section test-id="manual-application-dayforce-jobs">
      <div test-id="application-step-submit">
        <div class="ant-spin-container">
          <h2>Candidate Acknowledgement</h2>
          <div class="ant-typography"><p>${acknowledgementDeclaration}</p></div>
          <form>
            <label><input type="checkbox" test-id="user-acknowledged-checkbox">
              I agree to the Candidate Acknowledgement
            </label>
          </form>
        </div>
      </div>
      <button type="button" test-id="application-submit" disabled>Submit</button>
    </section>`,
  );
  const { doc, w } = h;
  const root = w.JobsPlatformConfig.root(doc, "dayforce");
  const checkbox = root.querySelector("input");
  const submit = root.querySelector("button");
  const sendMessage = w.chrome.runtime.sendMessage;
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:question-types") return sendMessage(message);
    const [field] = message.fields;
    assert.equal(field.description, acknowledgementDeclaration);
    return {
      data: { types: { [field.fieldId]: { type: "application_terms" } } },
    };
  };
  checkbox.addEventListener("change", () => {
    submit.disabled = !checkbox.checked;
  });
  return { ...h, root, checkbox, submit };
}

test("Dayforce resolves the required submit acknowledgement with its declaration", async (t) => {
  const h = await setupAcknowledgement(t);
  const { doc, w, root, checkbox, submit } = h;
  const reader = w.JobsControlFields.create(doc, () => root);
  assert.equal(checkbox.required, false);
  const [row] = reader.scan();
  assert.equal(row.public.required, true);
  assert.equal(row.description, acknowledgementDeclaration);

  let clicks = 0;
  submit.onclick = () => clicks++;
  assert.equal(
    await h.fill(() => {}, {
      root,
      current: { ...profile, applicationData: { defaultAnswers: ["terms"] } },
    }),
    true,
  );
  assert.equal(checkbox.checked, true);
  assert.equal(
    w.JobsPlatformConfig.navigation(doc, "dayforce", "submit"),
    submit,
  );
  assert.equal(clicks, 0);
  assert.equal(h.requests.length, 0);
});

test("Dayforce offers review when the Profile has no declaration preference", async (t) => {
  const h = await setupAcknowledgement(t);
  const { w, root, checkbox, submit } = h;
  assert.equal(
    await h.fill(() => {}, {
      root,
      action: "submit",
      selector: w.JobsPlatformConfig.structure.dayforce.submit,
    }),
    false,
  );
  assert.equal(checkbox.checked, false);
  assert.equal(submit.disabled, true);
  assert.equal(h.phases.at(-1), "ai-review");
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

test("Dayforce continues once from saved Candidate Info and preserves imported history", async (t) => {
  const h = await setup(
    t,
    `
    <section test-id="manual-application-dayforce-jobs">
      <button type="button" test-id="application-progress-step-Candidate-Info" aria-current="step">Candidate Info</button>
      <div test-id="application-step-candidateinfo">
        <h3 test-id="personal-info-read-candidate-name">Example Applicant</h3>
        <section test-id="resume-upload-section">
          <div test-id="upload-file-item-test"><div class="ant-upload-list-item-done">resume.pdf</div></div>
        </section>
        <form id="workHistory-0" test-id="workhistory-record">
          <h3 test-id="workHistory-read-position-title">Engineer</h3>
          <span test-id="work-history-read-company-detail-description">First Company • Boston, Massachusetts, United States</span>
        </form>
        <form id="educationHistory-0" test-id="educationhistory-record">
          <h3>Bachelor of Arts in Physics</h3>
          <span test-id="education-history-read-schoolName-city-state">Example University, Boston Campus, Boston</span>
          <span test-id="education-history-read-major">Physics</span>
        </form>
      </div>
      <button type="button" test-id="application-next-step">Next</button>
    </section>`,
  );
  const root = h.w.JobsPlatformConfig.root(h.doc, "dayforce");
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const step = root.querySelector('[aria-current="step"]');
  const upload = root.querySelector(".ant-upload-list-item-done");
  const selector = '[test-id="application-next-step"]';
  const next = root.querySelector(selector);
  step.setAttribute("aria-current", "false");
  assert.equal(reader.state({ next: true }).ready, false);
  step.setAttribute("aria-current", "step");
  upload.className = "ant-upload-list-item-uploading";
  assert.equal(reader.state({ next: true }).ready, false);
  upload.className = "ant-upload-list-item-done";
  next.disabled = true;
  assert.equal(reader.state({ next: true }).ready, false);
  next.disabled = false;
  assert.equal(reader.state({ next: true }).rows.length, 0);
  assert.equal(reader.state({ next: true }).ready, true);

  const current = {
    ...profile,
    jobData: [{ company: "First Company", jobTitle: "Engineer" }],
    educationData: [
      { school: "Example University, Boston Campus", fieldOfStudy: "Physics" },
    ],
  };
  const fill = (w, live) => w.dayforceFillApplication(current, live);
  let clicks = 0;
  next.onclick = () => clicks++;
  assert.equal(
    await h.fill(fill, { root, current, action: "next", selector }),
    true,
  );
  assert.equal(clicks, 1);
  assert.equal(h.phases.at(-1), "awaiting-transition");
  assert.equal(
    h.notes.some((item) => item.type === "auto_fill_held"),
    false,
  );
  assert.equal(root.querySelectorAll("form").length, 2);
  assert.equal(h.requests.length, 0);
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
