import { installFormTransport } from "./helpers/question-types.mjs";
import { typedAnswer } from "./helpers/typed-answer.mjs";
import { fixtureAnswers } from "./helpers/fixture-provider.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { formSource } from "./helpers/fixture.mjs";
import { inspectIcimsProgress } from "../src/custom/icims-progress.js";
const pageSource = await formSource(
  ["source/content/shared/dom-controls.js", "source/content/adapters/icims.js"],
  {
    start: ["initializeReviewPresenter", "initializeAiReview"],
    doubles: {
      "page-state": ["pageFacts"],
      "automatic-fill": ["JobsAutomatic"],
      "source/content/shared/runtime-messages.js": ["jobsReportJobTitle"],
      "source/content/shared/answer-ui.js": ["jobsMountManualAnswerControls"],
      "source/content/shared/dom-controls.js": [
        "jobsFillAccount",
        "jobsWaitForXPathNodes",
      ],
    },
  },
);

const field = (caption, content) =>
  `<p>${caption}<br><span class="customFieldContainer">${content}</span></p>`;

const section = (title, html) =>
  `<table><tbody><tr><td><strong>${title}</strong></td></tr><tr><td>${html}</td></tr></tbody></table>`;

const portalUrl = "https://careers-fixture.icims.com/jobs/1/example/form";
const formUrl = "https://fixture.icims.com/forms?form=example";

function portalProgress(
  t,
  {
    forms = "1/2",
    step = "2 of 2",
    frameUrl = formUrl,
    sectionName = "Job Specific Forms",
    extra = "",
  } = {},
) {
  const { window } = new JSDOM(
    `<ol><li title="${sectionName} (Current Step)">
       <span>Step ${step}. ${sectionName}(Current Step)</span>
     </li></ol>
     <div>${sectionName} (${forms})</div>
     ${extra}
     <iframe id="icims_formFrame" src="${frameUrl}"></iframe>`,
    { url: portalUrl, runScripts: "outside-only" },
  );
  t.after(() => window.close());
  return window.eval(`(${inspectIcimsProgress.toString()})`)({
    formUrl,
    topUrl: portalUrl,
    jobId: "1",
    tenant: "fixture.icims.com",
  });
}

function fixture(
  t,
  html,
  {
    path = "/forms",
    autoClickNextPage = true,
    autoSubmit = false,
    portal = {},
    verificationPortal,
    progressMarkup = "",
    beforeProfile,
    buttons = '<button type="submit">Submit</button>',
    profile = {
      nameData: { firstName: "Example", lastName: "Applicant" },
      addressData: { city: "Home City", country: "United States" },
      employmentData: { eligibilityUS: true },
    },
  } = {},
) {
  const step = portalProgress(t, portal).step;
  const verifiedStep = verificationPortal
    ? portalProgress(t, verificationPortal).step
    : step;
  const w = new JSDOM(`${progressMarkup}<form>${html}${buttons}</form>`, {
    url: "https://fixture.icims.com" + path,
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  const doc = w.document,
    root = doc.querySelector("form"),
    tasks = [],
    phases = [],
    requests = [];
  let submits = 0;
  let stepReads = 0;
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "jobs:icims-iform-step")
          return { data: stepReads++ === 0 ? step : verifiedStep };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:review-present") return { ok: true };
        requests.push(message);
        return {
          data: {
            answers: fixtureAnswers(
              w.JobsProfileAnswers,
              message.fields || [],
              profile,
              message.formDocument.fields,
            ),
          },
        };
      },
    },
  };
  installFormTransport(w);
  w.eval(pageSource);
  w.pageFacts = { ...w.pageFacts, root: () => root };
  Object.assign(w, {
    jobsReportJobTitle: async () => {},
    jobsMountManualAnswerControls: async () => {},
    jobsFillAccount: async () => {},
    jobsWaitForXPathNodes: (xpath) => {
      const nodes = w.jobsFindXPath(xpath);
      return nodes ? Promise.resolve([nodes]) : new Promise(() => {});
    },
  });
  const advance = w.JobsAutomatic.advance;
  w.JobsAutomatic = {
    ...w.JobsAutomatic,
    advance: (options) => {
      const task = advance(options);
      tasks.push(task);
      return task;
    },
  };
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  const reader = w.JobsControlFields.create(doc, () => root);
  return {
    w,
    doc,
    root,
    reader,
    tasks,
    phases,
    requests,
    submits: () => submits,
    async run() {
      await w.icimsRunApplication({
        getProfile: async () => {
          beforeProfile?.(doc);
          return profile;
        },
        setMessage: (p) => phases.push(p),
        autofillSettings: { autoClickNextPage, autoSubmit },
        accountSettings: {},
        ctx: { isInvalid: false },
      });
      for (let i = 0; i < 12; i++) await Promise.resolve();
      await Promise.all(tasks);
    },
  };
}

