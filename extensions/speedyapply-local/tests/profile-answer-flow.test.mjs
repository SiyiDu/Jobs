import { fixtureAnswers } from "./helpers/fixture-provider.mjs";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
const scripts = await readCustomModules([
  "option-match",
  "profile-answers",
  "dom-wait",
  "control-fields",
  "workday-controls",
  "review-presenter",
  "ai-review",
  "operation-context",
  "automatic-fill",
]);
function fixture(t, html, profile, saved = []) {
  const dom = new JSDOM(
    "<form>" + html + '</form><button id="next">Next</button>',
    {
      url: "https://jobs.example.test/application",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    events = [];
  let aiCalls = 0,
    clicks = 0;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsDiagnostics = { note: (...args) => events.push(args), answers() {} };
  w.JobsAnswerMemory = { remember() {}, discardReview() {} };
  w.chrome = {
    runtime: {
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture-profile", profile } };
        if (message.type === "jobs:responses-read") return { data: saved };
        if (message.type === "jobs:auto-answers") {
          aiCalls++;
          return {
            data: {
              answers: fixtureAnswers(
                w.JobsProfileAnswers,
                message.fields,
                profile,
                message.formDocument.fields,
              ),
            },
          };
        }
        throw Error("Unexpected message " + message.type);
      }),
    },
  };
  for (const script of scripts) w.eval(script);
  installAnswerResolver(w, saved);
  t.after(() => w.close());
  w.document.querySelector("#next").onclick = () => clicks++;
  return {
    w,
    events,
    aiCalls: () => aiCalls,
    clicks: () => clicks,
    run: (options = {}) =>
      w.JobsAutomatic.advance({
        root: w.document.querySelector("form"),
        profile,
        action: "fill",
        resolveAnswers: w.JobsAnswerResolver.resolve,
        autoConfirm: true,
        ...options,
      }),
  };
}
const profile = () => ({
  profileName: "Fixture",
  nameData: { firstName: "Demo", lastName: "User" },
  contactData: { email: "demo@example.test" },
  addressData: {
    country: "United States",
    city: "Example",
    state: "California",
  },
  websiteData: {},
  jobData: [],
  skillsData: [],
  languageData: [],
  employmentData: { sponsorship: true, eligibilityUS: true },
  educationData: [
    {
      school: "Example University",
      degree: "Master's",
      endDate: "2027-05",
      graduationDate: "2027-05-17",
      currentlyAttending: true,
    },
  ],
  applicationData: {
    earliestStartDate: "2027-06-01",
    highestCompletedEducation: "Bachelor's",
    sponsorshipNow: false,
    sponsorshipFuture: true,
    visaStatus: "F-1",
    pronouns: "They/them",
    interviewLanguage: "Python",
  },
});

test("existing and new Profile answers flow through the original writer with precise dates without requesting the provider", async (t) => {
  const h = fixture(
    t,
    '<label>First name<input id="first" required></label><label>Email<input id="email" required></label><label>Graduation date<input id="graduation" type="date" required></label><label>Earliest start date<input id="start" type="date" required></label><label>Do you currently require visa sponsorship?<select id="now" required><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Will you require visa sponsorship in the future?<select id="future" required><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Pronouns<input id="pronouns"></label><label>Preferred interview programming language<input id="language"></label>',
    profile(),
    [
      {
        question: "Do you currently require visa sponsorship?",
        response: "Yes",
        keywords: ["sponsorship"],
        appearances: 1,
      },
    ],
  );
  assert.equal(
    await h.run(),
    true,
    JSON.stringify(h.events.map(([k, n, d]) => [k, d])),
  );
  assert.equal(h.aiCalls(), 0);
  assert.equal(h.clicks(), 0);
  for (const [id, value] of Object.entries({
    first: "Demo",
    email: "demo@example.test",
    graduation: "2027-05-17",
    start: "2027-06-01",
    now: "no",
    future: "yes",
    pronouns: "They/them",
    language: "Python",
  }))
    assert.equal(h.w.document.getElementById(id).value, value, id);
  // Six required answers plus the two optional blanks the Profile answers (pronouns, interview language).
  assert.equal(
    h.events.filter(([kind]) =>
      ["auto_known_answer_applied", "auto_field_applied"].includes(kind),
    ).length,
    8,
  );
});

