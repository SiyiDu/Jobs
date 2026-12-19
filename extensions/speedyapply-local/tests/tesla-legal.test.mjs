import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

// The actual Tesla legal step: its acknowledgement bindings, then the rules
// for the sponsorship question, from the Profile the run is bound to.
const html =
  '<form><fieldset><legend>Do you currently require sponsorship to work in the United States?</legend><label><input type="radio" name="legal.legalImmigrationSponsorship" value="yes">Yes</label><label><input type="radio" name="legal.legalImmigrationSponsorship" value="no">No</label></fieldset>' +
  '<label><input type="checkbox" name="legal.legalAcknowledgment">I acknowledge</label><label>Full name<input name="legal.legalAcknowledgmentName"></label></form>';
async function legalStep(t, employmentData, applicationData = {}) {
  const h = await adapterPage(t, {
    site: "tesla",
    html,
    url: "https://www.tesla.com/careers/search/job/apply/1",
  });
  const current = {
    ...profile,
    applicationData,
    nameData: { firstName: "Example", lastName: "Applicant" },
    addressData: { country: "United States" },
    ...(employmentData === undefined
      ? { employmentData: {} }
      : { employmentData }),
  };
  await h.fill((w) => w.teslaFillLegalPage(current), { current });
  return h;
}

test("Tesla sponsorship uses the bound Profile and the actual question, with the other legal-page actions", async (t) => {
  for (const value of [true, false]) {
    const h = await legalStep(
      t,
      { sponsorship: value },
      { sponsorshipNow: value },
    );
    assert.deepEqual(h.checked('input[type="radio"]'), [value ? "yes" : "no"]);
    assert.equal(
      h.doc.querySelector('[name="legal.legalAcknowledgment"]').checked,
      false,
    );
    assert.equal(
      h.value('[name="legal.legalAcknowledgmentName"]'),
      "Example Applicant",
    );
  }
});

test("Tesla leaves sponsorship untouched when the Profile has no confirmed Boolean", async (t) => {
  for (const employmentData of [
    undefined,
    {},
    { sponsorship: undefined },
    { sponsorship: null },
    { sponsorship: "" },
    { sponsorship: "false" },
    { sponsorship: "true" },
    { sponsorship: 0 },
    { sponsorship: 1 },
  ]) {
    const h = await legalStep(t, employmentData);
    assert.deepEqual(
      h.checked('input[type="radio"]'),
      [],
      JSON.stringify(employmentData),
    );
  }
});

const application = "https://www.tesla.com/careers/search/job/apply/123";
const studentQuestion =
  "Are you a current university student? You must be enrolled in an academic program during the internship period.";
const availabilityQuestion = "What is your availability or notice period?";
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

test("Tesla legal step uses availability and enrollment dates and retains employer scope on the short follow-up", async (t) => {
  const h = await adapterPage(t, {
    site: "tesla",
    url: application,
    html: `<form><div id="step--legal">
      <label>${availabilityQuestion}<select required name="legal.legalNoticePeriod">
      <option value="">- Select -</option><option value="now">Immediately</option>
      <option value="soon">In 1-2 weeks</option><option value="later">More than 12 weeks</option></select></label>
      ${radio("legalFormerTeslaEmployee", "Have you previously been employed by Tesla?")}
      ${radio("legalFormerTeslaInternOrContractor", "Are you a former/current intern or contractor?")}
      ${radio("legalUniversityStudent", studentQuestion)}
      </div><button name="previous" type="submit">Back</button>
      <button name="next" type="submit">Next</button></form>`,
  });
  const current = {
    ...profile,
    applicationData: {
      earliestStartDate: "2090-05-15",
      availableUntil: "2090-08-15",
    },
    educationData: [
      {
        currentlyAttending: true,
        graduationDate: "2090-12",
        school: "Example University",
      },
    ],
    jobData: [{ company: "Example Co", jobTitle: "Intern" }],
  };
  await h.fill((w) => w.teslaFillLegalPage(current), { current });
  assert.equal(h.value("select"), "later");
  const api = h.w.JobsProfileAnswers;
  const ranges = [
    "Immediately",
    "In 1-2 weeks",
    "In 3-4 weeks",
    "In 5-12 weeks",
    "More than 12 weeks",
  ];
  for (const [days, index] of [
    [0, 0],
    [1, 1],
    [14, 1],
    [15, 2],
    [28, 2],
    [29, 3],
    [84, 3],
    [85, 4],
  ]) {
    const now = new Date(
      Date.parse(current.applicationData.earliestStartDate) - days * 86400000,
    )
      .toISOString()
      .slice(0, 10);
    const result = api.resolve(availabilityQuestion, current, {
      now,
      questionType: "start_date",
      inputType: "select-one",
    });
    assert.equal(api.select(result, ranges), ranges[index]);
  }
  assert.deepEqual(h.checked('[name="legal.legalUniversityStudent"]'), ["Yes"]);
  const question = h.requests
    .flatMap((r) => r.fields)
    .find((f) => f.question.includes("intern or contractor"));
  assert.match(question.section, /Tesla Intern Or Contractor/);
  assert.deepEqual(
    h.checked('[name="legal.legalFormerTeslaInternOrContractor"]'),
    [],
  );
  const { next, submit } = h.w.JobsPlatformConfig.structure.tesla;
  assert.equal(h.doc.querySelector(submit), null);
  h.doc.querySelector(next).remove();
  h.doc
    .querySelector("form")
    .insertAdjacentHTML(
      "beforeend",
      '<button name="submit" type="submit">Submit</button>',
    );
  assert.equal(h.doc.querySelector(submit).name, "submit");
});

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

test("Tesla phone readback tolerates punctuation but never a changed digit", async (t) => {
  for (const [display, ok] of [
    ["(555) 010-0123", true],
    ["(555) 010-0124", false],
  ]) {
    const h = await adapterPage(t, {
      site: "tesla",
      url: application,
      html: '<form><label>Phone Number<input name="personal.phone" required></label></form>',
    });
    const phone = h.doc.querySelector("input");
    phone.addEventListener("input", () => (phone.value = display));
    const current = { ...profile, contactData: { phoneNumber: "5550100123" } };
    await h.fill((w) => w.teslaFillPersonalInformation(current), { current });
    assert.equal(
      h.traces.find((trace) => trace.node === phone)?.result,
      ok ? "committed" : "not-committed",
    );
  }
});
