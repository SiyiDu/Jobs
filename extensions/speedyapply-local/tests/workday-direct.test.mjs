import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile as base } from "./helpers/adapter-run.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

// The direct answer path on synthetic Workday pages: the page's bindings by
// position, then the answer service for every other field. The service is a
// fixture here; what it would choose is not under test, only what the page
// does with a choice.
const blocks = await readWithDependencies(
  new URL("../src/custom/record-blocks.js", import.meta.url),
  "utf8",
);
const url =
  "https://fixture.wd1.myworkdayjobs.com/en-US/careers/job/Role_R1/apply";
const unknown = {
  kind: "unknown",
  value: null,
  source: "unknown",
  interruptionReason: "missing_fact",
};

async function page(
  t,
  html,
  { answers = () => null, plan, direct = true } = {},
) {
  const h = await adapterPage(t, { site: "workday", html, url });
  h.w.eval(blocks);
  if (direct) h.w.JobsControlFields.setAnswerFlow(h.doc, "direct");
  const other = h.w.chrome.runtime.sendMessage,
    sent = [];
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:block-plan") {
      sent.push(message);
      if (!plan) return { error: "fixture: no plan" };
      return { data: { rows: plan(message) } };
    }
    if (message.type === "jobs:auto-answers") {
      sent.push(message);
      return {
        data: {
          answers: message.fields.map((field) =>
            confirmedAnswer(field, {
              fieldId: field.fieldId,
              ...(answers(field) || unknown),
            }),
          ),
        },
      };
    }
    return other(message);
  };
  let visits = 0;
  const resolver = h.w.JobsAnswerResolver;
  h.w.JobsAnswerResolver = Object.freeze({
    ...resolver,
    resolve: (...args) => {
      visits++;
      return resolver.resolve(...args);
    },
  });
  const noted = (type) =>
    h.notes.filter((item) => item.type === type).map((item) => item.detail);
  return { ...h, sent, noted, visits: () => visits };
}
const copy = (value) => JSON.parse(JSON.stringify(value));
const option = (field, label) =>
  field.options.find((item) => item.label === label)?.value;
const questions = `<form><div data-automation-id="applyFlowPrimaryQuestionsPage">
  <label for="auth">Are you legally authorized to work in the United States? *</label>
  <select id="auth" required><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select>
  <label for="mail">Email address *</label><input id="mail" required>
</div></form>`;

test("the direct path has no rule layer: every unbound field is asked once, and an entry the service names is filled from the page's own Profile", async (t) => {
  const h = await page(t, questions, {
    answers: (field) =>
      field.type === "select-one"
        ? { kind: "answer", value: option(field, "Yes"), source: "decision" }
        : {
            kind: "entry",
            value: null,
            entry: "contactData.email",
            source: "profile",
          },
  });
  assert.equal(await h.fill(async () => {}), true, JSON.stringify(h.phases));
  assert.equal(h.visits(), 0, "the local question rules are not consulted");
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].entryAnswers, true);
  assert.deepEqual(
    copy(h.sent[0].fields.map((field) => field.question.replace(/[ *]+$/, ""))),
    [
      "Are you legally authorized to work in the United States?",
      "Email address",
    ],
  );
  assert.equal(h.value("#auth"), "y");
  assert.equal(h.value("#mail"), "applicant@example.test");
  assert.deepEqual(h.noted("auto_answer_flow"), ["direct"]);
});

test("without the switch the same page is answered by the existing rules and nothing is sent", async (t) => {
  const h = await page(t, questions, { direct: false });
  assert.equal(await h.fill(async () => {}), true, JSON.stringify(h.phases));
  assert(h.visits() > 0);
  assert.equal(h.sent.length, 0);
  assert.equal(h.value("#auth"), "y");
  assert.equal(h.value("#mail"), "applicant@example.test");
  assert.deepEqual(h.noted("auto_answer_flow"), ["rules"]);
});

test("a chosen candidate is committed under its own label, not matched again by meaning", async (t) => {
  const html = `<form><div data-automation-id="applyFlowPrimaryQuestionsPage">
    <label for="school">School *</label>
    <select id="school" required><option value="">Select One</option><option value="a">Example University</option><option value="b">Example University (CA)</option></select>
  </div></form>`;
  const answers = (field) => ({
    kind: "answer",
    value: option(field, "Example University (CA)"),
    source: "decision",
  });
  const h = await page(t, html, { answers });
  assert.equal(await h.fill(async () => {}), true, JSON.stringify(h.phases));
  assert.equal(h.value("#school"), "b");
});