test(
  "local writes precede a slow type reply and late answers respect takeover and changed fields",
  { timeout: 15000 },
  async (t) => {
    const h = fixture(
      t,
      "<label>Where are you studying?<input required></label><label>First name<input required></label><label>Your college<input required></label><label>Your institution<input required></label>",
      profile(),
    );
    const [school, first, taken, changed] =
      h.w.document.querySelectorAll("input");
    const send = h.w.chrome.runtime.sendMessage,
      reply = Promise.withResolvers();
    const requests = [],
      writes = [];
    const reported = [];
    h.w.JobsDiagnostics.answers = (fields) =>
      fields.forEach((_, index) => reported.push(index));
    h.w.chrome.runtime.sendMessage = (message) => {
      if (message.type !== "jobs:question-types") return send(message);
      requests.push(Array.from(message.fields, (field) => field.fieldId));
      return reply.promise;
    };
    first.form.onchange = ({ target }) => {
      writes.push(target.value);
      if (target === first) {
        changed.parentNode.firstChild.data = "Email";
        first.form.insertAdjacentHTML(
          "beforeend",
          "<label>Last name<input required></label>",
        );
      }
    };
    let before;
    const result = await h.run({
      action: "next",
      selector: "#next",
      setMessage(phase) {
        if (phase !== "recognizing") return;
        before = [first.value, school.value, ...reported];
        h.w.JobsFormPipeline.ledgerFor(first.form).take(taken, "user");
        taken.value = "Manual";
        const type = { type: "current_school" };
        reply.resolve({ data: { types: { 0: type, 2: type, 3: type } } });
      },
    });
    assert.deepEqual(before, ["Demo", "", 1]);
    assert.deepEqual(reported, [1, 0, 2, 3, 0, 1]);
    assert.deepEqual(requests, [["0", "2", "3"]]);
    assert.deepEqual(writes, [
      "Demo",
      "Example University",
      "demo@example.test",
      "User",
    ]);
    assert.equal(taken.value, "Manual");
    assert.equal(h.aiCalls(), 0);
    assert.equal(result, false);
    assert.equal(h.clicks(), 0);
    const timing = JSON.parse(
      h.events.find(([type]) => type === "auto_run_timing")[2],
    );
    assert.ok(timing.firstWriteMs >= 0 && timing.recognitionMs > 0);
  },
);

test("the original answer entry accepts optional input precision without a second resolver", async (t) => {
  const h = fixture(
    t,
    '<label>Graduation date<input type="date"></label>',
    profile(),
  );
  const answers = await h.w.JobsAnswerResolver.resolve(
    [{ question: "Graduation date", type: "date" }],
    profile(),
  );
  assert.equal(answers[0].answer, "2027-05-17");
});

test("unresolved facts retain the original AI and user-review fallback", async (t) => {
  for (const kind of ["precision", "country"]) {
    const p = profile();
    delete p.educationData[0].graduationDate;
    delete p.educationData[0].endDate;
    const html =
      kind === "precision"
        ? '<label>Graduation date<input id="missing" type="date" required></label>'
        : '<label>Are you legally authorized to work in Canada?<select><option selected value="yes">Yes</option></select></label><label>Will you require visa sponsorship?<select id="missing" required><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>';
    const h = fixture(t, html, p);
    assert.equal(await h.run(), false);
    assert.equal(h.aiCalls(), 1);
    assert.equal(h.w.document.getElementById("missing").value, "");
    assert(h.events.some(([type]) => type === "auto_needs_input"));
  }
});
