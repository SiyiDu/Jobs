import { installFormTransport } from "./helpers/question-types.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource(
  [
    "control-config",
    "source/content/adapters/breezy.js",
    "source/content/shared/dom-controls.js",
    "source/content/shared/response-capture.js",
  ],
  {
    start: ["initializeReviewPresenter", "initializeAiReview"],
    doubles: {
      "control-config": ["JobsControlConfig"],
      "answer-memory": ["JobsAnswerMemory"],
      "source/content/shared/profile-format.js": ["jobsFormatFullName"],
      "source/content/shared/answer-ui.js": ["jobsMountManualAnswerControls"],
      "source/content/shared/runtime-messages.js": [
        "jobsReportJobTitle",
        "jobsSaveApplicationRecord",
      ],
    },
  },
);

const question = `<div class="questionnaire-section"><li class="question"><div><h3>What excites you about Lava?<span>*</span></h3><textarea name="motivation" required></textarea></div></li><li class="question"><div class="multiplechoice"><h3>Are you willing to work onsite in New York City 4-5 days a week?<span>*</span></h3><ul class="options"><li class="option"><input type="checkbox" name="onsite" required><span>Yes</span></li><li class="option"><input type="checkbox" name="onsite" required><span>No</span></li></ul></div></li></div>`;
function fixture(
  t,
  html = question,
  navigation = '<button ng-click="apply()">提交申请</button>',
) {
  const attached =
    '<div class="file-input-container"><input name="cResume" type="file" hidden><a ng-if="candidate.resume.file_name">Fixture.pdf</a></div><div class="resume"><span ng-if="!uploadingResume && candidate.resume.file_name">Attached</span></div>';
  const dom = new JSDOM(
    '<style>.ng-hide{display:none}</style><div class="application-container">' +
      html +
      attached +
      navigation +
      "</div>",
    {
      url: "https://fixture.breezy.hr/p/example/apply",
      runScripts: "outside-only",
    },
  );
  t.after(() => dom.window.close());
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector(".application-container");
  const profile = {
    profileName: "Intern",
    employmentData: {},
    contactData: { email: "test@example.com", phoneNumber: "5555550100" },
    nameData: {},
    addressData: {
      line1: "Street",
      city: "City",
      postalCode: "12345",
      country: "US",
    },
    jobData: [],
    educationData: [],
  };
  let submits = 0,
    aiCalls = 0;
  const events = [];
  w.JobsDiagnostics = {
    note: (...args) => events.push(args),
    perform: (_type, _node, run) => run(),
  };
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "intern", profile } };
        aiCalls++;
        return {
          data: {
            answers: message.fields.map((f) => ({
              fieldId: f.fieldId,
              state: "needs_input",
              value: null,
              reason: "No confirmed answer",
            })),
          },
        };
      },
    },
  };
  w.JobsControlConfig = { enabled: false };
  w.JobsAnswerMemory = { remember() {}, confirmReview() {} };
  installFormTransport(w);
  w.eval(pageSource);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });

  w.jobsReportJobTitle = async () => false;

  const reader = w.JobsControlFields.create(doc, () => root, { write: true });
  doc.querySelector("button").onclick = () => submits++;
  return {
    w,
    doc,
    root,
    reader,
    profile,
    events,
    submits: () => submits,
    aiCalls: () => aiCalls,
  };
}
test("Breezy follows Next once when the questionnaire replaces fields in the same container", async (t) => {
  const f = fixture(
    t,
    '<label>Email<input name="cEmail" type="email"></label>',
    '<button type="button" ng-click="nextSection()">Next</button>',
  );
  let next = 0,
    submit = 0;
  const phases = [];
  f.w.jobsFormatFullName = () => "Test Person";
  f.w.jobsMountManualAnswerControls = async () => {};
  const email = f.root.querySelector("[name=cEmail]");
  f.root.querySelector("button").onclick = () => {
    next++;
    f.root.innerHTML =
      '<label>Why us?<textarea required>My answer</textarea></label><button type="button" ng-click="apply()">Submit</button>';
    f.root.querySelector("button").onclick = () => submit++;
  };
  await f.w.breezyRunApplication({
    getProfile: async () => f.profile,
    setMessage: (phase) => phases.push(phase),
    autofillSettings: {
      autoSubmit: false,
      autoClickNextPage: true,
      saveApplications: false,
    },
    ctx: {},
  });
  assert.equal(email.value, f.profile.contactData.email);
  assert.deepEqual([next, submit], [1, 0]);
  assert.equal(f.root.querySelector("textarea").value, "My answer");
  assert.equal(phases.at(-1), "ready-submit");
});