test("a declared optional blank takes a recorded entry and never an inferred choice", async (t) => {
  const html = `<form><div data-automation-id="applyFlowPrimaryQuestionsPage">
    <div data-automation-id="formField-site"><label for="site">LinkedIn profile</label><input id="site"></div>
    <div data-automation-id="formField-team"><label for="team">Preferred team</label>
      <select id="team"><option value="">Select One</option><option value="a">Platform</option><option value="b">Product</option></select></div>
  </div></form>`;
  const h = await page(t, html, {
    answers: (field) =>
      field.type === "select-one"
        ? {
            kind: "answer",
            value: option(field, "Platform"),
            source: "decision",
          }
        : {
            kind: "answer",
            value: "https://network.example.test/person",
            source: "profile",
            entry: "websiteData.linkedin",
          },
  });
  assert.equal(await h.fill(async () => {}), true, JSON.stringify(h.phases));
  assert.equal(h.sent[0].fields.length, 2, "optional blanks are asked too");
  assert.equal(h.value("#site"), "https://network.example.test/person");
  assert.equal(h.value("#team"), "", "an inferred choice is not written");
});

const workRow = (number, { title = "", company = "", extra = "" } = {}) =>
  `<div data-automation-id="workExperience-${number}">
    <label>Job Title<input data-automation-id="jobTitle" value="${title}"></label>
    <label>Company<input data-automation-id="company" value="${company}"></label>
    <label>Location<input data-automation-id="location"></label>
    <label><input type="checkbox" data-automation-id="currentlyWorkHere">I currently work here</label>
    <label>Role Description<textarea data-automation-id="description"></textarea></label>${extra}
  </div>`;
const jobs = [
  {
    jobTitle: "Research Assistant",
    company: "Example Lab",
    location: "Boston, MA",
    currentlyWorkHere: true,
    endDate: "2025-05",
    description: "Ran experiments.",
  },
  {
    jobTitle: "Software Intern",
    company: "Example Labs",
    location: "Remote",
    currentlyWorkHere: false,
    description: "Built tools.",
  },
];

test("a section is planned once: matched rows keep what they hold, a new record gets a row, and a differing value is the person's to confirm", async (t) => {
  const html = `<form data-automation-id="applyFlowMyExpPage"><div aria-labelledby="Work-Experience-section">
    ${workRow(1, {
      title: "Software Engineering Intern",
      company: "Old Name Inc",
      extra: `<label>Team *<input data-automation-id="team" required></label>`,
    })}
    ${workRow(2, { title: "Barista", company: "Corner Cafe" })}
    <button type="button" data-automation-id="add-button" aria-label="Add Another Work Experience">Add Another</button>
  </div></form>`;
  const h = await page(t, html, {
    plan: () => [
      {
        rowId: "row-1",
        state: "match",
        record: 1,
        fields: { jobTitle: "same", company: "different" },
      },
      { rowId: "row-2", state: "none", fields: {} },
    ],
    answers: (field) =>
      /^Team/.test(field.question)
        ? { kind: "answer", value: "Platform", source: "ai" }
        : null,
  });
  const section = h.doc.querySelector('[aria-labelledby$="section"]'),
    button = section.querySelector("button");
  let adds = 0;
  button.onclick = () => {
    adds++;
    button.insertAdjacentHTML(
      "beforebegin",
      workRow(
        section.querySelectorAll("[data-automation-id^=workExperience]")
          .length + 1,
      ),
    );
  };
  const current = { ...base, jobData: jobs };
  const done = await h.fill(
    (w, canProceed) => w.workdayFillExperiencePageDirect(current, canProceed),
    { current },
  );
  const read = (row, id) =>
    h.doc.querySelector(
      `[data-automation-id="workExperience-${row}"] [data-automation-id="${id}"]`,
    );
  // One request for the whole section, with what each filled row holds.
  const planned = h.sent.filter((item) => item.type === "jobs:block-plan");
  assert.equal(planned.length, 1);
  assert.equal(planned[0].recordList, "jobData");
  assert.deepEqual(copy(planned[0].rows), [
    {
      rowId: "row-1",
      values: {
        jobTitle: "Software Engineering Intern",
        company: "Old Name Inc",
      },
    },
    { rowId: "row-2", values: { jobTitle: "Barista", company: "Corner Cafe" } },
  ]);
  // The matched row: its own title stays, blanks are filled, and the company
  // that states another employer is neither overwritten nor passed over.
  assert.equal(read(1, "jobTitle").value, "Software Engineering Intern");
  assert.equal(read(1, "company").value, "Old Name Inc");
  assert.equal(read(1, "location").value, "Remote");
  assert.equal(read(1, "description").value, "Built tools.");
  assert.equal(read(1, "currentlyWorkHere").checked, false);
  const conflict = h.w.JobsFormPipeline.outcome(read(1, "company"));
  assert.equal(conflict.reason, "record_conflict");
  assert.equal(conflict.review, true);
  // The row beside the Profile's records is left as it is.
  assert.equal(read(2, "jobTitle").value, "Barista");
  assert.equal(read(2, "company").value, "Corner Cafe");
  assert.equal(read(2, "location").value, "");
  // The record no row stated gets its own row; a current job has no end date.
  assert.equal(adds, 1);
  assert.equal(read(3, "jobTitle").value, "Research Assistant");
  assert.equal(read(3, "company").value, "Example Lab");
  assert.equal(read(3, "currentlyWorkHere").checked, true);
  // What is left in a placed row is asked with that row's record.
  const asked = h.sent
    .filter((item) => item.type === "jobs:auto-answers")
    .flatMap((item) => item.fields);
  const team = asked.find((field) => /^Team/.test(field.question));
  assert.deepEqual(copy(team.record), { list: "jobData", index: 1 });
  assert.equal(read(1, "team").value, "Platform");
  // Each record's row and field outcomes are on the run's record.
  const entries = h.noted("auto_block_entry").map((text) => JSON.parse(text));
  assert.deepEqual(
    entries.map(({ record, row, added }) => ({ record, row, added })),
    [
      { record: 0, row: 3, added: true },
      { record: 1, row: 1, added: false },
    ],
  );
  assert.equal(entries[1].fields.jobTitle, "kept");
  assert.equal(entries[1].fields.company, "conflict");
  assert.equal(entries[1].fields.location, "written");
  // The conflict holds the page for the person.
  assert.equal(done, false);
  assert.equal(h.phases.at(-1), "ai-review");
});

