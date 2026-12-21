import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

// The actual Tesla legal step: its acknowledgement bindings, then the rules
// for the sponsorship question, from the Profile the run is bound to.
const html =
  '<form><fieldset><legend>Do you currently require sponsorship to work in the United States?</legend><label><input type="radio" name="legal.legalImmigrationSponsorship" value="yes">Yes</label><label><input type="radio" name="legal.legalImmigrationSponsorship" value="no">No</label></fieldset>' +
  '<label><input type="checkbox" name="legal.legalAcknowledgment">I acknowledge</label><label>Full name<input name="legal.legalAcknowledgmentName"></label></form>';
async function legalStep(t, sponsorshipNow) {
  const h = await adapterPage(t, {
    site: "tesla",
    html,
    url: "https://www.tesla.com/careers/search/job/apply/1",
  });
  const current = {
    ...profile,
    applicationData: { sponsorshipNow },
    employmentData: { sponsorship: sponsorshipNow },
  };
  await h.fill((w) => w.teslaFillLegalPage(current), { current });
  return h;
}

test("Tesla does not treat the text false as a confirmed sponsorship fact", async (t) => {
  const h = await legalStep(t, "false");
  assert.deepEqual(h.checked('input[type="radio"]'), []);
});
const application = "https://www.tesla.com/careers/search/job/apply/123";
const studentQuestion =
  "Are you a current university student? You must be enrolled in an academic program during the internship period.";

function radio(name, label) {
  return `<div class="tds-form-item">
    <label class="tds-form-label" for="${name}">${label}</label>
    <div class="tds-form-input-group">${["Yes", "No"]
      .map(
        (option) => `
      <div class="tds-form-input"><input id="${name}_${option}" type="radio" name="legal.${name}" value="${option}">
      <div><label for="${name}_${option}">${option}</label></div></div>`,
      )
      .join("")}</div></div>`;
}

test("a notice alone or an internship extending beyond known enrollment stays unresolved", async (t) => {
  const h = await adapterPage(t, {
    site: "tesla",
    url: application,
    html: `<form><label>What is your notice period?<select name="legal.legalNoticePeriod"><option value="">Select</option><option>More than 12 weeks</option></select></label>
      ${radio("legalUniversityStudent", studentQuestion)}</form>`,
  });
  const api = h.w.JobsProfileAnswers;
  const current = {
    ...profile,
    applicationData: {
      earliestStartDate: "2030-05-01",
      availableUntil: "2030-08-15",
    },
    educationData: [{ currentlyAttending: true, graduationDate: "2030-06" }],
  };
  const questions = h.w.JobsControlFields.describeQuestions(
    [...h.doc.querySelectorAll("select, input[value=Yes]")].map((node) => ({
      node,
    })),
    { root: h.doc.querySelector("form") },
  );
  assert.equal(questions[0].questionType, undefined);
  assert.equal(questions[1].throughInternship, true);
  for (const end of ["2030-06", "2030-08", "invalid", ""]) {
    current.educationData[0].graduationDate = end;
    assert.equal(
      api.resolve(studentQuestion, current, {
        ...questions[1],
        now: "2030-01-01",
      }),
      null,
    );
  }
  current.educationData[0].graduationDate = "2030-08-16";
  assert.equal(
    api.resolve(studentQuestion, current, {
      ...questions[1],
      now: "2030-01-01",
    }).answer,
    "Yes",
  );
});

test("Tesla phone prefix follows its phone input without clearing other unknown selectors", async (t) => {
  const h = await adapterPage(t, {
    site: "tesla",
    url: "https://www.tesla.com/careers/search/job/apply/1",
    html: `<form><div class="tds-form-input">
      <div class="tds-form-input-leading"><div class="tds-tooltip-wrapper">
        <button type="button" class="tds-dropdown-trigger" aria-haspopup="listbox"><span>US +1</span><svg></svg></button>
      </div></div>
      <input name="personal.phone" aria-label="Phone Number" required value="5550100">
    </div><button type="button" aria-haspopup="listbox">US +1</button></form>`,
  });
  const api = h.w.JobsControlFields;
  const reader = api.create(h.doc, () => h.doc.querySelector("form"));
  const button = h.doc.querySelector("button");
  const prefix = () => reader.scan().find((row) => row.node === button).public;
  const field = prefix();
  assert.equal(field.question, "Phone country code");
  assert.equal(field.supported, true);
  assert.equal(field.required, true);
  assert.equal(field.completion, "filled");
  assert.equal(api.blocksCompletion(field), false);
  assert.equal(reader.scan().at(-1).public.completion, "unknown-requiredness");
  button.setAttribute("aria-invalid", "true");
  assert.equal(prefix().completion, "invalid");
  button.removeAttribute("aria-invalid");
  button.textContent = "";
  assert.equal(prefix().completion, "required-empty");
  button.textContent = "KR +82";
  assert.equal(prefix().completion, "filled");
});