test("last IForm holds final Submit even with automatic Next enabled", async (t) => {
  const f = fixture(
    t,
    field(
      "Signature",
      '<input type="checkbox" id="icims_f_signature" class="iCIMS_Forms_Qsignature" aria-label="Signature" required checked>',
    ),
    { portal: { forms: "2/2" } },
  );
  await f.run();
  assert.equal(f.doc.querySelector("#icims_f_signature").checked, true);
  assert.equal(f.submits(), 0);
  assert.ok(f.phases.includes("ready-submit"));
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("ambiguous or stale portal progress permits filling without a click", async (t) => {
  for (const portal of [
    { forms: "2/2", extra: "<div>Job Specific Forms (1/2)</div>" },
    { forms: "3/2", step: "2 of 4" },
    {
      forms: "1/2",
      extra: "<li>Step 1 of 2. Job Specific Forms(Current Step)</li>",
    },
    { forms: "2/2", step: "unavailable" },
    { forms: "", step: "2 of 2" },
    { forms: "2/2", frameUrl: formUrl + "-other" },
  ]) {
    const f = fixture(
      t,
      section(
        "PERSONAL",
        field("First Name", '<input aria-label="FirstName" required>'),
      ),
      {
        autoSubmit: true,
        portal,
      },
    );
    await f.run();
    assert.equal(
      f.doc.querySelector('input[aria-label="FirstName"]').value,
      "Example",
    );
    assert.equal(f.submits(), 0);
    assert.ok(f.phases.includes("page-complete"));
  }
});

test("IForm rechecks progress before pressing an initially intermediate button", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      verificationPortal: { forms: "2/2" },
    },
  );
  await f.run();
  assert.equal(f.submits(), 0);
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("IForm education, employer, and reference captions cannot borrow applicant identity or address", async (t) => {
  const f = fixture(
    t,
    section(
      "EDUCATION",
      field("City", '<input id="school-city" required>') +
        field(
          "Country",
          '<select><option value=""></option><option>United States</option></select>',
        ),
    ) +
      section(
        "EMPLOYMENT RECORD",
        field("Address", '<input id="employer-address" required>'),
      ) +
      section(
        "PROFESSIONAL REFERENCES",
        field("First Name", '<input id="reference-name">'),
      ),
  );
  const rows = f.reader.scan();
  assert.deepEqual(
    Array.from(rows, (row) => row.public.question),
    [
      "EDUCATION — City",
      "EDUCATION — Country",
      "EMPLOYMENT RECORD — Address",
      "PROFESSIONAL REFERENCES — First Name",
    ],
  );
  await f.run();
  for (const id of ["school-city", "employer-address", "reference-name"])
    assert.equal(f.doc.getElementById(id).value, "");
  assert.equal(f.submits(), 0);
});

test("IForm keeps entered answers and leaves an employment signature for confirmation", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>') +
      field(
        "Signature",
        '<input type="checkbox" id="icims_f_signature" class="iCIMS_Forms_Qsignature" aria-label="Signature" required>',
      ),
  );
  await f.run();
  assert.equal(
    f.doc.querySelector('input:not([type="checkbox"])').value,
    "Existing",
  );
  assert.equal(f.doc.querySelector('input[type="checkbox"]').checked, false);
  assert.equal(f.submits(), 0);
});