test("a row nobody could place holds the section: nothing is added that might state it twice", async (t) => {
  const html = `<form data-automation-id="applyFlowMyExpPage"><div aria-labelledby="Work-Experience-section">
    ${workRow(1, { title: "Intern", company: "Example" })}
    <button type="button" data-automation-id="add-button" aria-label="Add Another Work Experience">Add Another</button>
  </div></form>`;
  // The plan request fails: the existing row cannot be placed.
  const h = await page(t, html);
  let adds = 0;
  h.doc.querySelector("button").onclick = () => adds++;
  const current = { ...base, jobData: jobs };
  const done = await h.fill(
    (w, canProceed) => w.workdayFillExperiencePageDirect(current, canProceed),
    { current },
  );
  assert.equal(adds, 0);
  assert.equal(
    h.doc.querySelector('[data-automation-id="jobTitle"]').value,
    "Intern",
  );
  const first = h.w.JobsFormPipeline.outcome(
    h.doc.querySelector('[data-automation-id="jobTitle"]'),
  );
  assert.equal(first.reason, "record_conflict");
  assert.equal(done, false);
  const summary = JSON.parse(h.noted("auto_block_plan")[0]);
  assert.deepEqual(summary.rows, [{ row: 1, state: "unmatched" }]);
  assert.deepEqual(
    summary.entries.map((entry) => entry.outcome),
    ["held", "held"],
  );
});

