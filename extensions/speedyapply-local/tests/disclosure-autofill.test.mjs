import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readCustomModules } from "./helpers/runtime-source.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";

const scripts = await readCustomModules([
  "control-fields",
  "answer-resolver",
  "review-presenter",
  "ai-review",
  "operation-context",
  "automatic-fill",
]);
function fixture(
  t,
  html,
  employmentData = { veteran: false, disability: false },
) {
  const w = new JSDOM(`<form>${html}</form>`, {
    url: "https://jobs.example.test/apply",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  let aiCalls = 0;
  const events = [];
  const profile = { employmentData };
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsAnswerMemory = { remember() {}, discardReview() {} };
  w.JobsDiagnostics = { note: (...args) => events.push(args), answers() {} };
  w.chrome = {
    runtime: {
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          aiCalls++;
          throw Error("provider offline");
        }
        return { data: [] };
      }),
    },
  };
  for (const script of scripts) w.eval(script);
  return {
    w,
    profile,
    events,
    aiCalls: () => aiCalls,
    run: () =>
      w.JobsAutomatic.advance({
        root: w.document.querySelector("form"),
        profile,
        action: "fill",
        resolveAnswers: w.JobsAnswerResolver.resolve,
        autoConfirm: true,
      }),
  };
}
const veteranOptions = [
  "I am not a protected veteran",
  "I identify as one or more of the classifications of a protected veteran",
  "I don't wish to answer",
];
const disabilityOptions = [
  "Yes, I have a disability, or have had one in the past.",
  "No, I do not have a disability and have not had one in the past.",
  "I do not want to answer.",
];
const select = (id, question, labels) =>
  `<label>${question}<select id="${id}" required><option value="">Choose</option>${labels.map((label, i) => `<option value="${i}">${label}</option>`).join("")}</select></label>`;

test("shared disclosure questions and nominal option labels fill with the provider offline", async (t) => {
  const cases = [
    ["What is your veteran status?*", veteranOptions, "0"],
    ["Please select your Veteran's status.", veteranOptions, "0"],
    ["Do you identify as a veteran?", veteranOptions, "0"],
    [
      "Are you a protected veteran? (definitions)",
      ["Yes", "No", "Prefer not to answer"],
      "1",
    ],
    [
      "Veteran Status",
      [
        "Declines to Self-Identify",
        "Not a Protected Veteran",
        "Protected Veteran",
      ],
      "1",
    ],
    [
      "Do you have (or have a history/record of having) a disability? (definitions)",
      disabilityOptions,
      "1",
    ],
    ["Do you claim disability status?", ["Yes", "No"], "1"],
    ["Do you identify as having a disability?", ["Yes", "No"], "1"],
  ];
  const h = fixture(
    t,
    cases
      .map(([question, labels], i) => select(`f${i}`, question, labels))
      .join(""),
  );
  assert.equal(await h.run(), true, JSON.stringify(h.events));
  assert.equal(h.aiCalls(), 0);
  cases.forEach(([, , expected], i) =>
    assert.equal(h.w.document.getElementById(`f${i}`).value, expected),
  );
});

test("independent disability statement checkboxes agree with the explicit Profile fact", async (t) => {
  for (const value of [true, false, "undisclosed"]) {
    const h = fixture(
      t,
      disabilityOptions
        .map(
          (label, i) =>
            `<label><input id="f${i}" type="checkbox">${label}</label>`,
        )
        .join(""),
      { disability: value },
    );
    const api = h.w.JobsProfileAnswers;
    for (let i = 0; i < 2; i++) {
      const answer = api.resolve(disabilityOptions[i], h.profile, {
        inputType: "checkbox",
      });
      assert.equal(
        answer?.answer,
        i === (value === true ? 0 : value === false ? 1 : -1) ? "Yes" : "No",
      );
    }
    // A standalone nondisclosure statement has no demographic topic of its own.
    assert.equal(
      api.resolve(disabilityOptions[2], h.profile, { inputType: "checkbox" }),
      null,
    );
  }
  const h = fixture(
    t,
    disabilityOptions
      .slice(0, 2)
      .map(
        (label, i) =>
          `<label><input id="f${i}" type="checkbox">${label}</label>`,
      )
      .join(""),
  );
  assert.equal(await h.run(), true, JSON.stringify(h.events));
  assert.equal(h.aiCalls(), 0);
  assert.equal(h.w.document.getElementById("f0").checked, false);
  assert.equal(h.w.document.getElementById("f1").checked, true);
});