test("missing answers and visible Breezy errors prevent automatic submission", async (t) => {
  const f = fixture(t);
  assert.equal(
    await f.w.JobsAutomatic.advance({
      root: f.root,
      profile: f.profile,
      action: "submit",
      target: f.doc.querySelector("button"),
      resolveAnswers: async () => [],
    }),
    false,
  );
  assert.equal(f.submits(), 0);
  f.doc.querySelector("textarea").value = "Existing answer";
  f.doc.querySelector("input").checked = true;
  f.root.insertAdjacentHTML(
    "beforeend",
    '<div class="error-container"><span class="error">请检查答案</span></div>',
  );
  assert.equal(f.reader.state().ready, false);
});
for (const autoSubmit of [false, true]) {
  test(`Breezy form-bound submission follows autoSubmit=${autoSubmit} and records only an actual attempt`, async (t) => {
    const f = fixture(
      t,
      '<form ng-submit="search()"><div class="apply-button"><button type="submit">Search</button></div></form>',
      '<form ng-submit="apply()"><label>Email<input name="cEmail" type="email" required></label><ul class="navigation-buttons"><li class="apply-button"><button type="submit">发送申请</button></li></ul></form>',
    );
    const form = f.doc.querySelector('form[ng-submit="apply()"]');
    let submissions = 0;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submissions++;
    });
    const attempts = [];
    const phases = [];
    f.w.jobsFormatFullName = () => "Test Person";
    f.w.jobsMountManualAnswerControls = async () => {};
    f.w.jobsSaveApplicationRecord = async (record) =>
      attempts.push(record.jobsSyncProof);
    await f.w.breezyRunApplication({
      getProfile: async () => f.profile,
      setMessage: (phase) => phases.push(phase),
      autofillSettings: {
        autoSubmit,
        autoClickNextPage: true,
        saveApplications: true,
      },
      ctx: {},
    });
    assert.equal(form.elements.cEmail.value, f.profile.contactData.email);
    assert.equal(f.submits(), 0, "the unrelated form was never clicked");
    assert.equal(submissions, autoSubmit ? 1 : 0);
    if (!autoSubmit) {
      assert.equal(phases.at(-1), "ready-submit");
      assert.deepEqual(attempts, []);
      form.querySelector("button").click();
    }
    assert.deepEqual(attempts, ["submit_attempt"]);
  });
}

test("two roles at the same employer stay distinct after the ATS restores a draft", async (t) => {
  const html = (title) =>
    `<li ng-repeat="candidatePosition in candidate.work_history"><input ng-model="candidatePosition.company_name" value="Company"><input ng-model="candidatePosition.title" value="${title}"><textarea ng-model="candidatePosition.summary"></textarea></li>`;
  const f = fixture(
    t,
    `<ul>${html("Second")}${html("First")}</ul><a ng-click="addPosition()">Add</a>`,
  );
  const entries = ["First", "Second"].map((jobTitle) => ({
    company: "Company",
    jobTitle,
    description: "Duties of " + jobTitle,
  }));
  for (let i = 0; i < 2; i++) await f.w.breezyFillEmploymentHistory(entries);
  assert.deepEqual(
    [...f.doc.querySelectorAll("textarea")].map((node) => node.value),
    ["Duties of Second", "Duties of First"],
  );
});