test("a row that holds none of the Profile's records is the person's: no other record answers its blanks", async (t) => {
  const mine = `<label>City *<input data-automation-id="city" required></label>`;
  const html = `<form data-automation-id="applyFlowMyExpPage"><div aria-labelledby="Work-Experience-section">
    ${workRow(1, { title: "Software Intern", company: "Example Labs" })}
    ${workRow(2, { title: "Barista", company: "Corner Cafe", extra: mine })}
    ${workRow(3)}
    ${workRow(4)}
  </div></form>`;
  // The service would put another job's place into any blank it is asked.
  const h = await page(t, html, {
    plan: () => [
      { rowId: "row-1", state: "match", record: 1, fields: {} },
      { rowId: "row-2", state: "none", fields: {} },
    ],
    answers: (field) =>
      ["text", "textarea"].includes(field.type)
        ? { kind: "answer", value: "Remote", source: "ai" }
        : null,
  });
  const current = { ...base, jobData: jobs };
  const done = await h.fill(
    (w, canProceed) => w.workdayFillExperiencePageDirect(current, canProceed),
    { current },
  );
  const read = (row, id) =>
    h.doc.querySelector(
      `[data-automation-id="workExperience-${row}"] [data-automation-id="${id}"]`,
    );
  // Both records have their rows: one matched, one put into an empty row.
  assert.equal(read(1, "location").value, "Remote");
  assert.equal(read(3, "jobTitle").value, "Research Assistant");
  assert.equal(read(3, "location").value, "Boston, MA");
  // The row beside the records and the empty row left over keep their blanks.
  assert.equal(read(2, "location").value, "");
  assert.equal(read(2, "description").value, "");
  assert.equal(read(2, "city").value, "");
  assert.equal(read(4, "jobTitle").value, "");
  assert.equal(read(4, "location").value, "");
  const asked = h.sent
    .filter((item) => item.type === "jobs:auto-answers")
    .flatMap((item) => item.fields);
  // Only what a placed row still lacks is asked, with that row's record.
  assert.deepEqual(copy(asked.map((field) => [field.question, field.record])), [
    ["I currently work here", { list: "jobData", index: 1 }],
  ]);
  // A required blank there is the person's question, with the reason.
  const city = h.w.JobsFormPipeline.outcome(read(2, "city"));
  assert.equal(city.reason, "record_unplaced");
  assert.equal(city.review, true);
  assert.equal(done, false);
  const summary = JSON.parse(h.noted("auto_block_plan")[0]);
  assert.deepEqual(summary.rows, [
    { row: 1, state: "match", record: 1 },
    { row: 2, state: "other" },
    { row: 3, state: "empty", record: 0 },
    { row: 4, state: "empty" },
  ]);
  assert.equal(summary.hold, undefined);
});

test("a row that cannot be added is recorded with its reason, the next section still runs, and the step does not count as complete", async (t) => {
  const html = `<form data-automation-id="applyFlowMyExpPage">
    <div aria-labelledby="Work-Experience-section"><button type="button" data-automation-id="add-button" aria-label="Add Another Work Experience">Add Another</button></div>
    <div aria-labelledby="Languages-section"><div data-automation-id="language-1">
      <label><input type="checkbox" data-automation-id="nativeLanguage">I am fluent in this language</label></div></div>
  </form>`;
  const h = await page(t, html);
  const current = {
    ...base,
    jobData: jobs,
    languageData: [{ language: "English", fluent: true, native: true }],
  };
  const done = await h.fill(
    (w, canProceed) => w.workdayFillExperiencePageDirect(current, canProceed),
    { current },
  );
  const entries = h.noted("auto_block_entry").map((text) => JSON.parse(text));
  // Two recorded jobs are not on the page: the step is held, not finished.
  assert.equal(done, false);
  assert.equal(h.phases.at(-1), "plugin-error");
  assert.deepEqual(h.noted("auto_navigation_held"), [
    "employment_records_unplaced",
  ]);
  assert.deepEqual(
    entries
      .filter((entry) => entry.block === "employment")
      .map(({ record, row, outcome }) => ({ record, row, outcome })),
    [
      { record: 0, row: null, outcome: "control_failure" },
      { record: 1, row: null, outcome: "control_failure" },
    ],
  );
  assert.equal(
    h.doc.querySelector('[data-automation-id="nativeLanguage"]').checked,
    true,
    "the language section was still filled",
  );
});

test("fluency does not tick the native-language box; only a recorded fact moves it", async (t) => {
  const html = `<form data-automation-id="applyFlowMyExpPage"><div aria-labelledby="Languages-section">
    <div data-automation-id="language-1"><label><input type="checkbox" data-automation-id="nativeLanguage">Native</label></div>
  </div></form>`;
  const box = (h) =>
    h.doc.querySelector('[data-automation-id="nativeLanguage"]');
  const run = async (language, direct = true) => {
    const h = await page(t, html, { direct });
    const current = { ...base, languageData: [language] };
    await h.fill(
      (w, canProceed) =>
        direct
          ? w.workdayFillExperiencePageDirect(current, canProceed)
          : w.workdayFillExperiencePage(current, canProceed),
      { current },
    );
    return box(h).checked;
  };
  assert.equal(await run({ language: "English", fluent: true }), false);
  assert.equal(
    await run({ language: "English", fluent: true, native: true }),
    true,
  );
  assert.equal(
    await run({ language: "English", fluent: false, native: false }),
    false,
  );
  // The existing path still derives it, until that path is removed.
  assert.equal(await run({ language: "English", fluent: true }, false), true);
});