const voluntaryProfile = {
  nameData: { firstName: "Example", lastName: "Applicant" },
  employmentData: { veteran: false },
};
// Reduced from Cotiviti's nested IForm DOM. No standard labels surround these
// radios: the text is a sibling of each iCIMS wrapper, separated by BRs.
function voluntaryForm({
  hostname = "tenant.icims.com",
  title = "VOLUNTARY SELF-IDENTIFICATION OF VETERAN STATUS",
  name = "Example Applicant",
} = {}) {
  const choices = [
    [
      "ProtectedVeteran",
      "I IDENTIFY AS ONE OR MORE OF THE CLASSIFICATIONS OF PROTECTED VETERAN LISTED ABOVE",
    ],
    ["NotProtectedVeteran", "I AM NOT A PROTECTED VETERAN"],
    ["optout", "I DON'T WISH TO ANSWER"],
  ];
  const dom = new JSDOM(
    `<form><h1>${title}</h1><span>Instructions<br><br>${choices.map(([value, label]) => `<span class="iCIMS_Forms_RadioGroup iCIMS_Forms_QVeteran customFieldContainer"><input type="radio" name="icims_f_Veteran" id="icims_f_Veteran_${value}" value="${value}" aria-required="true" i_required="true"></span> ${label}<br><br>`).join("")}</span><input id="icims_f_Name" aria-label="Name" value="${name}"><span><input type="checkbox" class="iCIMS_Forms_Qsignature" id="icims_f_signature" aria-label="Signature" aria-required="true"></span><button type="submit">Submit</button></form>`,
    { url: `https://${hostname}/forms`, runScripts: "outside-only" },
  );
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector("form");
  w.chrome = { runtime: { sendMessage: async () => ({ data: [] }) } };
  w.eval(pageSource);
  const reader = w.JobsControlFields.create(doc, () => root, { write: true });
  const resolve = async (p = voluntaryProfile) => {
    const decisions = [];
    const rows = reader
      .scan()
      .filter((row) => w.JobsControlFields.needsAnswer(row.public));
    let result = await w.JobsAnswerResolver.resolve(
      rows.map((row) => ({
        ...row.public,
        node: row.node,
        options: (row.public.options || []).map((option) => option.label),
      })),
      p,
      { root, onDecision: (d) => decisions.push(d) },
    );
    const veteran = rows.findIndex(
      (row) => row.public.question === "Protected veteran status",
    );
    if (veteran >= 0 && !result.some((item) => item.index === veteran)) {
      const row = rows[veteran],
        spec = typedAnswer(
          w.JobsProfileAnswers,
          row.public.question,
          p,
          row.public,
        );
      const answer = w.JobsProfileAnswers.select(
        spec,
        row.public.options.map((o) => o.label),
      );
      if (answer) result = [{ index: veteran, answer }, ...result];
    }
    return { rows, result, decisions };
  };
  return { w, doc, root, reader, resolve, close: () => w.close() };
}

test("protected veteran choices respect nondisclosure and do not infer protected status from veteran Yes", async () => {
  const h = voluntaryForm();
  try {
    for (const [value, expected] of [
      ["undisclosed", "I DON'T WISH TO ANSWER"],
      [true, undefined],
      [undefined, undefined],
    ]) {
      const { result, decisions } = await h.resolve({
        ...voluntaryProfile,
        employmentData: { veteran: value },
      });
      assert.equal(
        result.find((answer) => answer.index === 0)?.answer,
        expected,
      );
      if (!expected) assert.equal(decisions[0].status, "unmatched");
    }
  } finally {
    h.close();
  }
});

test("signature checkbox mapping requires the identified voluntary IForm and the matching entered name", async () => {
  for (const config of [
    { hostname: "other.example" },
    { title: "Employment Agreement" },
    { name: "Different Person" },
    { name: "" },
  ]) {
    const h = voluntaryForm(config);
    try {
      const { decisions } = await h.resolve();
      const decision = decisions.find(
        (item) => item.field === "nameData.fullName",
      );
      assert.equal(decision.status, "unmatched");
      assert.equal(decision.profileAnswer.reason, "signature_requires_input");
      assert.equal(h.doc.querySelector("#icims_f_signature").checked, false);
    } finally {
      h.close();
    }
  }
  const h = voluntaryForm();
  try {
    const value = h.w.JobsProfileAnswers.resolve(
      "Signature",
      voluntaryProfile,
      {
        type: "text",
      },
    );
    assert.equal(
      value.answer,
      "Example Applicant",
      "text signatures retain the full name",
    );
  } finally {
    h.close();
  }
});