test("accepted types use the declared scope and original option values without a second answer", async (t) => {
  const h = fixture(
    t,
    [
      select("terms", "Contact permission", ["Decline", "I agree"]),
      select("site", "Work arrangement", ["No", "Yes"]),
      select("hours", "12-week placement", ["Yes", "No"]),
      select("start", "First available date", [
        "Immediately",
        "3–6 months",
        "6+ months",
      ]),
    ].join(""),
  );
  const date = new Date();
  date.setDate(15);
  date.setMonth(date.getMonth() + 5);
  h.profile.applicationData = {
    defaultAnswers: ["terms", "location", "arrangements"],
    weeklyHours: "20",
    earliestStartDate: date.toISOString().slice(0, 10),
  };
  h.w.document
    .getElementById("hours")
    .setAttribute("aria-describedby", "detail");
  h.w.document
    .querySelector("form")
    .insertAdjacentHTML(
      "beforeend",
      '<div id="detail">Minimum 30 hours weekly</div>',
    );
  const types = [
    { type: "application_terms", parameters: { affirm: "I agree" } },
    { type: "onsite", parameters: { arrangement: "onsite" } },
    {
      type: "weekly_hours_minimum",
      parameters: { requiredHours: "30", comparison: "gte" },
    },
    { type: "start_date" },
  ];
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (m) =>
    m.type === "jobs:question-types"
      ? {
          data: {
            types: Object.fromEntries(
              m.fields.map((f) => [f.fieldId, types[Number(f.fieldId)]]),
            ),
          },
        }
      : send(m);
  assert.equal(await h.run(), true, JSON.stringify(h.events));
  assert.equal(h.aiCalls(), 0);
  for (const id of ["terms", "site", "hours", "start"])
    assert.equal(h.w.document.getElementById(id).value, "1", id);
});
test("a combobox placeholder is presentation, while real help remains question context", async (t) => {
  const h = fixture(
    t,
    `<fieldset><legend>Veteran Status*</legend><div class="select__control"><div id="choice-placeholder" class="select__placeholder">Select...</div><input id="veteran" role="combobox" aria-describedby="choice-placeholder"></div></fieldset>`,
  );
  const reader = h.w.JobsControlFields.create(h.w.document, () =>
    h.w.document.querySelector("form"),
  );
  const row = reader.scan().find((row) => row.node.id === "veteran");
  assert.equal(row.description, "");
  const [decision] = await h.w.JobsAnswerResolver.resolve(
    [{ ...row.public, node: row.node, options: veteranOptions }],
    h.profile,
    { root: h.w.document.querySelector("form") },
  );
  assert.equal(decision?.answer, veteranOptions[0]);
  const help = h.w.document.createElement("p");
  help.textContent = "Include the status of your spouse.";
  row.node.closest("fieldset").append(help);
  const refreshed = reader.scan().find((row) => row.node.id === "veteran");
  assert.match(refreshed.description, /spouse/);
  const results = await h.w.JobsAnswerResolver.resolve(
    [{ ...refreshed.public, node: refreshed.node, options: veteranOptions }],
    h.profile,
    { root: h.w.document.querySelector("form") },
  );
  assert.equal(results.length, 0);
});

test("missing facts, protected categories and compound disclosures retain AI fallback", (t) => {
  const h = fixture(t, "");
  for (const question of [
    "Family members' Veterans Status",
    "Veterans Status verification consent",
    "Do you have a disability or a family member employed here?",
    "Are you a veteran or active member of the United States Armed Forces?",
    "Are you a U.S. military veteran?",
    "Have you ever had a disability?",
    "Are you a disabled veteran?",
    "Do you have a disability? (or need accommodations)",
  ])
    assert.equal(
      h.w.JobsProfileAnswers.resolve(question, h.profile),
      null,
      question,
    );
  assert.equal(
    h.w.JobsProfileAnswers.resolve("What is your veteran status?", {
      employmentData: {},
    })?.answer ?? null,
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      "Are you a protected veteran? (definitions)",
      { employmentData: { veteran: true } },
    )?.answer ?? null,
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      disabilityOptions[0],
      { employmentData: {} },
      { inputType: "checkbox" },
    ),
    null,
  );
  assert.equal(
    h.w.JobsProfileAnswers.resolve(
      "I am not a protected veteran",
      { employmentData: { veteran: true } },
      { inputType: "checkbox" },
    ),
    null,
  );
});

test("disclosure direction and employer evidence flow through the normal writer without model answers", async (t) => {
  const cases = [
    [
      "Could prior access to confidential material compromise your judgment?",
      ["Yes", "No"],
      "conflicts",
      "No",
    ],
    [
      "Do you have ties to our suppliers or competitors?",
      ["No", "Yes"],
      "conflicts",
      "No",
    ],
    [
      "Can you confirm you have no outside interests?",
      ["No", "Yes"],
      "conflicts",
      "Yes",
    ],
    [
      "Which restrictions apply to you?",
      ["Exclusivity", "None of these", "Other"],
      "obligations",
      "None of these",
    ],
    ["Have you been a government employee?", ["Yes", "No"], "government", "No"],
    ["Have you ever worked at Example Systems?", ["Yes", "No"], null, "Yes"],
  ];
  const h = fixture(
    t,
    cases.map(([q, labels], i) => select("q" + i, q, labels)).join(""),
  );
  h.profile.applicationData = {
    defaultAnswers: ["conflicts", "government", "obligations"],
  };
  h.profile.jobData = [
    { company: "Example Systems", currentlyWorkHere: false },
  ];
  const fallback = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) => {
    if (msg.type !== "jobs:question-types") return fallback(msg);
    const types = {};
    for (const f of msg.fields) {
      const [, , declaration, label] = cases.find(([q]) =>
        f.question.includes(q),
      );
      types[f.fieldId] = declaration
        ? { type: "special_disclosure", factChoice: { declaration, label } }
        : {
            type: "employer_history",
            factChoice: { employer: "Example Systems", label },
          };
    }
    return { data: { types } };
  };
  assert.equal(await h.run(), true, JSON.stringify(h.events));
  assert.equal(h.aiCalls(), 0);
  cases.forEach(([, labels, , target], i) =>
    assert.equal(
      h.w.document.getElementById("q" + i).value,
      String(labels.indexOf(target)),
    ),
  );
});