test("My Information keeps values of unknown origin: equal ones stay, a different one is confirmed by the person, blanks are filled", async (t) => {
  const html = `<form data-automation-id="applyFlowMyInfoPage">
    <label>First Name<input id="name--legalName--firstName" value="Example"></label>
    <label>Last Name<input id="name--legalName--lastName" value="Applicant-Smith"></label>
    <label>City<input id="address--city" value="boston"></label>
    <label>Postal Code<input id="address--postalCode"></label>
    <label>Email Address<input name="emailAddress"></label>
    <label>Phone Number<input id="phoneNumber--phoneNumber" value="555-0100"></label>
  </form>`;
  const h = await page(t, html);
  const done = await h.fill((w, canProceed) =>
    w.workdayFillInformationPageDirect(base, canProceed),
  );
  assert.equal(h.value("#name--legalName--firstName"), "Example");
  assert.equal(h.value("#name--legalName--lastName"), "Applicant-Smith");
  assert.equal(h.value("#address--city"), "boston");
  assert.equal(h.value("#address--postalCode"), "02110");
  assert.equal(h.value('[name="emailAddress"]'), "applicant@example.test");
  assert.equal(h.value("#phoneNumber--phoneNumber"), "555-0100");
  const outcome = (selector) =>
    h.w.JobsFormPipeline.outcome(h.doc.querySelector(selector));
  assert.equal(outcome("#name--legalName--lastName").reason, "record_conflict");
  assert.equal(outcome("#phoneNumber--phoneNumber").reason, undefined);
  assert.equal(outcome("#address--city").reason, undefined);
  assert.equal(done, false);
  assert.equal(h.phases.at(-1), "ai-review");
});

test("a field the person edited during the run is left to them", async (t) => {
  const html = `<form data-automation-id="applyFlowMyInfoPage">
    <label>First Name<input id="name--legalName--firstName"></label>
    <label>Last Name<input id="name--legalName--lastName"></label>
  </form>`;
  const h = await page(t, html);
  await h.fill(async (w, canProceed) => {
    // The person types into the last name before its binding runs.
    const node = h.doc.querySelector("#name--legalName--lastName");
    w.JobsFormPipeline.ledgerFor(h.doc.querySelector("form")).take(
      node,
      "user",
    );
    node.value = "Typed";
    await w.workdayFillInformationPageDirect(base, canProceed);
  });
  assert.equal(h.value("#name--legalName--firstName"), "Example");
  assert.equal(h.value("#name--legalName--lastName"), "Typed");
});

test("the self-identification signature is the full recorded name and the statements are left to be read in full", async (t) => {
  const html = `<form data-automation-id="selfIdentificationPage">
    <label>Name<input data-automation-id="name"></label>
    <fieldset data-automation-id="disabilityStatus-CheckboxGroup"><legend>Please check one of the boxes below *</legend>
      <label><input type="checkbox" id="yes">Yes, I have a disability</label>
      <label><input type="checkbox" id="no">No, I do not have a disability</label>
      <label><input type="checkbox" id="skip">I do not want to answer</label></fieldset>
  </form>`;
  const h = await page(t, html, {
    answers: (field) =>
      field.options?.length
        ? {
            kind: "answer",
            value: option(field, "No, I do not have a disability"),
            source: "decision",
          }
        : null,
  });
  const current = {
    ...base,
    nameData: { firstName: "Example", middleName: "Q", lastName: "Applicant" },
  };
  await h.fill(
    (w, canProceed) =>
      w.workdayFillSelfIdentificationDirect(current, canProceed),
    { current },
  );
  assert.equal(h.value('[data-automation-id="name"]'), "Example Q Applicant");
  const asked = h.sent.flatMap((item) => item.fields || []);
  assert.equal(asked.length, 1, "the statements went to the answer service");
  assert.deepEqual(copy(asked[0].options.map((item) => item.label)), [
    "Yes, I have a disability",
    "No, I do not have a disability",
    "I do not want to answer",
  ]);
  assert.deepEqual(h.checked("fieldset input"), ["on"]);
  assert.equal(h.doc.querySelector("#no").checked, true);
});
