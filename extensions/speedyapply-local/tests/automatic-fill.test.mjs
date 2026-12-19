import { confirmedAnswer, confirmedDraft } from "./helpers/verified-answer.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
const codes = await Promise.all(
  [
    "job-match-rules",
    "job-match",
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "workday-controls",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) =>
    readWithDependencies(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const memoryCode = await readWithDependencies(
  new URL("../src/custom/answer-memory.js", import.meta.url),
  "utf8",
);
function setup(
  html,
  answer,
  {
    listeners = null,
    url = "https://jobs.ashbyhq.com/test/role/application",
  } = {},
) {
  const dom = new JSDOM(
    "<form>" + html + '</form><button id="submit">Submit</button>',
    {
      url,
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    profile = { profileName: "Intern", employmentData: { sponsorship: false } },
    events = [],
    saved = [],
    storage = new Set();
  let calls = 0,
    clicks = 0,
    bound = profile;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.JobsAnswerMemory = {
    remember: (q, n, options) => saved.push([q, n, options]),
    confirmReview: () => {},
  };
  w.chrome = {
    storage: {
      onChanged: {
        addListener: (fn) => storage.add(fn),
        removeListener: (fn) => storage.delete(fn),
      },
    },
    runtime: {
      // Opt-in: side-panel and console commands reach the page's listeners.
      ...(listeners
        ? {
            id: "extension-fixture",
            onMessage: { addListener: (fn) => listeners.push(fn) },
          }
        : {}),
      sendMessage: async (message) => {
        if (message.type === "jobs:tab-profile")
          return {
            data: {
              id: "intern",
              tabId: 1,
              profile: {
                employmentData: bound.employmentData,
                profileName: bound.profileName,
                ...(bound.jobData ? { jobData: bound.jobData } : {}),
              },
            },
          };
        calls++;
        return { data: { answers: await answer(message, w) } };
      },
    },
  };
  codes.forEach((code) => w.eval(code));
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });
  mountReviewPanel(w);
  w.document.querySelector("#submit").onclick = () => clicks++;
  const run = (options = {}) =>
    w.JobsAutomatic.advance({
      root: w.document.querySelector("form"),
      profile,
      selector: "#submit",
      action: "submit",
      autoConfirm: false,
      ...options,
    });
  return {
    w,
    run,
    profile,
    events,
    saved,
    calls: () => calls,
    clicks: () => clicks,
    setProfile: (value) => {
      bound = value;
      for (const fn of storage)
        fn(
          { profile_1: { newValue: { id: "intern", profile: bound } } },
          "session",
        );
    },
    close: () => w.close(),
  };
}
const reply = (field, value) =>
  ["text", "textarea"].includes(field.type)
    ? confirmedDraft(field, value)
    : confirmedAnswer(field, {
        fieldId: field.fieldId,
        kind: "answer",
        value,
        source: "ai",
      });

test("applicant instructions on the page and question allow ordinary autofill", async () => {
  const h = setup(
    `<p>Please complete this application independently. Do not use AI tools during the application process.</p>
     <label>Describe a project. Please do not use AI in your answer.
       <textarea id="project" required></textarea>
     </label>`,
    async ({ fields }) =>
      fields.map((field) => reply(field, "I built a course planner.")),
  );
  try {
    await h.run({ action: "fill" });
    assert.equal(h.calls(), 1);
    assert.equal(
      h.w.document.querySelector("#project").value,
      "I built a course planner.",
    );
  } finally {
    h.close();
  }
});

for (const [scenario, expected] of [
  ["ended", ""],
  ["late parser", ""],
  ["current", "Current Labs"],
  ["preexisting", "Former Labs"],
  ["operator", "Former Labs"],
  ["unconfirmed upload", "Former Labs"],
]) {
  test(`resume parsing reconciles optional current employment: ${scenario}`, async () => {
    const h = setup(
      '<input name="org">',
      async () => assert.fail("Current employment should be handled locally"),
      { url: "https://jobs.lever.co/example/role/apply" },
    );
    try {
      h.profile.jobData = [
        { company: "Former Labs", currentlyWorkHere: false },
        ...(scenario === "current"
          ? [{ company: "Current Labs", currentlyWorkHere: true }]
          : []),
      ];
      const input = h.w.document.querySelector('[name="org"]');
      if (scenario === "preexisting") input.value = "Former Labs";
      const result = await h.run({
        action: "fill",
        stopBefore: "submit",
        fill: (_current, captureResumePrefill) =>
          captureResumePrefill(async () => {
            await Promise.resolve();
            if (scenario === "late parser")
              h.w.setTimeout(() => (input.value = "Former Labs"), 60);
            else input.value = "Former Labs";
            if (scenario === "operator")
              h.w.ledgerFor(input.form).take(input, "user");
            return scenario === "unconfirmed upload" ? null : input;
          }),
      });
      assert.equal(input.value, expected);
      assert.equal(
        result,
        ["ended", "late parser", "current"].includes(scenario),
      );
      assert.equal(h.clicks(), 0);
      assert.equal(h.calls(), 0);
    } finally {
      h.close();
    }
  });
}

test("resume parsing cannot overwrite an edit made while awaiting review", async () => {
  const h = setup(
    '<label>Current company<input name="org"></label><label>Team<select required><option value="">Choose</option><option value="Platform">Platform</option></select></label>',
    async ({ fields }) => fields.map((field) => reply(field, "Platform")),
  );
  try {
    h.profile.jobData = [{ company: "Former Labs", currentlyWorkHere: false }];
    const input = h.w.document.querySelector('[name="org"]');
    await h.run({
      action: "fill",
      stopBefore: "submit",
      fill: (_current, captureResumePrefill) =>
        captureResumePrefill(() => ({})),
    });
    assert.equal(h.w.JobsAIReview.pending(), true);
    input.value = "Former Labs";
    await h.w.JobsAIReview.confirm();
    assert.equal(input.value, "Former Labs");
  } finally {
    h.close();
  }
});

test("the review can clear a former company from an optional text field", async () => {
  const h = setup(
    '<label>Current company<input value="Former Labs"></label>',
    async () => assert.fail("Current employment should be handled locally"),
  );
  try {
    h.profile.jobData = [{ company: "Former Labs", currentlyWorkHere: false }];
    assert.equal(await h.run({ action: "fill", stopBefore: "submit" }), false);
    const form = h.w.document.querySelector("form");
    const review = h.w.JobsAIReview.remoteState(form);
    const [item] = review.items;
    const result = await h.w.JobsAIReview.remoteAnswer(
      form,
      review.id,
      item.itemId,
      { value: "", version: item.version },
      () => true,
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(form.querySelector("input").value, "");
    assert.equal(h.saved.length, 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const [label, former, action = "submit"] of [
  ["Current company", true],
  ["Current company", true, "fill"],
  ["Current employer", true],
  ["Current job title", true],
  ["Previous employer", false],
  ["Current company", false],
])
  test(`known former employment requires confirmation: ${label}/${former}/${action}`, async () => {
    const value = label === "Current job title" ? "Researcher" : "Example Labs";
    const parsedBySite = label === "Current company" && former;
    const h = setup(
      `<label>${label}<input name="org" required value="${parsedBySite ? "" : value}"></label>`,
      async () => assert.fail("The site already supplied a value"),
    );
    try {
      h.profile.jobData = [
        { company: "Example Labs", jobTitle: "Researcher", endDate: "2024-06" },
        ...(label === "Current company" && !former
          ? [{ company: "Example Labs", currentlyWorkHere: true }]
          : []),
      ];
      const phases = [];
      let reservations = 0;
      h.w.JobsSubmissionGuard = {
        allowed: () => true,
        guard: (fn) => fn,
        verify: () => {},
        beforeNavigate: async () => {
          reservations++;
        },
        clickNavigate: (_action, button) => {
          button.click();
          return true;
        },
      };
      const input = h.w.document.querySelector("[name=org]");
      assert.equal(
        await h.run({
          action,
          stopBefore: "submit",
          ...(parsedBySite
            ? {
                fill: () => {
                  input.value = value;
                },
              }
            : {}),
          autoConfirm: true,
          setMessage: (phase) => phases.push(phase),
        }),
        !former,
      );
      assert.equal(input.value, value);
      assert.equal(h.clicks(), former ? 0 : 1);
      if (former) {
        assert.equal(
          reservations,
          0,
          "review must precede submission preparation",
        );
        assert.equal(phases.at(-1), "ai-review");
        assert.match(
          h.w.document.querySelector("#jobs-ai-review").shadowRoot.textContent,
          /待你确认/,
        );
        assert.match(
          h.w.document
            .querySelector("#jobs-ai-review")
            .shadowRoot.querySelector(".input-hint").textContent,
          /已结束的任职/,
        );
        await h.w.JobsAIReview.confirm();
        assert.equal(h.clicks(), action === "submit" ? 1 : 0);
        assert.equal(reservations, action === "submit" ? 1 : 0);
      }
    } finally {
      h.close();
    }
  });

for (const employed of [false, true])
  test(`optional current employment uses only current Profile facts (employed=${employed})`, async () => {
    const h = setup(
      '<label>Current Company<input id="company"></label><label>Current job title<input id="title"></label>',
      async () => assert.fail("Optional current employment does not go to AI"),
      { url: "https://job-boards.greenhouse.io/example/jobs/12345" },
    );
    try {
      const resolveAnswers = installAnswerResolver(h.w);
      h.profile.jobData = [
        {
          company: "Former Labs",
          jobTitle: "Former Engineer",
          endDate: "2024-06",
        },
        ...(employed
          ? [
              {
                company: "Current Labs",
                jobTitle: "Current Engineer",
                currentlyWorkHere: true,
              },
            ]
          : []),
      ];
      const decisions = [];
      assert.equal(
        await h.run({
          action: "fill",
          resolveAnswers: (fields, profile, options) =>
            resolveAnswers(fields, profile, {
              ...options,
              onDecision(decision) {
                decisions.push(decision);
                options.onDecision(decision);
              },
            }),
        }),
        true,
      );
      assert.equal(h.calls(), 0, JSON.stringify(decisions));
      assert.equal(h.w.JobsAIReview.pending(), false);
      assert.equal(
        h.w.document.querySelector("#company").value,
        employed ? "Current Labs" : "",
      );
      assert.equal(
        h.w.document.querySelector("#title").value,
        employed ? "Current Engineer" : "",
      );
    } finally {
      h.close();
    }
  });

for (const [site, url, fields] of [
  [
    "Ashby",
    "https://jobs.ashbyhq.com/example/role/application",
    "<label>Current Company<input required></label><label>Current job title<input required></label>",
  ],
  [
    "Lever",
    "https://jobs.lever.co/example/role/apply",
    '<input name="org" required>',
  ],
  [
    "Rippling",
    "https://ats.rippling.com/example/jobs/role/apply",
    '<input data-input="current_company" required>',
  ],
]) {
  test(
    site +
      " resolves required current employment from the same completed history",
    async () => {
      const h = setup(
        fields,
        async () => assert.fail("Current employment should be decided locally"),
        { url },
      );
      try {
        h.profile.jobData = [
          {
            company: "Example Systems",
            jobTitle: "Engineering Intern",
            currentlyWorkHere: false,
            endDate: "2026-08",
          },
          {
            company: "Former Labs",
            jobTitle: "Intern",
            currentlyWorkHere: false,
            endDate: "2025-09",
          },
        ];
        assert.equal(
          await h.run({
            action: "fill",
            resolveAnswers: installAnswerResolver(h.w),
          }),
          true,
        );
        for (const input of h.w.document.querySelectorAll("input"))
          assert.equal(input.value, "N/A");
        assert.equal(h.calls(), 0);
        assert.equal(h.w.JobsAIReview.pending(), false);
      } finally {
        h.close();
      }
    },
  );
}

for (const [scenario, jobData, expected] of [
  [
    "both jobs ended",
    [
      { company: "First", currentlyWorkHere: false },
      { company: "Second", endDate: "2020-08" },
    ],
    "No",
  ],
  [
    "several current jobs",
    [
      { company: "First", currentlyWorkHere: true },
      { jobTitle: "Tutor", currentlyWorkHere: true },
    ],
    "Yes",
  ],
  ["incomplete history", [{ company: "Unspecified" }], ""],
  ["no history", [], ""],
]) {
  test(
    "general employment status uses only local work history: " + scenario,
    async () => {
      const h = setup(
        [
          "<option>Yes</option><option>No</option>",
          "<option>No</option><option>Yes</option>",
        ]
          .map(
            (options) =>
              `<label>Are you currently employed?*<select required><option value="">Choose</option>${options}</select></label>`,
          )
          .join(""),
        async () => assert.fail("Only the question type should be requested"),
      );
      try {
        h.w.chrome.runtime.sendMessage = withQuestionTypes(
          h.w.chrome.runtime.sendMessage,
        );
        h.profile.jobData = jobData;
        await h.run({
          action: "fill",
          resolveAnswers: installAnswerResolver(h.w),
        });
        assert.equal(h.calls(), 0);
        for (const select of h.w.document.querySelectorAll("select"))
          assert.equal(select.value, expected);
        assert.equal(h.w.JobsAIReview.pending(), !expected);
      } finally {
        h.close();
      }
    },
  );
}

test("a specific employer cannot inherit general employment status", async () => {
  const h = setup(
    '<label>Are you currently employed by Example Labs?<select required><option value="">Choose</option><option>Yes</option><option>No</option></select></label>',
    async ({ fields }) => fields.map((field) => reply(field, "No")),
  );
  try {
    h.w.chrome.runtime.sendMessage = withQuestionTypes(
      h.w.chrome.runtime.sendMessage,
    );
    h.profile.jobData = [
      { company: "Another Company", currentlyWorkHere: true },
    ];
    await h.run({ action: "fill", resolveAnswers: installAnswerResolver(h.w) });
    assert.equal(h.calls(), 1);
    assert.equal(h.w.document.querySelector("select").value, "No");
  } finally {
    h.close();
  }
});

for (const [description, jobData, control, expected, reviewReason] of [
  [
    "matching option",
    [{ company: "Former Labs", currentlyWorkHere: false }],
    '<select required><option value="">Choose</option><option>Former Labs</option><option>Not currently employed</option></select>',
    "Not currently employed",
  ],
  [
    "no matching option",
    [{ company: "Former Labs", currentlyWorkHere: false }],
    '<select required><option value="">Choose</option><option>Former Labs</option></select>',
    "",
    /没有在职岗位/,
  ],
  [
    "unknown status",
    [{ company: "Unspecified" }],
    "<input required>",
    "",
    /无法确定当前任职/,
  ],
]) {
  test("required current employer with " + description, async () => {
    const h = setup("<label>Current Company" + control + "</label>", async () =>
      assert.fail("No current employer should be guessed"),
    );
    try {
      h.profile.jobData = jobData;
      assert.equal(
        await h.run({
          action: "fill",
          resolveAnswers: installAnswerResolver(h.w),
        }),
        !reviewReason,
      );
      assert.equal(
        h.w.document.querySelector("form input, form select").value,
        expected,
      );
      assert.equal(h.calls(), 0);
      assert.equal(h.w.JobsAIReview.pending(), !!reviewReason);
      if (reviewReason)
        assert.match(
          h.w.document
            .querySelector("#jobs-ai-review")
            .shadowRoot.querySelector(".input-hint").textContent,
          reviewReason,
        );
    } finally {
      h.close();
    }
  });
}

for (const [code, phase] of [
  ["submission_pending", "submission-unconfirmed"],
  ["submission_confirmed", "previously-confirmed"],
])
  test(`a complete form retains the server submission stop through passive updates: ${code}`, async () => {
    const h = setup(
      '<label>Name<input required value="Example"></label>',
      async () => [],
    );
    try {
      const phases = [];
      h.w.JobsSubmissionGuard = {
        allowed: () => true,
        guard: (fn) => fn,
        verify: () => {},
        beforeNavigate: async () => {
          throw Object.assign(Error("Existing submission"), { code });
        },
      };
      const wrapped = h.w.JobsAutomatic.observe({
        setMessage: (value) => phases.push(value),
        getProfile: async () => h.profile,
      });
      await h.run({ setMessage: wrapped.setMessage });
      assert.equal(phases.at(-1), phase);
      const stoppedAt = phases.length;
      h.w.document
        .querySelector("input")
        .dispatchEvent(new h.w.Event("input", { bubbles: true }));
      wrapped.setMessage("page-complete");
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert.equal(phases.at(-1), phase);
      assert(!phases.slice(stoppedAt).includes("page-complete"));
      assert.equal(h.clicks(), 0);
      assert.equal(h.calls(), 0);
      assert(!h.events.some(([type]) => type === "auto_navigation_attempt"));
      wrapped.setMessage("confirmed");
      assert.equal(phases.at(-1), "confirmed");
    } finally {
      h.close();
    }
  });

test("AI receives the single-URL constraint and its bound answer can fill the field", async () => {
  const h = setup(
    '<label>Work sample<input type="url" required></label>',
    async ({ fields: [field] }) => {
      assert.equal(field.type, "url");
      assert.match(field.description, /accepts one absolute URL/);
      return [reply(field, "https://example.test/work")];
    },
  );
  try {
    await h.run({ action: "fill" });
    assert.equal(
      h.w.document.querySelector("input").value,
      "https://example.test/work",
    );
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const scenario of ["complete", "changed", "oversized"])
  test(`terms context reaches verification and remains current: ${scenario}`, async () => {
    const body =
      "Application processing only. ".repeat(
        scenario === "oversized" ? 800 : 100,
      ) + "No unrelated marketing.";
    const h = setup(
      `<fieldset><legend>Terms and Conditions</legend><p id="terms-body">${body}</p><label><input type="checkbox" required>Yes, I have read the above mentioned Terms and Conditions and consent to all of them.</label></fieldset>`,
      async (message, w) => {
        if (scenario === "changed" && message.fields[0].description !== body) {
          assert.equal(
            message.fields[0].description,
            "Different terms now apply.",
          );
          assert.equal(w.document.querySelector("input").checked, false);
          return message.fields.map((field) => ({
            fieldId: field.fieldId,
            state: "needs_input",
            value: null,
            source: "unknown",
            needsConfirmation: true,
          }));
        }
        assert.equal(message.fields[0].description, body);
        if (scenario === "changed")
          w.document.getElementById("terms-body").textContent =
            "Different terms now apply.";
        return message.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            state: "answer",
            value: true,
            source: "profile",
            needsConfirmation: false,
          }),
        );
      },
    );
    try {
      await h.run({ action: "fill" });
      assert.equal(
        h.calls(),
        scenario === "oversized" ? 0 : scenario === "changed" ? 2 : 1,
      );
      assert.equal(
        h.w.document.querySelector("input").checked,
        scenario === "complete",
      );
      assert.equal(h.clicks(), 0);
      if (scenario === "changed")
        assert(h.events.some(([type]) => type === "auto_answer_obsolete"));
    } finally {
      h.close();
    }
  });

test("shared prose reaches AI while pending status and write feedback do not cancel the batch", async () => {
  const h = setup(
    '<p id="shared">Shared instructions before all questions.</p><label>Independent choice<input type="checkbox" required></label><label>Separate signature<input type="checkbox" required></label>',
    async (message, w) => {
      assert.equal(message.fields.length, 2);
      assert.equal(message.formDocument.fields.length, 2);
      assert.equal(h.calls(), 1, "unrelated text must not request AI again");
      assert.match(
        message.formDocument.text,
        /Shared instructions before all questions/,
      );
      w.document.getElementById("shared").textContent = "Loading complete.";
      w.document.querySelector("input").addEventListener("change", () => {
        w.document.getElementById("shared").textContent = "1 of 2 complete.";
      });
      return message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "answer",
          value: true,
          source: "profile",
          needsConfirmation: false,
        }),
      );
    },
  );
  try {
    await h.run({ action: "fill" });
    assert.equal(h.calls(), 1);
    assert([...h.w.document.querySelectorAll("input")].every((n) => n.checked));
    assert.equal(
      h.w.document.getElementById("shared").textContent,
      "1 of 2 complete.",
    );
    assert.equal(h.clicks(), 0);
    assert(!h.events.some(([type]) => type === "auto_answer_obsolete"));
  } finally {
    h.close();
  }
});

test("a changed field description retries only that field and keeps the rest of the batch", async () => {
  const h = setup(
    '<fieldset><legend>Terms and Conditions</legend><p id="terms">Application processing only.</p><label><input id="changed" type="checkbox" required>I consent to these terms.</label></fieldset><label>Independent choice<input id="stable" type="checkbox" required></label>',
    async (message, w) => {
      if (h.calls() === 1) {
        assert.equal(message.fields.length, 2);
        w.document.getElementById("terms").textContent =
          "Different terms apply.";
        return message.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            state: "answer",
            value: true,
            source: "profile",
            needsConfirmation: false,
          }),
        );
      }
      assert.equal(h.calls(), 2);
      assert.equal(message.fields.length, 1);
      assert.equal(message.fields[0].description, "Different terms apply.");
      assert.equal(w.document.getElementById("changed").checked, false);
      assert.equal(w.document.getElementById("stable").checked, true);
      return message.fields.map((field) => ({
        fieldId: field.fieldId,
        state: "needs_input",
        value: null,
        source: "unknown",
        needsConfirmation: true,
      }));
    },
  );
  try {
    await h.run({ action: "fill" });
    assert.equal(h.calls(), 2);
    assert.equal(h.w.document.getElementById("changed").checked, false);
    assert.equal(h.w.document.getElementById("stable").checked, true);
    assert(
      h.events.some(
        ([type, , detail]) =>
          type === "auto_answer_obsolete" && detail === "control_changed",
      ),
    );
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const question of [
  "Have you ever been convicted of a felony?",
  "Do you hold a security clearance?",
  "Are you a U.S. person under ITAR?",
  "Are you bound by a non-compete agreement?",
])
  test(`a reply missing its request binding cannot write: ${question}`, async () => {
    const h = setup(
      `<label>${question}<select required><option value="">Select</option><option value="no">No</option></select></label>`,
      async (message) =>
        message.fields.map((field) => ({
          ...reply(field, "no"),
          requestBinding: null,
          source: "profile",
          needsConfirmation: false,
        })),
    );
    try {
      assert.equal(await h.run({ action: "next", autoConfirm: true }), false);
      assert.equal(h.w.document.querySelector("select").value, "");
      assert.equal(h.clicks(), 0);
      assert.equal(
        h.events.some(([type]) => type === "auto_review_automatic"),
        false,
      );
      assert.equal(h.calls(), 1);
    } finally {
      h.close();
    }
  });

for (const scenario of [
  { prior: "binding", continues: true },
  { prior: "rule", continues: true },
  {
    prior: "binding",
    source: "suggestion",
    confirmation: true,
    continues: true,
  },
  { prior: "binding", source: "suggestion", continues: true },
  { prior: "binding", outcome: "lost" },
  { prior: "binding", outcome: "invalid" },
  { prior: "missing-fact", continues: true },
])
  test(`AI recovery after ${scenario.prior}: ${scenario.outcome || scenario.source || (scenario.confirmation ? "explicit review" : scenario.continues ? "continue" : "fact review")}`, async () => {
    const h = setup(
      '<label>Overall*<select required><option value="">Select</option><option value="high">High</option></select></label>',
      async (message) =>
        message.fields.map((field) =>
          confirmedAnswer(field, {
            ...reply(field, "high"),
            source: scenario.source || "profile",
            needsConfirmation:
              scenario.source === "suggestion" ||
              scenario.confirmation === true,
          }),
        ),
    );
    try {
      const select = h.w.document.querySelector("select");
      select.addEventListener("change", () => {
        if (scenario.outcome === "lost") select.value = "";
        if (scenario.outcome === "invalid")
          select.setCustomValidity("Fixture validation failure");
      });
      const result = await h.run({
        action: "next",
        autoConfirm: true,
        fill: async () => {
          if (scenario.prior === "binding")
            await h.w.JobsFormPipeline.bind([
              {
                name: "language-level",
                find: () => select,
                answer: h.w.JobsProfileAnswers.literalSpec(
                  "language_proficiency",
                  "Unmapped fixture level",
                ),
              },
            ]);
        },
        resolveAnswers: async () =>
          scenario.prior === "rule"
            ? [
                {
                  index: 0,
                  status: "answered",
                  source: "profile",
                  answer: "Unmapped fixture level",
                },
              ]
            : scenario.prior === "missing-fact"
              ? [
                  {
                    index: 0,
                    status: "needs-input",
                    reason: "Missing explicit fact",
                    profileAnswer: { profileOnly: true },
                  },
                ]
              : [],
      });
      assert.equal(h.calls(), 1, "AI receives the unresolved field once");
      assert.equal(result, !!scenario.continues);
      assert.equal(h.clicks(), scenario.continues ? 1 : 0);
      assert.equal(select.value, scenario.outcome === "lost" ? "" : "high");
      assert.equal(
        h.events.some(([type]) => type === "auto_review_automatic"),
        !!scenario.continues,
      );
      if (scenario.prior !== "missing-fact")
        assert(h.events.some(([type]) => type === "auto_decider_abstained"));
    } finally {
      h.close();
    }
  });

test("fill state machine rejects premature navigation and cannot replay a recorded attempt", () => {
  const h = setup("", async () => []);
  try {
    const flow = h.w.JobsAutomatic.createFlow();
    assert.throws(() => flow.navigate("submit"), /cannot be replayed/);
    for (const state of [
      "verifying",
      "filling",
      "scanning",
      "resolving",
      "writing",
      "scanning",
      "review",
      "verifying",
      "checking",
    ])
      flow.move(state);
    flow.navigate("submit");
    assert.equal(flow.state, "navigation-attempted");
    assert.equal(flow.block(), false);
    assert.equal(flow.cancel(), false);
    assert.throws(() => flow.move("checking"), /Invalid fill transition/);
    assert.throws(() => flow.navigate("submit"), /cannot be replayed/);
    const snapshot = flow.snapshot();
    snapshot.history.length = 0;
    assert(
      flow.snapshot().history.length > 0,
      "Snapshots cannot mutate the navigation journal",
    );
  } finally {
    h.close();
  }
});

test("queue navigation journal is awaited inside readiness and a changed field cannot cross it", async () => {
  const h = setup(
    '<label>Name<input required value="Ready"></label>',
    async () => [],
  );
  let release,
    started = false,
    after = 0;
  h.w.JobsSubmissionGuard = {
    allowed: () => true,
    guard: (fn) => fn,
    verify: async () => {},
    beforeNavigate: async () => {
      started = true;
      await new Promise((resolve) => (release = resolve));
    },
    afterNavigate: () => after++,
  };
  try {
    const attempt = h.run();
    for (let i = 0; i < 100 && !started; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert(started);
    assert.equal(h.clicks(), 0);
    h.w.document.querySelector("input").value = "";
    release();
    assert.equal(await attempt, false);
    assert.equal(h.clicks(), 0);
    assert.equal(after, 0);
  } finally {
    h.close();
  }
});

test("durable queue refusal cannot be bypassed by an otherwise ready automatic submit", async () => {
  const h = setup(
    '<label>Name<input required value="Ready"></label>',
    async () => [],
  );
  h.w.JobsSubmissionGuard = {
    allowed: () => true,
    guard: (fn) => fn,
    verify: async () => {},
    beforeNavigate: async () => {
      throw Error("只填写，不提交");
    },
    afterNavigate: () => assert.fail("no navigation"),
  };
  try {
    assert.equal(await h.run(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("a posting receipt cancels a detached form's in-flight answers and prevents a new review", async () => {
  let entered, release;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = setup(
    "<label>Motivation<textarea required></textarea></label>",
    async ({ fields }) => {
      entered();
      await gate;
      return fields.map((field) => reply(field, "Late answer"));
    },
  );
  try {
    const task = h.run();
    await ready;
    const form = h.w.document.querySelector("form");
    form.remove();
    h.w.pageSessionState.receiptJob = {
      phase: "already-applied",
      url: h.w.location.href,
    };
    h.w.JobsAutomatic.cancelPage();
    release();
    assert.equal(await task, false);
    assert.equal(form.querySelector("textarea").value, "");
    const phases = [];
    assert.equal(
      await h.run({ setMessage: (phase) => phases.push(phase) }),
      false,
    );
    assert.deepEqual(phases, ["already-applied"]);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    release();
    h.close();
  }
});

test("cancelling an active fill rejects a late AI answer without clearing the page or navigating", async () => {
  let entered, release;
  const ready = new Promise((resolve) => (entered = resolve)),
    gate = new Promise((resolve) => (release = resolve));
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => {
      entered();
      await gate;
      return message.fields.map((field) => reply(field, "Late answer"));
    },
  );
  try {
    const task = h.run(),
      root = h.w.document.querySelector("form");
    await ready;
    assert.equal(h.w.JobsAutomatic.state(root).state, "resolving");
    h.w.JobsAutomatic.cancel(root);
    release();
    assert.equal(await task, false);
    assert.equal(h.w.JobsAutomatic.state(root).state, "cancelled");
    assert.equal(root.querySelector("textarea").value, "");
    assert.equal(h.clicks(), 0);
  } finally {
    release();
    h.close();
  }
});

test("explicitly restarting autofill can recover a failed AI request without reloading the form", async () => {
  let count = 0;
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => {
      if (++count === 1) throw Error("Temporary network failure");
      return message.fields.map((field) =>
        confirmedAnswer(field, {
          ...reply(field, "Recovered answer"),
          source: "profile",
          needsConfirmation: false,
        }),
      );
    },
  );
  const start = () => {
    const wrapped = h.w.JobsAutomatic.observe({
      setMessage: () => {},
      getProfile: async () => h.profile,
    });
    return h.run({
      setMessage: wrapped.setMessage,
      action: "fill",
      autoConfirm: true,
    });
  };
  try {
    assert.equal(await start(), false);
    assert.equal(h.calls(), 1);
    await start();
    assert.equal(h.calls(), 2);
    assert.equal(
      h.w.document.querySelector("textarea").value,
      "Recovered answer",
    );
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const [answerFailure, error, expected, phase] of [
  [
    "context_changed",
    "等待 Luna 时本页 Profile 已改变",
    "context_changed",
    "profile-unavailable",
  ],
  [
    "context_changed",
    "申请文档已变化，请重新开始",
    "context_changed",
    "plugin-error",
  ],
  ["ai_unavailable", "Provider failed", "ai_unavailable", "plugin-error"],
  ["transport", "signal timed out", "other", "plugin-error"],
  ["answer_invalid", "回答与问题不匹配", "answer_invalid", "plugin-error"],
])
  test(`failed answers show their actual cause on both required questions: ${error}`, async () => {
    const h = setup(
      "<label>First pending<input required></label><label>Second pending<input required></label>",
      async () => assert.fail("unexpected request"),
    );
    try {
      const original = h.w.chrome.runtime.sendMessage;
      h.w.chrome.runtime.sendMessage = async (message) =>
        message.type === "jobs:auto-answers"
          ? { error, answerFailure }
          : original(message);
      const states = [];
      assert.equal(
        await h.run({
          action: "fill",
          setMessage: (...state) => states.push(state),
        }),
        false,
      );
      const root = h.w.document.querySelector("form");
      const book = h.w.ledgerFor(root);
      for (const input of root.querySelectorAll("input")) {
        assert.equal(book.peek(input).reason, expected);
        assert.equal(input.value, "");
      }
      const [last, cause] = states.at(-1);
      assert.equal(last, phase);
      assert.equal(
        cause?.reason === "ai_unavailable",
        answerFailure === "ai_unavailable",
      );
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("a failed AI batch exposes every required gap even when another review card already exists", async () => {
  const h = setup(
    '<label>Existing gap<input id="existing" required></label><label>First pending<input id="first" required></label><label>Second pending<input id="second" required></label>',
    async () => {
      throw Error("Provider unavailable");
    },
  );
  const root = h.w.document.querySelector("form");
  try {
    assert.equal(
      await h.run({
        action: "fill",
        fill: async () => {
          await h.w.JobsFormPipeline.bind([
            { name: "existing", find: "#existing", answer: "Original" },
          ]);
          root.querySelector("#existing").value = "";
        },
      }),
      false,
    );
    assert.equal(h.calls(), 1);
    assert.equal(h.w.JobsAIReview.remoteState(root).items.length, 3);
    assert.equal(
      root.querySelectorAll('[data-jobs-ai-review="needs-input"]').length,
      3,
    );
    await h.run({ action: "fill" });
    assert.equal(
      h.calls(),
      1,
      "ordinary observation does not retry a failed request",
    );
    for (const input of root.querySelectorAll("input")) {
      input.value = "Manual answer";
      input.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    }
    const review = h.w.JobsAIReview.remoteState(root);
    await h.w.JobsAIReview.remoteConfirm(root, review.id, () => true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("large forms resolve Profile answers before applying the AI request size limit", async () => {
  const h = setup(
    Array.from(
      { length: 31 },
      (_, i) => `<label>Question ${i}*<input required></label>`,
    ).join(""),
    async () => assert.fail("All answers are already known"),
  );
  try {
    assert.equal(
      await h.run({
        action: "fill",
        resolveAnswers: async (fields) =>
          fields.map((_, index) => ({ index, answer: "Known" })),
      }),
      true,
    );
    assert.equal(h.calls(), 0);
    assert(
      [...h.w.document.querySelectorAll("input")].every(
        (node) => node.value === "Known",
      ),
    );
  } finally {
    h.close();
  }
});

test("more than 30 unresolved fields use bounded AI batches without abandoning later gaps", async () => {
  const sizes = [];
  const h = setup(
    Array.from(
      { length: 31 },
      (_, i) => `<label>Question ${i}*<input required></label>`,
    ).join(""),
    async (message) => {
      sizes.push(message.fields.length);
      return message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          kind: "answer",
          value: "Supported answer",
          source: "profile",
          needsConfirmation: false,
        }),
      );
    },
  );
  try {
    assert.equal(await h.run({ action: "fill", autoConfirm: true }), true);
    assert.deepEqual(sizes, [30, 1]);
    assert(
      [...h.w.document.querySelectorAll("input")].every(
        (node) => node.value === "Supported answer",
      ),
    );
  } finally {
    h.close();
  }
});

test("unavailable bound Profile preserves completed fields and stops navigation visibly", async () => {
  const h = setup(
    '<label>Name*<input required value="Existing answer"></label>',
    async () => {
      assert.fail("No AI needed");
    },
  );
  const send = h.w.chrome.runtime.sendMessage;
  let checks = 0,
    phase;
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:tab-profile") {
      checks++;
      return { error: "Profile 已更新" };
    }
    return send(message);
  };
  try {
    assert.equal(
      await h.run({ setMessage: (value) => (phase = value) }),
      false,
    );
    assert.equal(checks, 1);
    assert.equal(h.clicks(), 0);
    assert.equal(phase, "profile-unavailable");
    assert.equal(h.w.document.querySelector("input").value, "Existing answer");
  } finally {
    h.close();
  }
});
test("one batch fills text and choices, stages memory and waits for user review without submitting", async () => {
  const h = setup(
    '<label>Motivation*<textarea required></textarea></label><fieldset><legend>Language*</legend><label>Python<input name="lang" type="radio" required></label><label>Java<input name="lang" type="radio"></label></fieldset><label>Degree*<select required><option value="">Choose</option><option value="ba">Bachelor</option></select></label><div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Available?*</label><div class="ashby-application-form-input-yesno"><button type="button" data-option="yes" aria-pressed="false">Yes</button><button type="button" data-option="no" aria-pressed="false">No</button></div></div><div role="radiogroup" aria-label="Editor" aria-required="true"><button type="button" role="radio" aria-checked="false">Vim</button></div><div role="checkbox" aria-label="Required checkbox" aria-required="true" aria-checked="false"></div>',
    async (message) =>
      message.fields.map((f) =>
        reply(
          f,
          f.type === "textarea"
            ? "Supported motivation"
            : f.type === "custom-checkbox"
              ? false
              : f.options[0].value,
        ),
      ),
  );
  try {
    for (const button of h.w.document.querySelectorAll("[data-option]"))
      button.onclick = () => button.setAttribute("aria-pressed", "true");
    const radio = h.w.document.querySelector('[role="radio"]');
    radio.onclick = () =>
      setTimeout(() => radio.setAttribute("aria-checked", "true"), 10);
    assert.equal(await h.run(), false);
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
    assert.equal(h.saved.length, 6);
    assert(h.saved.every(([, , options]) => options.requireReview));
    h.w.document.querySelector("#submit").click();
    assert.equal(
      h.clicks(),
      0,
      "Synthetic continuation is blocked during review",
    );
    await h.run();
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});
test("missing personal facts and late validation both stop navigation", async () => {
  for (const lateError of [false, true]) {
    const h = setup(
      "<label>Required answer*<input required></label>",
      async (message, w) => {
        if (lateError) {
          // Make validation arrive after staging, not after an arbitrary 15ms that
          // can expire inside the writer when the complete suite shares the CPU.
          const remember = w.JobsAnswerMemory.remember;
          w.JobsAnswerMemory.remember = (...args) => {
            remember(...args);
            w.document
              .querySelector("input")
              .setAttribute("aria-invalid", "true");
          };
          return [reply(message.fields[0], "Answer")];
        }
        return [
          confirmedAnswer(message.fields[0], {
            fieldId: message.fields[0].fieldId,
            state: "needs_input",
            value: null,
            reason: "Missing confirmed fact",
          }),
        ];
      },
    );
    try {
      assert.equal(await h.run(), false);
      assert.equal(h.clicks(), 0);
      assert.equal(h.saved.length, lateError ? 1 : 0);
    } finally {
      h.close();
    }
  }
});
test("a changed Profile or manual value during Luna prevents stale answers and submission", async () => {
  for (const changeProfile of [true, false]) {
    let h, manual;
    h = setup("<label>Major*<input required></label>", async (message) => {
      if (changeProfile)
        h.setProfile({
          profileName: "Newgrad",
          employmentData: { sponsorship: true },
        });
      else {
        const input = h.w.document.querySelector("input");
        manual({ isTrusted: true, target: input });
        input.value = "Manual correction";
      }
      return [reply(message.fields[0], "Stale answer")];
    });
    const add = h.w.document.addEventListener.bind(h.w.document);
    h.w.document.addEventListener = (type, handler, ...rest) => {
      if (type === "keydown") manual = handler;
      return add(type, handler, ...rest);
    };
    try {
      assert.equal(await h.run(), false);
      assert.equal(h.clicks(), 0);
      assert.notEqual(
        h.w.document.querySelector("input").value,
        "Stale answer",
      );
    } finally {
      h.close();
    }
  }
});
test("unsupported fields and malformed option answers never reach Submit", async () => {
  for (const html of [
    '<label>Canvas answer<div contenteditable="true"></div></label>',
    '<label>Choice*<select required><option value="">Choose</option><option value="a">A</option></select></label>',
  ]) {
    const h = setup(html, async (message) =>
      message.fields.map((f) => reply(f, "invented-option")),
    );
    try {
      assert.equal(await h.run(), false);
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  }
});

test("iCIMS native combobox fills a known answer while unsupported optional salary remains blank", async () => {
  const h = setup(
    '<label>Visa*<select role="combobox" required><option value="yes" selected>Yes</option><option value="no">No</option></select></label><label>Previously employed here?*<select role="combobox" required><option value="">— Make a Selection —</option><option value="Y">Yes</option><option value="N">No</option></select></label><label>Salary expectations<input></label>',
    async (message) => {
      assert(
        message.formDocument.fields.some(
          (row) =>
            row.question === "Previously employed here?*" &&
            row.answer === "No",
        ),
      );
      return [
        confirmedAnswer(message.fields[0], {
          fieldId: message.fields[0].fieldId,
          state: "needs_input",
          value: null,
          reason: "No confirmed salary expectation",
        }),
      ];
    },
  );
  try {
    assert.equal(
      await h.run({
        resolveAnswers: async (questions) => {
          // The optional salary reaches only the rule pass, which has no answer for it.
          assert.equal(questions.length, 2);
          assert.deepEqual([...questions[0].options], ["Yes", "No"]);
          return [{ index: 0, answer: "No" }];
        },
      }),
      true,
    );
    assert.equal(h.w.document.querySelectorAll("select")[0].value, "yes");
    assert.equal(h.w.document.querySelectorAll("select")[1].value, "N");
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 1);
    assert.equal(h.saved.length, 0);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert(h.events.some(([type]) => type === "auto_known_answer_applied"));
  } finally {
    h.close();
  }
});

test("a choice missed by memory reaches Luna, while disabling auto-next only disables navigation", async () => {
  const h = setup(
    '<label>Question*<select role="combobox" required><option value="">Choose</option><option value="N">No</option></select></label>',
    async (message) => {
      assert.equal(message.fields[0].type, "select-one");
      return [reply(message.fields[0], "N")];
    },
  );
  try {
    assert.equal(
      await h.run({ action: "fill", resolveAnswers: async () => [] }),
      false,
    );
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
    assert.equal(h.saved.length, 1);
  } finally {
    h.close();
  }
});

test("review translates only visible choices, once; an answer does not wait for translated labels", async () => {
  const fields = [],
    translations = [];
  const h = setup(
    ["Schedule", "Transport"]
      .map(
        (q) =>
          `<label>${q}*<select required><option value="">Choose</option><option value="1">First</option><option value="2">Second</option></select></label>`,
      )
      .join(""),
    async (message) =>
      message.fields.map((f, i) => {
        fields.push(f.fieldId);
        return confirmedAnswer(f, {
          fieldId: f.fieldId,
          kind: i ? "answer" : "unknown",
          value: i ? "1" : "",
          source: i ? "decision" : "unknown",
          needsConfirmation: !i,
          translationJob: "review-task",
        });
      }),
  );
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "jobs:review-translations"
      ? new Promise((resolve) =>
          translations.push({
            message: JSON.parse(JSON.stringify(message)),
            resolve,
          }),
        )
      : send(message);
  try {
    await h.run();
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
    const [pending, ready] = h.w.document.querySelectorAll("select");
    assert.equal(ready.value, "1");
    assert.equal(pending.value, "");
    assert.equal(translations.length, 1);
    assert.deepEqual(translations[0].message, {
      type: "jobs:review-translations",
      requestId: "review-task",
      fieldIds: [fields[0]],
    });
    const text = {
      questionZh: "到岗时间",
      optionsZh: [
        { label: "First", zh: "第一项" },
        { label: "Second", zh: "第二项" },
      ],
    };
    const button = shadow.querySelector('[data-group="pending"] .choice');
    translations[0].resolve({
      data: {
        translations: {
          [fields[0]]: { ...text, value: "2", needsConfirmation: false },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(shadow.textContent, /到岗时间/);
    assert.match(shadow.textContent, /第一项（First）/);
    assert.equal(
      shadow.querySelector('[data-group="pending"] .choice'),
      button,
      "keep the focused choice mounted",
    );
    assert.equal(pending.value, "", "display text cannot select an option");
    const summary = shadow.querySelector('[data-group="ready"] summary');
    summary.onclick({ isTrusted: true });
    summary.onclick({ isTrusted: true });
    assert.equal(translations.length, 2);
    assert.deepEqual(translations[1].message.fieldIds, [fields[1]]);
    ready.value = "2";
    ready.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    translations[1].resolve({
      data: {
        translations: {
          [fields[1]]: { ...text, answerZh: "原先选择", reasonZh: "过期提示" },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(ready.value, "2");
    assert.doesNotMatch(shadow.textContent, /原先选择|过期提示/);
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("text review translates after writing and cannot replace a form value", async () => {
  const h = setup(
    "<label>Reason for leaving*<input required></label>",
    async ({ fields }) => [
      {
        ...confirmedDraft(fields[0], "The internship ended."),
        translationJob: "text-job",
        reason: "The term ended.",
      },
    ],
  );
  const send = h.w.chrome.runtime.sendMessage;
  const input = h.w.document.querySelector("input");
  let pending;
  h.w.chrome.runtime.sendMessage = (message) => {
    if (message.type !== "jobs:review-translations") return send(message);
    return new Promise((resolve) => {
      pending = { resolve, message, written: input.value };
    });
  };
  try {
    await h.run();
    assert.equal(pending.written, "The internship ended.");
    assert.equal(pending.message.requestId, "text-job");
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
    assert.match(shadow.textContent, /Reason for leaving/);
    pending.resolve({
      data: {
        translations: {
          [pending.message.fieldIds[0]]: {
            questionZh: "离职原因是什么？",
            answerZh: "实习结束。",
            reasonZh: "实习到期。",
            value: "不可写入",
          },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(shadow.textContent, /离职原因是什么/);
    assert.equal(input.value, "The internship ended.");
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("automatic completion never requests a translation for a hidden review", async () => {
  const h = setup(
    '<label>Transport*<select required><option value="">Choose</option><option value="1">First</option><option value="2">Second</option></select></label>',
    async ({ fields }) => [
      confirmedAnswer(fields[0], {
        fieldId: fields[0].fieldId,
        kind: "answer",
        value: "1",
        source: "decision",
        needsConfirmation: false,
        translationJob: "review-task",
      }),
    ],
  );
  try {
    await h.run({ autoConfirm: true });
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 1);
    assert.equal(h.w.JobsAIReview.pending(), false);
  } finally {
    h.close();
  }
});

test("review card shows human choice labels, locates fields, learns corrected answers only after confirmation and continues once", async () => {
  const h = setup(
    '<label>Previously employed here?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label><label>Motivation*<textarea required></textarea></label>',
    async (message) =>
      message.fields.map((f) => ({
        ...reply(f, f.type === "textarea" ? "AI draft" : "N"),
        reasonZh: "依据当前资料作答。",
        questionZh: f.type === "textarea" ? "求职动机" : "是否曾在该公司工作",
        answerZh: f.type === "textarea" ? "AI 草稿" : "否",
      })),
  );
  const learned = [];
  h.w.eval(memoryCode);
  h.w.JobsAnswerMemory.start(h.w.document, true, (rows) =>
    learned.push(...rows),
  );
  try {
    await h.run();
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
    assert.equal(shadow.querySelectorAll(".item").length, 2);
    assert.equal(shadow.querySelectorAll(".answer")[1].textContent, "否");
    assert.equal(
      shadow.querySelectorAll(".question")[1].textContent,
      "是否曾在该公司工作",
    );
    assert.equal(shadow.querySelector(".answer").textContent, "AI 草稿");
    assert.equal(shadow.querySelector(".reason"), null);
    assert.equal(shadow.textContent.includes("依据当前资料作答。"), false);
    assert.match(shadow.querySelector("h2").textContent, /AI 补填 · 2/);
    shadow.querySelectorAll(".item")[1].click();
    assert.equal(h.w.document.activeElement.tagName, "SELECT");
    const text = h.w.document.querySelector("textarea");
    text.value = "My corrected answer";
    text.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    h.w.JobsAnswerMemory.flush();
    await Promise.resolve();
    assert.equal(learned.length, 0);
    assert.equal(
      shadow.querySelector(".answer").textContent,
      "My corrected answer",
    );
    assert.equal(shadow.querySelector(".source").textContent, "已手动修改");
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(learned.length, 1);
    assert.equal(learned[0].response, "My corrected answer");
    assert.equal(h.clicks(), 1);
    await h.w.JobsAIReview.confirm();
    await h.run();
    assert.equal(h.clicks(), 1);
    assert.equal(h.calls(), 1);
    assert.equal(h.w.document.querySelector("#jobs-ai-review"), null);
  } finally {
    h.close();
  }
});

test("以后所有公司都这样答 in the card saves the page answer for every company once confirmed; withdrawing it restores the card", async () => {
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "AI draft")),
  );
  const discarded = [],
    restored = [],
    held = { question: "Motivation", learn: true, via: "suggestion" };
  h.w.JobsAnswerMemory.discardReview = (nodes) => discarded.push(...nodes);
  h.w.JobsAnswerMemory.peekReview = () => held;
  h.w.JobsAnswerMemory.restoreReview = (node, item) =>
    restored.push([node, item]);
  try {
    await h.run();
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot,
      text = h.w.document.querySelector("textarea"),
      choice = () => shadow.querySelector(".scope-choice button"),
      settle = () => new Promise((resolve) => setTimeout(resolve, 0)),
      toggle = async (pressed) => {
        choice().onclick({ isTrusted: true });
        assert.equal(choice().getAttribute("aria-pressed"), String(pressed));
        await settle();
        await settle();
      },
      chosen = () =>
        h.saved
          .filter(([, node, options]) => node === text && options.via)
          .map(([, , options]) => options.scope);
    assert.equal(choice().getAttribute("aria-pressed"), "false");
    const source = () => shadow.querySelector(".source")?.textContent;
    const before = source();
    await toggle(true);
    assert.equal(text.value, "AI draft", "the page answer is kept");
    assert.deepEqual(chosen(), ["global"]);
    // The scope alone never accepts the AI answer: it is still to confirm.
    assert.equal(source(), before);
    await toggle(false);
    // Withdrawing restores the entry the card held before the choice.
    assert.deepEqual(restored, [[text, held]]);
    assert.deepEqual(discarded, []);
    assert.equal(source(), before, "still the AI's answer to confirm");
    // An answer the person wrote in the card keeps its ordinary scope.
    const input = shadow.querySelector(".editor textarea");
    input.value = "My own words";
    input.oninput();
    await toggle(true);
    assert.equal(text.value, "My own words");
    await toggle(false);
    assert.deepEqual(chosen(), ["global", "global", undefined]);
    assert.equal(restored.length, 1);
  } finally {
    h.close();
  }
});

test("the answer console's 以后所有公司都这样答 reaches the page as a global answer for the person", async () => {
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "AI draft")),
    { listeners },
  );
  // review-background.js relays the console's command to the page unchanged.
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  try {
    await h.run();
    const text = h.w.document.querySelector("textarea"),
      state = h.w.JobsAIReview.remoteState(h.w.document.querySelector("form")),
      [item] = state.items,
      saved = () =>
        h.saved
          .filter(([, node, options]) => node === text && options.via)
          .map(([, , options]) => [options.scope, options.via]);
    // The console's Enter on the page's own value, without the choice.
    assert.deepEqual(
      await command({
        id: state.id,
        action: "answer",
        itemId: item.itemId,
        payload: {
          value: "AI draft",
          version: item.version,
          acceptCurrent: true,
        },
      }),
      { ok: true },
    );
    assert.deepEqual(saved(), [], "no choice saves no global answer");
    // The same answer with 以后所有公司都这样答, exactly as console.jsx sends it.
    assert.deepEqual(
      await command({
        id: state.id,
        action: "answer",
        itemId: item.itemId,
        payload: {
          value: "AI draft",
          version: item.version,
          acceptCurrent: true,
          scope: "global",
        },
      }),
      { ok: true },
    );
    assert.deepEqual(saved(), [["global", "review"]]);
    assert.equal(text.value, "AI draft");
  } finally {
    h.close();
  }
});

for (const operator of ["person", "agent"])
  test(`a saved answer confirmed before the Profile changed is preselected for review; the ${operator}'s unchanged confirmation ${operator === "person" ? "renews" : "does not renew"} it`, async () => {
    const h = setup(
      '<label>Previously employed here?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
      async (message) =>
        message.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            kind: "answer",
            value: "N",
            source: "saved",
            needsConfirmation: true,
            savedKey: "saved-1",
            questionZh: "是否曾在该公司工作",
            answerZh: "否",
            reasonZh: "资料改动前你确认过这个回答，请确认是否仍然适用",
          }),
        ),
    );
    const learned = [],
      renewed = [];
    h.w.eval(memoryCode);
    h.w.JobsAnswerMemory.start(
      h.w.document,
      true,
      (rows) => learned.push(...rows),
      undefined,
      (rows) => {
        renewed.push(...JSON.parse(JSON.stringify(rows)));
        return { ok: true };
      },
    );
    try {
      await h.run({ autoConfirm: true });
      const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
      assert.equal(h.w.document.querySelector("select").value, "N");
      assert.match(shadow.textContent, /待你确认/);
      assert.equal(h.clicks(), 0, "a stale answer is never accepted silently");
      if (operator === "agent")
        h.w.JobsOperator.update({ mode: "agent", epoch: "agent", since: 2 });
      assert.equal(await h.w.JobsAIReview.confirm(), true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(
        renewed,
        operator === "person"
          ? [
              {
                savedKey: "saved-1",
                value: "N",
                response: "No",
                operatorEpoch: "fixture",
              },
            ]
          : [],
      );
      assert.deepEqual(learned, [], "a renewal is not a new answer");
      assert.equal(h.calls(), 1);
    } finally {
      h.close();
    }
  });

test("confirmation hands required gaps back without learning; changed Profile cannot confirm", async () => {
  for (const scenario of ["manual", "gap", "profile"]) {
    const h = setup(
      "<label>Answer<input required></label>" +
        (scenario === "gap" ? "<label>Unknown<input required></label>" : ""),
      async (message) =>
        message.fields.map((f, i) =>
          i
            ? confirmedAnswer(f, {
                fieldId: f.fieldId,
                state: "needs_input",
                value: null,
              })
            : reply(f, "Draft"),
        ),
    );
    const learned = [];
    h.w.eval(memoryCode);
    h.w.JobsAnswerMemory.start(h.w.document, true, (rows) =>
      learned.push(...rows),
    );
    try {
      await h.run({ action: scenario === "manual" ? "fill" : "submit" });
      if (scenario === "profile")
        h.setProfile({
          profileName: "Newgrad",
          employmentData: { sponsorship: true },
        });
      assert.equal(await h.w.JobsAIReview.confirm(), scenario !== "profile");
      assert.equal(h.clicks(), 0);
      assert.equal(learned.length, scenario === "manual" ? 1 : 0);
      assert.equal(h.w.JobsAIReview.pending(), scenario === "profile");
      if (scenario === "gap") {
        h.w.document.querySelector("#submit").click();
        assert.equal(
          h.clicks(),
          1,
          "incomplete confirmation hands native controls back to the operator",
        );
      }
    } finally {
      h.close();
    }
  }
});

test("partial confirmation preserves chosen answers and hands the remaining gap to manual operation", async () => {
  const h = setup(
    '<label>First choice<select aria-required="true"><option value="">Choose</option><option value="a">A</option></select></label><label>Second choice<select aria-required="true"><option value="">Choose</option><option value="b">B</option></select></label><label>Optional attachment<input type="file"></label>',
    async (message) =>
      message.fields.map((field, index) =>
        index
          ? {
              fieldId: field.fieldId,
              state: "needs_input",
              value: null,
              source: "unknown",
            }
          : reply(field, "a"),
      ),
  );
  let presentation,
    confirmations = 0;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, ...args) {
      presentation = data;
      return view.show(data, ...args);
    },
  };
  h.w.JobsAnswerMemory.confirmReview = () => confirmations++;
  try {
    await h.run();
    assert.deepEqual(
      Array.from(presentation.blockers, (item) => item.question),
      ["Second choice"],
    );
    assert.equal(presentation.blockers[0].reason, "required-empty");
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(presentation, null);
    assert.equal(h.w.document.querySelectorAll("select")[0].value, "a");
    assert.equal(confirmations, 0);
    assert.equal(h.clicks(), 0);
    const gap = h.w.document.querySelectorAll("select")[1];
    gap.value = "b";
    gap.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await Promise.resolve();
    assert.equal(await h.w.JobsAIReview.confirm(), false);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(confirmations, 0);
    assert.equal(h.clicks(), 0);
    h.w.document.querySelector("#submit").click();
    assert.equal(h.clicks(), 1);
    assert.equal(await h.w.JobsAIReview.confirm(), false);
    assert.equal(h.clicks(), 1);
    assert.equal(h.calls(), 1);
  } finally {
    h.close();
  }
});

test("invalidating an adapter while waiting for mounted fields prevents a late AI call", async () => {
  const h = setup("", async () => {
    throw Error("must not request AI");
  });
  try {
    let invalidate;
    h.w.pageFacts = {
      ...h.w.pageFacts,
      root: () => h.w.document.querySelector("form"),
    };
    const wrapped = h.w.JobsAutomatic.observe(
      {
        getProfile: async () => h.profile,
        setMessage: () => {},
        ctx: { onInvalidated: (fn) => (invalidate = fn) },
      },
      async () => [],
    );
    await wrapped.getProfile();
    wrapped.setMessage("complete-manually");
    await new Promise((resolve) => setTimeout(resolve, 20));
    invalidate();
    h.w.document.querySelector("form").innerHTML =
      "<label>Late question<input required></label>";
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(h.calls(), 0);
    assert.equal(h.w.document.querySelector("input").value, "");
  } finally {
    h.close();
  }
});

for (const mode of ["person", "page-tool"])
  test(`incomplete confirmation returns manual control without learning or navigating: ${mode}`, async () => {
    for (const replacement of [false, true]) {
      const h = setup(
        "<label>School<input required></label><label>Major<input required></label>",
        async (message) => message.fields.map((f) => reply(f, "Draft")),
      );
      h.w.JobsOperator.update({ mode, epoch: "manual-" + mode, since: 2 });
      const approved = [];
      h.w.JobsAnswerMemory.confirmReview = (nodes) => approved.push(...nodes);
      try {
        await h.run({ action: "next" });
        const input = h.w.document.querySelector("input");
        if (replacement) input.replaceWith(h.w.document.createElement("input"));
        else input.value = "";
        h.w.document.dispatchEvent(new h.w.Event("change", { bubbles: true }));
        await Promise.resolve();
        const card = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
        assert.equal(card.querySelector("#confirm").disabled, false);
        assert.match(card.querySelector("h2").textContent, /待补 1/);
        assert.equal(await h.w.JobsAIReview.confirm(), true);
        assert.equal(h.w.JobsAIReview.pending(), false);
        assert.equal(
          h.clicks(),
          0,
          "confirmation alone cannot advance an incomplete form",
        );
        assert.equal(approved.length, 0);
        assert.equal(await h.w.JobsAIReview.confirm(), false);
        if (!replacement)
          assert.equal(
            h.w.document.querySelector("form").checkValidity(),
            false,
          );
        h.w.document.querySelector("#submit").click();
        assert.equal(
          h.clicks(),
          1,
          "explicit confirmation releases only the plugin interception",
        );
      } finally {
        h.close();
      }
    }
  });

test("an automatic confirmation losing readiness retains review until explicit handoff", async () => {
  const h = setup(
    "<label>Required detail<input required></label>",
    async (message) => message.fields.map((field) => reply(field, "Draft")),
  );
  let checked = 0;
  h.w.JobsAIReview = {
    ...h.w.JobsAIReview,
    canAutoConfirm() {
      checked++;
      // The page changes after the caller's ready check, before verification.
      h.w.document.querySelector("input").value = "";
      return true;
    },
  };
  try {
    assert.equal(await h.run({ autoConfirm: true }), false);
    assert.equal(checked, 1);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(h.clicks(), 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("TRC replay: optional salary is skipped, missing employment fact stays actionable without rationale and remains blank until the user supplies it", async () => {
  const reason = "资料中的任职记录不完整，请确认是否曾在这家公司工作。";
  const h = setup(
    '<label>Are you currently or have you previously been employed by TRC Companies?*<select role="combobox"><option value="">— Make a Selection —</option><option value="Yes">Yes</option><option value="No">No</option></select></label><label>What are your salary expectations?<input></label>',
    async (message) => {
      assert.equal(message.fields.length, 2);
      assert.match(message.fields[0].question, /TRC/);
      return message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
          reason,
        }),
      );
    },
  );
  try {
    await h.run({
      resolveAnswers: async (questions) => {
        assert.equal(questions.length, 2);
        return [];
      },
    });
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot,
      select = h.w.document.querySelector("select");
    assert.equal(h.w.document.querySelector("input").value, "");
    assert.equal(select.value, "");
    assert.equal(shadow.querySelectorAll(".item").length, 1);
    assert.match(shadow.querySelector("h2").textContent, /需要你补充/);
    assert.equal(shadow.textContent.includes(reason), false);
    assert.equal(shadow.querySelector(".answer").textContent, "待补充");
    // A question left to the person asks for an answer, not a confirmation.
    assert.notEqual(shadow.querySelector(".source").textContent, "待你确认");
    assert.equal(shadow.querySelector("#confirm").disabled, false);
    // The count lives in the surrounding panel; the card adds no status line.
    assert.equal(shadow.querySelector("#status").hidden, true);
    assert.equal(h.saved.length, 0);
    assert.equal(h.clicks(), 0);
    shadow.querySelector(".item").click();
    assert.equal(h.w.document.activeElement, select);
    select.value = "No";
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await Promise.resolve();
    assert.equal(shadow.querySelector(".answer").textContent, "否");
    assert.equal(shadow.querySelector("#confirm").disabled, false);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 1);
    assert.equal(h.calls(), 1);
  } finally {
    h.close();
  }
});

test("TRC education replay: exact major and school fill while conditional extra fields stay blank, visible and unsaved", async () => {
  const schools = Array.from(
    { length: 316 },
    (_, i) => `<option value="school-${i}">School ${i}</option>`,
  ).join("");
  const h = setup(
    '<label>Major*<select required><option value="">Choose</option><option>Data Science</option><option>Data Science</option><option>Physics</option></select></label><label>Please add your Major if it is not in the list<input></label>' +
      `<label>School*<select required><option value="">Choose</option>${schools}<option>University of California Berkeley</option><option>Not In List</option></select></label><label>Please add your School if it is not in the list<input></label>` +
      '<label>Expected Graduation Date*<select required><option value="">Choose</option><option>Spring 2027</option><option>Fall 2027</option></select></label>',
    async (message) => {
      assert.equal(message.fields.length, 5);
      const choices = message.fields.filter((f) => f.options.length);
      assert.equal(
        choices[0].options.filter((o) => o.value === "Data Science").length,
        1,
      );
      assert.equal(choices[1].options.length, 318);
      return message.fields.map((f) =>
        f.options.length
          ? confirmedAnswer(f, {
              ...reply(
                f,
                ["Physics", "University of California Berkeley", "Spring 2027"][
                  choices.indexOf(f)
                ],
              ),
              source: "profile",
              needsConfirmation: false,
              reason:
                f.type === "text"
                  ? "已在列表中，无需补充。"
                  : "档案对应的选项。",
            })
          : {
              fieldId: f.fieldId,
              state: "needs_input",
              value: null,
              source: "unknown",
            },
      );
    },
  );
  const learned = [];
  h.w.eval(memoryCode);
  h.w.JobsAnswerMemory.start(h.w.document, true, (rows) =>
    learned.push(...rows),
  );
  try {
    await h.run({ action: "fill" });
    assert.equal(h.calls(), 1);
    assert.equal(h.clicks(), 0);
    assert.deepEqual(
      [...h.w.document.querySelectorAll("select")].map((node) => node.value),
      ["Physics", "University of California Berkeley", "Spring 2027"],
    );
    assert.deepEqual(
      [...h.w.document.querySelectorAll("input")].map((node) => node.value),
      ["", ""],
    );
    const card = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
    assert.equal(card.querySelectorAll(".item").length, 3);
    assert(!/留空/.test(card.querySelector("h2").textContent));
    h.w.JobsAnswerMemory.flush();
    assert.equal(learned.length, 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(
      learned.length,
      0,
      "Profile-derived answers never become independent memories",
    );
    assert(learned.every((row) => row.response));
    assert.equal(h.clicks(), 0);
    assert.equal(h.calls(), 1);
  } finally {
    h.close();
  }
});

test("review stays in its mounted panel container and removes an older view", async () => {
  const h = setup(
    "<label>Extra preference<input required></label>",
    async (message) => message.fields.map((f) => reply(f, "Preference")),
  );
  try {
    const host = h.w.document.createElement("speedyapply-autofill");
    h.w.document.body.append(host);
    const container = host.attachShadow({ mode: "open" }),
      original = h.w.document.createElement("div");
    container.append(original);
    h.w.JobsReviewPresenter.attach(host, container, () => host.remove());
    await h.run({ action: "fill" });
    assert.equal(
      h.w.document.querySelector("#jobs-ai-review"),
      null,
      "No separate popup by Submit",
    );
    assert.equal(container.querySelector("#jobs-ai-review").style.top, "");
    assert.equal(original.style.display, "none");
    const second = h.w.document.createElement("speedyapply-autofill");
    h.w.document.body.append(second);
    const next = second.attachShadow({ mode: "open" }),
      message = h.w.document.createElement("div");
    next.append(message);
    h.w.JobsReviewPresenter.attach(second, next, () => second.remove());
    assert.equal(
      h.w.document.querySelectorAll("speedyapply-autofill").length,
      1,
    );
    assert(next.querySelector("#jobs-ai-review"));
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(message.style.display, "");
    assert.equal(next.querySelector("#jobs-ai-review"), null);
  } finally {
    h.close();
  }
});

test("an AI answer the page does not keep stays on the review card and never stops the other answers", async () => {
  // Wellington: one list reported as not kept aborted the whole AI batch.
  const h = setup(
    '<label>First*<input id="first" required></label><label>Second*<input id="second" required></label>',
    async (message) =>
      message.fields.map((f) =>
        reply(f, f.question.startsWith("First") ? "One" : "Two"),
      ),
  );
  try {
    const pipeline = h.w.JobsFormPipeline;
    // The page drops the first AI answer: the one write reports it as not kept.
    h.w.JobsFormPipeline = {
      ...pipeline,
      write: async (node, answer, options) =>
        node.id === "first"
          ? (options.ledger.abstain(node, options.decider, "value not kept"),
            { ok: false, reason: "value not kept" })
          : pipeline.write(node, answer, options),
    };
    assert.equal(await h.run(), false);
    assert.equal(h.w.document.querySelector("#second").value, "Two");
    assert(h.events.some(([type]) => type === "auto_value_not_kept"));
    assert(!h.events.some(([type]) => type === "auto_blocked"));
    assert(h.w.JobsAIReview.pending(), "both answers wait on the review card");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("an AI option that does not exist or a write that fails leaves that field on the card; the others are written", async () => {
  const h = setup(
    '<label>Shift*<select id="shift" required><option value="">Choose</option><option value="d">Day</option></select></label><label>Gone*<input id="gone" required></label><label>Second*<input id="second" required></label>',
    async (message) =>
      message.fields.map((f) =>
        f.question.startsWith("Shift")
          ? reply(f, "not-an-option")
          : reply(f, f.question.startsWith("Gone") ? "Lost" : "Two"),
      ),
  );
  try {
    const pipeline = h.w.JobsFormPipeline;
    h.w.JobsFormPipeline = {
      ...pipeline,
      write: async (node, answer, options) => {
        // The one write reports a failed write; it never throws for it.
        if (node.id === "gone") {
          options.ledger.abstain(
            node,
            options.decider,
            "Field is no longer an editable empty control",
          );
          return {
            ok: false,
            reason: "Field is no longer an editable empty control",
          };
        }
        return pipeline.write(node, answer, options);
      },
    };
    assert.equal(await h.run(), false);
    assert.equal(h.w.document.querySelector("#second").value, "Two");
    assert.equal(h.w.document.querySelector("#shift").value, "");
    assert(
      !h.events.some(([type]) => type === "auto_blocked"),
      "no field stops the batch",
    );
    assert(
      h.events.some(
        ([type, , detail]) =>
          type === "auto_needs_input" && detail === "answer_invalid",
      ),
    );
    const feedback =
      h.w.document.querySelector("#jobs-ai-review").shadowRoot.textContent;
    assert.match(feedback, /未获得可用回答/);
    assert.match(feedback, /填写失败/);
  } finally {
    h.close();
  }
});

for (const scenario of ["unconfirmed", "unreadable", "required", "invalid"])
  test(`navigation distinguishes optional readback uncertainty from real blockers: ${scenario}`, async () => {
    const h = setup(
      '<label>Name<input required value="Kept"></label><input id="widget">',
      async () =>
        assert.fail("An unconfirmed control must not be filled again"),
    );
    try {
      const node = h.w.document.querySelector("#widget");
      h.w.JobsMenuControls = {
        find: () => [node],
        isControl: (other) => other === node,
        describe: () => ({
          type: "combobox",
          question: "Synthetic optional widget",
          value: scenario === "unreadable" ? "Existing site value" : "",
          required: scenario === "required",
          requiredKnown: true,
          supported: true,
          readable: false,
          invalid: scenario === "invalid",
          ...(scenario === "unreadable" ? {} : { commitState: "unconfirmed" }),
          group: [node],
        }),
      };
      const blocked = ["required", "invalid"].includes(scenario);
      assert.equal(await h.run({ autoConfirm: true }), !blocked);
      assert.equal(h.clicks(), blocked ? 0 : 1);
      assert.equal(h.w.JobsAIReview.pending(), false);
      const reader = h.w.JobsControlFields.create(h.w.document);
      const row = reader.scan().find((row) => row.node === node);
      assert.equal(
        reader.response(row),
        null,
        "continuation does not certify the answer",
      );
      assert.equal(row.public.capabilities.read, false);
      assert.equal(
        reader
          .state()
          .blockers.some((row) => row.fieldId === reader.identify(node)),
        blocked,
      );
    } finally {
      h.close();
    }
  });

test("a person can clear an optional reviewed answer and confirm without a second completion gate", async () => {
  const h = setup(
    '<label>Preferences<select><option value="">Choose</option><option value="a">A</option></select></label><label>Name<input required value="Kept"></label>',
    async (message) => message.fields.map((field) => reply(field, "a")),
  );
  try {
    await h.run();
    assert.equal(h.w.JobsAIReview.pending(), true);
    const select = h.w.document.querySelector("select");
    select.value = "";
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await Promise.resolve();
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 1);
    assert.equal(select.value, "");
  } finally {
    h.close();
  }
});

test("empty optional answers never start a review, write blanks or hold Next", async () => {
  const h = setup(
    `<label>Extra details<input></label>
     <label>Other links<textarea></textarea></label>
     <label>Comments<input></label>
     <label>Preferences<select multiple><option>First</option></select></label>
     <label>Favorite color<select><option value="">Choose</option><option>Red</option></select></label>`,
    async ({ fields }) =>
      fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          kind: field.type === "textarea" ? "draft" : "answer",
          source: "ai",
          value: {
            "Extra details": "",
            "Other links": "   ",
            Comments: null,
            Preferences: [],
            "Favorite color": "",
          }[field.question],
          reasonZh: "选填，可留空",
          needsConfirmation: true,
        }),
      ),
  );
  try {
    const form = h.w.document.querySelector("form");
    let writes = 0;
    form.addEventListener("input", () => writes++);
    assert.equal(await h.run({ action: "next" }), true);
    assert.equal(h.clicks(), 1);
    assert.equal(writes, 0);
    assert.equal(h.saved.length, 0);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(form.querySelector("[data-jobs-ai-review]"), null);
    assert.equal(
      h.events.some(([type]) => type === "auto_needs_input"),
      false,
    );
  } finally {
    h.close();
  }
});

for (const order of ["before", "after"])
  test(`an optional field becomes required ${order} its blank reply is processed`, async () => {
    const required = [];
    const contact = '<label>Contact name<input id="contact"></label>';
    const choice =
      '<label>Contact requested<select required><option value="">Choose</option><option value="yes">Yes</option></select></label>';
    const h = setup(
      order === "before" ? choice + contact : contact + choice,
      async ({ fields }) =>
        fields.map((field) => {
          if (field.question === "Contact name") required.push(field.required);
          return confirmedAnswer(field, {
            fieldId: field.fieldId,
            kind: field.type === "text" ? "unknown" : "answer",
            value: field.type === "text" ? null : "yes",
            source: "ai",
          });
        }),
    );
    try {
      const input = h.w.document.getElementById("contact");
      h.w.document.querySelector("select").onchange = () => {
        input.required = true;
      };
      assert.equal(await h.run({ action: "next", autoConfirm: true }), false);
      assert.deepEqual(required, [false, true]);
      assert.equal(input.getAttribute("data-jobs-ai-review"), "needs-input");
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("optional binding failure does not create a blocking review card", async () => {
  const h = setup(
    '<label>Nickname<select id="nickname"><option value="">Choose</option><option>Other</option></select></label><label>Name<input required value="Kept"></label>',
    async () => {
      throw Error("No AI needed");
    },
  );
  try {
    const result = await h.run({
      action: "fill",
      fill: async () => {
        const input = h.w.document.querySelector("#nickname");
        await h.w.JobsFormPipeline.bind([
          { name: "nickname", find: () => input, answer: "Synthetic" },
        ]);
      },
    });
    assert.equal(result, true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.calls(), 1);
  } finally {
    h.close();
  }
});

test("resuming fills an unmarked gap, preserves existing review, and runs the next step normally", async () => {
  const h = setup(
    '<label>Existing<input id="kept" required value="Person edited this" data-jobs-review-pending></label><label>Missing<input id="gap" required></label>',
    async (message) =>
      message.fields.map((field) => reply(field, "Recovered gap answer")),
  );
  try {
    const phases = [];
    const resumed = h.w.JobsAutomatic.observe({
      jobsRecovery: true,
      getProfile: async () => h.profile,
      setMessage: (phase) => phases.push(phase),
    });
    await h.run({
      setMessage: resumed.setMessage,
      fill: () =>
        assert.fail(
          "Reload cannot replay uploads/history/bindings on the existing step",
        ),
    });
    assert.equal(
      h.w.document.querySelector("#kept").value,
      "Person edited this",
    );
    assert.equal(
      h.w.document.querySelector("#gap").value,
      "Recovered gap answer",
    );
    assert.equal(
      h.w.JobsAIReview.pending(),
      true,
      "the existing unconfirmed answer still needs review",
    );
    assert.equal(h.clicks(), 0);
    assert.equal(h.calls(), 1);
    h.w.JobsAIReview.release(h.w.document.querySelector("form"));
    h.w.document.querySelector("form").innerHTML =
      '<label>Next step<input id="next" required></label>';
    let fills = 0;
    await h.run({
      action: "fill",
      setMessage: resumed.setMessage,
      fill: async () => {
        fills++;
        await h.w.JobsFormPipeline.bind([
          { name: "next", find: "#next", answer: "Next step answer" },
        ]);
      },
    });
    assert.equal(fills, 1);
    assert.equal(h.w.document.querySelector("#next").value, "Next step answer");
    assert.equal(h.calls(), 1);
  } finally {
    h.w.dispatchEvent(new h.w.Event("pagehide"));
    h.close();
  }
});

test("recovery restores pending review without filling, requesting AI, or navigating", async () => {
  const h = setup(
    '<label>Answer<input required value="User kept this" data-jobs-review-pending></label><label>Missing<input required></label>',
    async () => {
      throw Error("Recovery cannot request answers");
    },
  );
  try {
    await h.run({
      recover: true,
      fill: () => {
        throw Error("Recovery cannot call adapter");
      },
    });
    assert.equal(h.w.document.querySelector("input").value, "User kept this");
    assert.equal(h.w.document.querySelectorAll("input")[1].value, "");
    assert.equal(h.w.JobsAIReview.pending(), true, JSON.stringify(h.events));
    assert.equal(h.clicks(), 0);
    assert.equal(h.calls(), 0);
  } finally {
    h.close();
  }
});

test("recovery does not report a populated server-rejected form as page-complete", async () => {
  const h = setup(
    '<div role="alert"><h2>Your form needs corrections</h2><ul><li>Missing entry for required field: <button type="button">Email</button></li></ul></div><label>Email<input type="email" required value="fixture@example.test"></label>',
    async () => {
      throw Error("Recovery cannot request answers");
    },
  );
  try {
    const phases = [];
    await h.run({ recover: true, setMessage: (phase) => phases.push(phase) });
    assert.equal(phases.at(-1), "complete-required");
    assert.equal(phases.includes("page-complete"), false);
    assert.equal(h.clicks(), 0);
    assert.equal(h.calls(), 0);
  } finally {
    h.close();
  }
});

test("review distinguishes a retained form error from missing answers and releases manual continuation", async () => {
  const h = setup(
    '<p class="error-message">There was an error verifying your application. Please try again.</p><label>Answer<input required></label>',
    async (message) =>
      message.fields.map((field) => reply(field, "Synthetic answer")),
  );
  try {
    const phases = [];
    const wrapped = h.w.JobsAutomatic.observe({
      setMessage: (phase) => phases.push(phase),
      getProfile: async () => h.profile,
    });
    await h.run({ setMessage: wrapped.setMessage });
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(h.w.document.querySelector("input").value, "Synthetic answer");
    await h.w.JobsAIReview.confirm();
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(phases.at(-1), "form-error");
    assert.equal(phases.includes("complete-required"), false);
    assert.equal(h.clicks(), 0);
    h.w.document.querySelector("#submit").click();
    assert.equal(
      h.clicks(),
      1,
      "The person can follow the website's retry instruction",
    );
    h.w.document.querySelector(".error-message").hidden = true;
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(phases.at(-1), "review-unconfirmed");
    assert.equal(h.clicks(), 1, "Clearing the error never repeats submission");
  } finally {
    h.close();
  }
});

test("Helion: registered saved text, textarea and Yes-No controls all reach supplementation beside a consent card", async () => {
  const entry = (id, label, control) =>
    `<div class="ashby-application-form-field-entry" data-field-path="${id}"><label class="ashby-application-form-question-title" for="${id}">${label}*</label>${control}</div>`;
  let fields = [];
  const h = setup(
    entry(
      "start",
      "When can you start?",
      '<input id="start" type="text" required>',
    ) +
      entry("gpa", "Current GPA", '<input id="gpa" type="text" required>') +
      entry(
        "projects",
        "Project teams",
        '<textarea id="projects" required></textarea>',
      ) +
      entry(
        "eligible",
        "Eligible?",
        '<div class="ashby-application-form-input-yesno"><button type="button" data-option="yes" aria-pressed="false">Yes</button><button type="button" data-option="no" aria-pressed="false">No</button></div>',
      ) +
      entry("consent", "Signature", '<input id="consent" required>'),
    async (message) => {
      fields = message.fields;
      return fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          reason: "Synthetic unknown fact",
        }),
      );
    },
  );
  try {
    h.w.eval(
      await readWithDependencies(
        new URL("../src/custom/ashby-saved-controls.js", import.meta.url),
        "utf8",
      ),
    );
    await h.run({
      action: "fill",
      resolveAnswers: async (rows) =>
        rows.map((row, index) => ({
          index,
          status: row.question.startsWith("Signature")
            ? "needs-input"
            : "unmatched",
          reason: "Synthetic unknown fact",
          ...(row.question.startsWith("Signature")
            ? { profileAnswer: { profileOnly: true } }
            : {}),
        })),
    });
    assert.equal(
      h.calls(),
      1,
      JSON.stringify(h.events.filter((e) => /blocked|options/.test(e[0]))),
    );
    assert.equal(fields.length, 5);
    assert.deepEqual(
      [...fields.find((f) => f.type === "yesno").options].map((o) => o.label),
      ["Yes", "No"],
    );
    const questions = [
      ...h.w.document
        .querySelector("#jobs-ai-review")
        .shadowRoot.querySelectorAll(".question"),
    ].map((n) => n.textContent);
    for (const label of [
      "When can you start?",
      "Current GPA",
      "Project teams",
      "Eligible?",
      "Signature",
    ])
      assert.ok(
        questions.some((q) => q.includes(label)),
        label + " must be visible in review",
      );
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("three Ashby open-ended questions receive AI drafts through the saved-control writer and all require review", async () => {
  const h = setup(
    [1, 2, 3]
      .map(
        (i) =>
          `<div class="ashby-application-form-field-entry" data-field-path="essay-${i}"><label class="ashby-application-form-question-title" for="essay-${i}">Project example ${i}*</label><textarea id="essay-${i}" required></textarea></div>`,
      )
      .join(""),
    async (message) =>
      message.fields.map((field, i) =>
        reply(field, `Synthetic project draft ${i + 1}`),
      ),
  );
  try {
    h.w.eval(
      await readWithDependencies(
        new URL("../src/custom/ashby-saved-controls.js", import.meta.url),
        "utf8",
      ),
    );
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = (message) =>
      message.type === "jobs:ashby-commit"
        ? Promise.resolve({ data: { state: "confirmed" } })
        : send(message);
    await h.run({
      action: "fill",
      resolveAnswers: async (rows) =>
        rows.map((_, index) => ({
          index,
          status: "unmatched",
          reason: "no_matching_rule",
        })),
    });
    assert.equal(h.calls(), 1);
    assert.deepEqual(
      [...h.w.document.querySelectorAll("form textarea")].map((n) => n.value),
      [
        "Synthetic project draft 1",
        "Synthetic project draft 2",
        "Synthetic project draft 3",
      ],
    );
    assert.equal(
      h.w.document
        .querySelector("#jobs-ai-review")
        .shadowRoot.querySelectorAll(".item").length,
      3,
    );
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const phase of ["check", "follow-up"]) {
  test(`remote confirmation expiring during ${phase} keeps review open without navigating`, async () => {
    let live = true;
    const h = setup(
      "<label>Preference<input required></label>",
      async (message) => {
        if (
          message.fields.some((field) => field.question.startsWith("Follow-up"))
        )
          live = false;
        return message.fields.map((field) => reply(field, "Draft"));
      },
    );
    try {
      const { w } = h;
      const form = w.document.querySelector("form");
      let automatic = false;
      w.JobsAIReview = { ...w.JobsAIReview, canAutoConfirm: () => automatic };
      await h.run({ action: "next", autoConfirm: true });
      const review = w.JobsAIReview.remoteState(form);
      assert.ok(review?.id);
      if (phase === "check") {
        const settle = w.JobsFormPipeline.settled;
        w.JobsFormPipeline = {
          ...w.JobsFormPipeline,
          async settled(...args) {
            const settled = await settle(...args);
            live = false;
            return settled;
          },
        };
      } else {
        form.insertAdjacentHTML(
          "beforeend",
          "<label>Follow-up<input required></label>",
        );
        automatic = true;
      }
      const ok = await w.JobsAIReview.remoteConfirm(
        form,
        review.id,
        () => live,
      );
      assert.equal(live, false);
      assert.equal(h.clicks(), 0);
      assert.equal(ok, false);
      assert.equal(w.JobsAIReview.pending(), true);
      if (phase === "follow-up")
        assert.equal(form.lastElementChild.querySelector("input").value, "");
      if (phase === "check") {
        live = true;
        assert.equal(
          await w.JobsAIReview.remoteConfirm(form, review.id, () => true),
          true,
        );
        assert.equal(h.clicks(), 1);
      }
    } finally {
      h.close();
    }
  });
}

test("required controls revealed during review return to the same answer pipeline and stay visible", async () => {
  const h = setup(
    "<label>Preference<input required></label>",
    async (message) =>
      message.fields.map((field) =>
        field.question === "Follow-up*"
          ? {
              fieldId: field.fieldId,
              state: "needs_input",
              value: null,
              source: "unknown",
              reason: "Missing fact",
            }
          : reply(field, "Draft"),
      ),
  );
  try {
    await h.run({ action: "next" });
    assert.equal(h.calls(), 1);
    h.w.document
      .querySelector("form")
      .insertAdjacentHTML(
        "beforeend",
        "<label>Follow-up*<input required></label>",
      );
    await h.w.JobsAIReview.confirm();
    assert.equal(h.calls(), 2);
    assert.equal(h.clicks(), 0);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.match(
      h.w.document.querySelector("#jobs-ai-review").shadowRoot.textContent,
      /Follow-up/,
    );
  } finally {
    h.close();
  }
});

test("verified subjective drafts cross a Next step and appear once before manual submission", async () => {
  const { createDraftReview } = await import("../src/custom/draft-review.js");
  const { createDraftChecklist } =
    await import("../src/custom/draft-checklist.js");
  const { updateDraftJournal, approveDraftJournal } =
    await import("../src/custom/draft-journal.js");
  const { bindAnswerEvidence } = await import("../src/custom/answer-proof.js");
  let journal = updateDraftJournal(null, []);
  const connect = (h) => {
    h.w.createDraftReview = (root, reader, surface, current) =>
      createDraftReview(
        root,
        reader,
        surface,
        current,
        createDraftChecklist(root, reader, async (action, data) => {
          if (action === "put")
            journal = updateDraftJournal(journal, data.items);
          if (action === "approve")
            journal = approveDraftJournal(journal, data.revision);
          return journal;
        }),
      );
  };
  const h = setup(
    "<label>Why this role?<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        bindAnswerEvidence(
          {
            ...reply(field, "I would like to work on reliable systems."),
            decision: "draft",
            needsConfirmation: true,
            binding: {
              profileId: "fixture",
              profileVersion: "v1",
              field,
              value: "I would like to work on reliable systems.",
              id: "c".repeat(24),
              paths: [],
            },
          },
          field,
          { id: "fixture", lastSync: "v1" },
        ),
      ),
  );
  connect(h);
  try {
    h.w.document.querySelector("#submit").textContent = "Next";
    assert.equal(await h.run({ action: "next", autoConfirm: true }), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 1);
    assert.equal(
      h.saved.length,
      0,
      "generated drafts never become learned person facts",
    );
    assert.equal(journal.items.length, 1);
    const final = setup("<h2>Review</h2>", async () => []);
    connect(final);
    try {
      assert.equal(
        await final.run({ action: "fill", review: true, autoConfirm: true }),
        false,
      );
      assert.equal(final.w.JobsAIReview.pending(), true);
      assert.equal(final.clicks(), 0);
      assert.equal(await final.w.JobsAIReview.confirm(), true);
      assert.equal(journal.approved, journal.revision);
      assert.equal(
        final.clicks(),
        0,
        "manual submission setting remains authoritative",
      );
    } finally {
      final.close();
    }
  } finally {
    h.close();
  }
});

test("AI-owned verified drafts stay on the shared self-review card", async () => {
  const { createDraftReview } = await import("../src/custom/draft-review.js");
  const { bindAnswerEvidence } = await import("../src/custom/answer-proof.js");
  const h = setup(
    "<label>Why this team?<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        bindAnswerEvidence(
          {
            ...reply(field, "A subjective draft."),
            decision: "draft",
            needsConfirmation: true,
            binding: {
              profileId: "p",
              profileVersion: "v",
              field,
              value: "A subjective draft.",
              id: "d".repeat(24),
              paths: [],
            },
          },
          field,
          { id: "p", lastSync: "v" },
        ),
      ),
  );
  let recorded = 0;
  h.w.createDraftReview = (root, reader, surface, current) =>
    createDraftReview(root, reader, surface, current, {
      add: async () => {
        recorded++;
      },
      read: async () => ({ revision: 0, approved: -1, items: [] }),
      approve: async () => {},
      dispose: () => {},
    });
  try {
    h.w.JobsOperator.update({ mode: "agent", epoch: "agent", since: 2 });
    assert.equal(await h.run({ action: "next", autoConfirm: true }), false);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(recorded, 0);
    assert.equal(h.clicks(), 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const scenario of [
  "answered",
  "optional-cleared",
  "required-empty",
  "invalid",
  "question-changed",
  "options-changed",
  "type-changed",
])
  test(`review confirmation uses current field state after help text changes: ${scenario}`, async () => {
    const optional = scenario === "optional-cleared";
    const h = setup(
      `<label for="review-choice">Synthetic choice</label><select id="review-choice" ${optional ? "" : 'required aria-describedby="placeholder"'}><option value="">Choose</option><option value="a">A</option></select><div id="placeholder">Choose</div>`,
      async (message) =>
        message.fields.map((field) =>
          optional
            ? reply(field, "a")
            : {
                fieldId: field.fieldId,
                state: "needs_input",
                value: null,
                source: "unknown",
                needsConfirmation: true,
              },
        ),
    );
    try {
      const phases = [];
      const wrapped = h.w.JobsAutomatic.observe({
        setMessage: (phase) => phases.push(phase),
        getProfile: async () => h.profile,
      });
      await h.run({ action: "fill", setMessage: wrapped.setMessage });
      assert.equal(h.w.JobsAIReview.pending(), true);
      const select = h.w.document.querySelector("select");
      select.value = optional || scenario === "required-empty" ? "" : "a";
      if (optional) select.setAttribute("aria-describedby", "placeholder");
      else {
        select.removeAttribute("aria-describedby");
        h.w.document.getElementById("placeholder").remove();
      }
      if (scenario === "invalid") select.setAttribute("aria-invalid", "true");
      if (scenario === "question-changed")
        h.w.document.querySelector("label").textContent = "Different question";
      if (scenario === "options-changed") select.add(new h.w.Option("B", "b"));
      if (scenario === "type-changed") select.multiple = true;
      select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
      await Promise.resolve();
      await h.w.JobsAIReview.confirm();
      const expected = ["required-empty", "invalid"].includes(scenario)
        ? "complete-required"
        : "page-complete";
      assert.equal(phases.at(-1), expected);
      assert.equal(h.w.JobsAIReview.pending(), false);
      // Trigger the passive owner after confirmation; it must not revive the stale warning.
      h.w.document
        .querySelector("form")
        .append(h.w.document.createElement("span"));
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert.equal(phases.at(-1), expected);
      assert.equal(h.clicks(), 0);
      assert.equal(
        select.value,
        optional || scenario === "required-empty" ? "" : "a",
      );
    } finally {
      h.close();
    }
  });

test("a held submission keeps its review status when the form looks complete", async () => {
  const h = setup(
    '<label for="choice">Original question</label><select id="choice" required><option value="">Choose</option><option value="a">A</option></select>',
    async (message) =>
      message.fields.map((field) => ({
        fieldId: field.fieldId,
        state: "needs_input",
        value: null,
        source: "unknown",
        needsConfirmation: true,
      })),
  );
  try {
    const phases = [];
    const wrapped = h.w.JobsAutomatic.observe({
      setMessage: (phase) => phases.push(phase),
      getProfile: async () => h.profile,
    });
    await h.run({ setMessage: wrapped.setMessage });
    assert.equal(h.w.JobsAIReview.pending(), true);
    const select = h.w.document.querySelector("select");
    select.value = "a";
    h.w.document.querySelector("label").textContent = "Changed question";
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await h.w.JobsAIReview.confirm();
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(phases.at(-1), "review-unconfirmed");

    select.value = "";
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(phases.at(-1), "complete-required");
    select.value = "a";
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(phases.at(-1), "review-unconfirmed");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

// The operator's trusted edits, delivered the way the page delivers them: to
// the run's own document listener (JSDOM cannot dispatch trusted events).
function operatorInput(h) {
  const handlers = [];
  const add = h.w.document.addEventListener.bind(h.w.document);
  h.w.document.addEventListener = (type, handler, ...rest) => {
    if (handler.name === "changed") handlers.push([type, handler]);
    return add(type, handler, ...rest);
  };
  return (target, type = "pointerdown", trusted = true) => {
    for (const [kind, handler] of handlers)
      if (kind === type)
        handler({ isTrusted: trusted, type, target, key: "y" });
  };
}
// Ledger outcomes come from the page realm; compare their values.
const outcomeOf = (h, node) =>
  JSON.parse(JSON.stringify(h.w.fieldDecision(node)));
const choice = (name) =>
  `<label>${name}*<select required><option value="">Select</option><option value="x">X</option><option value="y">Y</option></select></label>`;
const profileAnswers = (message) =>
  message.fields.map((field) =>
    confirmedAnswer(field, { ...reply(field, "x"), source: "profile" }),
  );

for (const [mode, by] of [
  ["person", "user"],
  ["agent", "agent"],
  ["page-tool", "page-tool"],
])
  test(`a ${mode} edit of one field keeps it, fills the others and hands the page back`, async () => {
    let edit;
    const h = setup(
      choice("Major") + choice("Minor") + choice("School"),
      async (message, w) => {
        const minor = w.document.querySelectorAll("select")[1];
        edit(minor);
        minor.value = "y";
        return profileAnswers(message);
      },
    );
    h.w.JobsOperator.update({ mode, epoch: "operator-" + mode, since: 2 });
    edit = operatorInput(h);
    try {
      // Answers confirm automatically, so only the takeover holds navigation.
      assert.equal(await h.run({ autoConfirm: true }), false);
      const [major, minor, school] = h.w.document.querySelectorAll("select");
      assert.deepEqual(
        [major.value, minor.value, school.value],
        ["x", "y", "x"],
      );
      assert.equal(h.clicks(), 0);
      assert.deepEqual(outcomeOf(h, minor), {
        state: "decided",
        by,
        taken: true,
      });
      const answered = outcomeOf(h, major);
      assert.equal(answered.by, "ai");
      assert.equal(answered.taken, undefined);
      assert(
        h.events.some(
          ([type, , detail]) =>
            type === "auto_navigation_held" && detail === "operator_took_field",
        ),
      );
    } finally {
      h.close();
    }
  });

test("an edit of the field being written stops only that writer and keeps the edit", async () => {
  let edit;
  const h = setup(choice("Major") + choice("Minor"), async (message) =>
    profileAnswers(message),
  );
  edit = operatorInput(h);
  const [major, minor] = h.w.document.querySelectorAll("select");
  let interrupted = false;
  major.addEventListener("change", () => {
    if (interrupted || major.value !== "x") return;
    interrupted = true;
    edit(major);
    major.value = "y";
  });
  try {
    assert.equal(await h.run(), false);
    assert(interrupted);
    assert.deepEqual([major.value, minor.value], ["y", "x"]);
    assert.deepEqual(outcomeOf(h, major), {
      state: "decided",
      by: "user",
      from: "ai",
      taken: true,
    });
    assert(h.events.some(([type]) => type === "auto_write_superseded"));
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("a field cleared while AI is pending stays empty; an untrusted input changes nothing", async () => {
  let edit;
  const h = setup(choice("Major") + choice("Minor"), async (message, w) => {
    const [major, minor] = w.document.querySelectorAll("select");
    edit(major, "pointerdown", false);
    edit(minor, "keydown");
    minor.value = "";
    return profileAnswers(message);
  });
  edit = operatorInput(h);
  try {
    assert.equal(await h.run(), false);
    const [major, minor] = h.w.document.querySelectorAll("select");
    assert.deepEqual([major.value, minor.value], ["x", ""]);
    assert.equal(outcomeOf(h, major).taken, undefined);
    assert.equal(outcomeOf(h, minor).taken, true);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("pressing a form button still stops the whole run before any answer is written", async () => {
  let edit;
  const h = setup(
    choice("Major") + '<button type="button" id="add">Add another</button>',
    async (message, w) => {
      edit(w.document.getElementById("add"));
      return profileAnswers(message);
    },
  );
  edit = operatorInput(h);
  try {
    assert.equal(await h.run(), false);
    assert.equal(h.w.document.querySelector("select").value, "");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("navigation keys and a radio member edit act on the canonical field only", async () => {
  let edit;
  const h = setup(
    choice("Major") +
      '<fieldset><legend>Language*</legend><label>Python<input name="lang" type="radio" value="python" required></label><label>Java<input name="lang" type="radio" value="java"></label></fieldset>',
    async (message, w) => {
      const [, java] = w.document.querySelectorAll("input[type=radio]");
      edit(w.document.querySelector("select"), "keydown");
      java.checked = true;
      edit(java);
      return message.fields.map((field) =>
        confirmedAnswer(field, {
          ...reply(field, field.type === "radio" ? "python" : "x"),
          source: "profile",
        }),
      );
    },
  );
  edit = (() => {
    const deliver = operatorInput(h);
    return (target, type) =>
      type === "keydown"
        ? deliver(target, type) // key "y" edits; Tab would not
        : deliver(target);
  })();
  try {
    await h.run();
    const [python, java] = h.w.document.querySelectorAll("input[type=radio]");
    assert.equal(java.checked, true);
    assert.equal(python.checked, false);
  } finally {
    h.close();
  }
});

test("以后所有公司都这样答 on an AI choice accepted unchanged reaches the saved-answer writer as a global answer", async () => {
  const h = setup(
    '<label>Synthetic preference*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
    async (message) => message.fields.map((f) => reply(f, "Y")),
  );
  const learned = [];
  h.w.eval(memoryCode);
  h.w.JobsAnswerMemory.start(
    h.w.document,
    true,
    (rows) => {
      learned.push(...JSON.parse(JSON.stringify(rows)));
      return Promise.resolve();
    },
    () => h.w.document.querySelector("form"),
    () => ({ ok: true }),
  );
  try {
    await h.run();
    const shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot;
    shadow.querySelector(".scope-choice button").onclick({ isTrusted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    h.w.JobsAnswerMemory.flush?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The AI decided the field, but the person chose to keep it for every
    // company: the automatic-decision exclusion does not drop it.
    assert.deepEqual(
      learned.map(({ scope, via }) => [scope, via]),
      [["global", "review"]],
    );
  } finally {
    h.close();
  }
});

// The page's answer memory with the person's trusted edits, and 生成回答's
// end as manual-answer.js runs it (STREAM_END): the write, then the save
// for this company and the held all-companies choice.
function pageMemory(h) {
  const learned = [],
    handlers = {},
    add = h.w.document.addEventListener.bind(h.w.document);
  h.w.eval(memoryCode);
  h.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
  h.w.document.addEventListener = (type, listener, ...rest) => {
    handlers[type] = listener;
    return add(type, listener, ...rest);
  };
  h.w.JobsAnswerMemory.start(
    h.w.document,
    true,
    (rows) => {
      learned.push(...JSON.parse(JSON.stringify(rows)));
      return Promise.resolve();
    },
    () => h.w.document.querySelector("form"),
    () => ({ ok: true }),
  );
  h.w.document.addEventListener = add;
  // The page sees the event too (the review refreshes); answer memory reads
  // it as the person's.
  const person = (type, target) => {
    if (type === "input")
      target.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    handlers[type]({
      type,
      isTrusted: true,
      target,
      composedPath: () => [target],
    });
  };
  const generate = async (node, text, { held = false } = {}) => {
    const root = h.w.document.querySelector("form");
    node.value = text;
    node.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    const written = await h.w.JobsFormPipeline.write(
      node,
      { value: text },
      {
        root,
        ledger: h.w.ledgerFor(root) || h.w.JobsFormPipeline.ledger(root),
        decider: "user",
        source: "suggestion",
        reason: "manual_generation",
        replace: true,
        canProceed: () => true,
      },
    );
    assert.equal(written.ok, true);
    h.w.JobsAnswerMemory.remember("Motivation*", node, {
      learn: true,
      via: "generated",
    });
    if (held)
      h.w.JobsAnswerMemory.holdGlobal("Motivation*", node, {
        via: "generated",
      });
  };
  return { learned, person, generate };
}
const settled = async () => {
  for (let i = 0; i < 3; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

test("a choice made beside 生成回答 reaches the console before its accept, and the console's accept keeps it", async () => {
  // Regression: the review was not shown the held choice, so the console
  // showed the box unticked and its 保留网页当前答案 (sent without a scope)
  // withdrew the choice the page button still promised.
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
        }),
      ),
    { listeners },
  );
  const { learned, generate } = pageMemory(h);
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  try {
    await h.run();
    const form = h.w.document.querySelector("form"),
      text = h.w.document.querySelector("textarea"),
      state = h.w.JobsAIReview.remoteState(form);
    const answer = (payload) =>
      new Promise((resolve) => {
        for (const fn of listeners)
          fn(
            {
              type: "jobs:review-command",
              id: state.id,
              action: "answer",
              itemId: "0",
              payload,
            },
            { id: "extension-fixture" },
            (value) => resolve(JSON.parse(JSON.stringify(value))),
          );
      });
    const before = JSON.parse(JSON.stringify(shown)).items[0].editor;
    await generate(text, "Generated draft", { held: true });
    await settled();
    const editor = JSON.parse(JSON.stringify(shown)).items[0].editor;
    assert.equal(editor.scope, "global", "the console shows the page's choice");
    // An accept sent against the earlier presentation is refused as stale.
    assert.ok(
      (
        await answer({
          value: editor.value,
          version: before.version,
          acceptCurrent: true,
        })
      ).error,
    );
    assert.equal(h.w.JobsAnswerMemory.scopeOf(text), "global");
    // 保留网页当前答案 as console.jsx sends it for the box it shows.
    const current = JSON.parse(JSON.stringify(shown)).items[0].editor;
    assert.equal(
      (
        await answer({
          value: current.value,
          version: current.version,
          acceptCurrent: true,
          scope: "global",
        })
      ).ok,
      true,
    );
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    h.w.JobsAnswerMemory.flush();
    await settled();
    assert.deepEqual(
      learned
        .filter((row) => row.scope === "global")
        .map((row) => row.response),
      ["Generated draft"],
    );
  } finally {
    h.close();
  }
});

for (const page of [true, false])
  test(`a card withdrawal after a page generation (${page ? "with" : "without"} its choice) restores no stale entry, so the person's later edit is saved`, async () => {
    // Regression: the card restored the review entry it held before its
    // own choice although a generation had replaced it; the person's later
    // page edits were then never saved.
    const h = setup(
      "<label>Motivation*<textarea required></textarea></label>",
      async (message) =>
        message.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            kind: "answer",
            value: "Saved answer text",
            source: "saved",
          }),
        ),
    );
    const { learned, person, generate } = pageMemory(h);
    try {
      await h.run();
      const text = h.w.document.querySelector("textarea"),
        shadow = h.w.document.querySelector("#jobs-ai-review").shadowRoot,
        choice = () => shadow.querySelector(".scope-choice button"),
        toggle = async () => {
          choice().onclick({ isTrusted: true });
          await settled();
        };
      assert.equal(text.value, "Saved answer text");
      await toggle();
      assert.equal(h.w.JobsAnswerMemory.scopeOf(text), "global");
      await generate(text, "Generated draft", { held: page });
      await settled();
      assert.equal(
        choice().getAttribute("aria-pressed"),
        String(page),
        "the card shows the generation's choice",
      );
      // Without the page's choice the person ticks the card again first.
      if (!page) await toggle();
      await toggle();
      assert.equal(h.w.JobsAnswerMemory.scopeOf(text), "");
      text.value = "My edited answer";
      person("input", text);
      person("focusout", text);
      await h.w.JobsAIReview.confirm();
      h.w.JobsAnswerMemory.flush();
      await settled();
      assert.ok(
        learned.some(
          (row) => row.response === "My edited answer" && !row.scope,
        ),
        "the person's edit is saved for this company",
      );
      assert.deepEqual(
        learned.filter((row) => row.scope === "global"),
        [],
      );
    } finally {
      h.close();
    }
  });

test("withdrawing on the card or console a saved all-companies answer made beside 生成回答 names the website", async () => {
  // Regression: the withdrawal discarded that an all-companies answer was
  // already saved, and kept the edited answer only in that global row.
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
        }),
      ),
    { listeners },
  );
  const { learned, person, generate } = pageMemory(h);
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  try {
    await h.run();
    const form = h.w.document.querySelector("form"),
      text = h.w.document.querySelector("textarea"),
      state = h.w.JobsAIReview.remoteState(form);
    await generate(text, "Generated draft", { held: true });
    text.value = "Edited by the person";
    person("input", text);
    person("focusout", text);
    await settled();
    assert.deepEqual(
      learned
        .filter((row) => row.scope === "global")
        .map((row) => row.response),
      ["Edited by the person"],
    );
    const editor = JSON.parse(JSON.stringify(shown)).items[0].editor;
    assert.equal(editor.scope, "global");
    // The console's or card's box unticked, sent with the page's answer.
    const reply = await new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          {
            type: "jobs:review-command",
            id: state.id,
            action: "answer",
            itemId: "0",
            payload: {
              value: editor.value,
              version: editor.version,
              acceptCurrent: true,
            },
          },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
    assert.equal(reply.ok, true);
    assert.match(reply.notice, /网站「答过的题」删除/);
    await settled();
    const item = JSON.parse(JSON.stringify(shown)).items[0];
    assert.equal(item.editor.scope, undefined);
    assert.match(item.reason, /网站「答过的题」删除/);
    h.w.JobsAnswerMemory.flush();
    await settled();
    // The current answer is this company's again.
    assert.deepEqual(
      learned.at(-1) && [learned.at(-1).scope, learned.at(-1).response],
      [undefined, "Edited by the person"],
    );
  } finally {
    h.close();
  }
});

// The page's needs_input textarea under review, with an all-companies
// answer already saved from the person's edit beside 生成回答.
async function savedGlobalReview() {
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          state: "needs_input",
          value: null,
        }),
      ),
    { listeners },
  );
  const { learned, person, generate } = pageMemory(h);
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  await h.run();
  const form = h.w.document.querySelector("form"),
    text = h.w.document.querySelector("textarea"),
    state = h.w.JobsAIReview.remoteState(form);
  await generate(text, "Generated draft", { held: true });
  text.value = "Edited by the person";
  person("input", text);
  person("focusout", text);
  await settled();
  assert.deepEqual(
    learned.filter((row) => row.scope === "global").map((row) => row.response),
    ["Edited by the person"],
  );
  const answer = (payload) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          {
            type: "jobs:review-command",
            id: state.id,
            action: "answer",
            itemId: "0",
            payload,
          },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  return {
    h,
    text,
    learned,
    answer,
    item: () => JSON.parse(JSON.stringify(shown)).items[0],
  };
}

test("a card or console answer that carries the choice still names the saved all-companies answer when the choice is withdrawn", async () => {
  // Regression: the answer under the choice forgot that an all-companies
  // answer was already saved, so the later withdrawal named no website and
  // that answer stayed for other companies unannounced.
  const r = await savedGlobalReview();
  try {
    let { editor } = r.item();
    assert.equal(editor.scope, "global");
    assert.equal(
      (
        await r.answer({
          value: "Card answer",
          version: editor.version,
          scope: "global",
        })
      ).ok,
      true,
    );
    await settled();
    ({ editor } = r.item());
    assert.equal(editor.scope, "global");
    const reply = await r.answer({
      value: editor.value,
      version: editor.version,
      acceptCurrent: true,
      scopeOnly: true,
    });
    assert.equal(reply.ok, true);
    assert.match(reply.notice, /网站「答过的题」删除/);
    await settled();
    assert.equal(r.item().editor.scope, undefined);
    assert.match(r.item().reason, /网站「答过的题」删除/);
  } finally {
    r.h.close();
  }
});

test("withdrawing a saved all-companies answer on the person's side-panel card shows the website there", async () => {
  // Regression: the card the person uses hides reasons and ignored the
  // reply's notice, so the withdrawal looked complete.
  const r = await savedGlobalReview();
  try {
    const shadow = r.h.w.document.querySelector("#jobs-ai-review").shadowRoot,
      choice = shadow.querySelector(".scope-choice button");
    assert.equal(shadow.querySelector(".evidence"), null, "reasons hidden");
    assert.equal(choice.getAttribute("aria-pressed"), "true");
    choice.onclick({ isTrusted: true });
    await settled();
    await settled();
    assert.equal(r.h.w.JobsAnswerMemory.scopeOf(r.text), "");
    assert.match(
      shadow.querySelector(".input-hint").textContent,
      /网站「答过的题」删除/,
    );
  } finally {
    r.h.close();
  }
});

test("the page refuses a console confirmation whose next step changed, and a keyboard confirmation of a submit", async () => {
  const listeners = [];
  const h = setup(
    "<label>Motivation*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "AI draft")),
    { listeners },
  );
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  try {
    await h.run();
    const state = h.w.JobsAIReview.remoteState(
      h.w.document.querySelector("form"),
    );
    // The console showed "fill" while the page's next step submits.
    const stale = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "fill" },
    });
    assert.match(stale.error, /下一步/);
    const keyed = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "submit", keyboard: true },
    });
    assert.match(keyed.error, /鼠标/);
    assert.equal(h.clicks(), 0, "nothing was submitted");
    assert.equal(h.w.JobsAIReview.pending(), true);
  } finally {
    h.close();
  }
});

test("a cleared optional answer can be kept blank on a submit review; a removed control hands the step back", async () => {
  // A person can clear an existing optional answer during review. An answered
  // control that left the page stays on the review as 控件已变化, and
  // confirming returns the step to the person instead of clicking.
  const listeners = [];
  const h = setup(
    '<label>Previously employed here?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label><label>Anything else you want us to know?<input></label><label id="team">If yes, which team?*<input required></label>',
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          kind: "answer",
          value: /employed/.test(field.question)
            ? "N"
            : /team/.test(field.question)
              ? "Platform"
              : "An optional answer",
          source: "ai",
          reasonZh: "请核对",
        }),
      ),
    { listeners },
  );
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  const form = () => h.w.document.querySelector("form");
  // What the console and the card are shown.
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  const item = (pattern) => {
    h.w.JobsAIReview.update(form());
    return shown.items.find((value) => pattern.test(value.question));
  };
  try {
    await h.run();
    const state = h.w.JobsAIReview.remoteState(form());
    assert.equal(state.action, "submit");
    const detail = form().querySelector("input");
    assert.equal(detail.value, "An optional answer");
    detail.value = "";
    detail.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    const blank = item(/Anything else/);
    assert.equal(blank.reviewState, "pending");
    assert.equal(blank.canKeepBlank, true);
    assert.equal(item(/employed/).canKeepBlank, undefined);
    const kept = await command({
      id: state.id,
      action: "answer",
      itemId: blank.id,
      payload: {
        value: "",
        version: blank.editor.version,
        acceptCurrent: true,
      },
    });
    assert.equal(kept.ok, true);
    assert.equal(item(/Anything else/).reviewState, "ready");
    // A required blank is still the person's to answer.
    const employed = item(/employed/);
    h.w.document.querySelector("select").value = "";
    h.w.document
      .querySelector("select")
      .dispatchEvent(new h.w.Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const refused = await command({
      id: state.id,
      action: "answer",
      itemId: employed.id,
      payload: {
        value: "",
        version: item(/employed/).editor.version,
        acceptCurrent: true,
      },
    });
    assert.match(refused.error, /请先完成该题/);
    h.w.document.querySelector("select").value = "N";
    h.w.document
      .querySelector("select")
      .dispatchEvent(new h.w.Event("change", { bubbles: true }));
    // The follow-up leaves the page.
    h.w.document.querySelector("#team").remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const gone = item(/which team/);
    assert.equal(gone.reviewState, "pending");
    assert.equal(gone.answer, "控件已变化，请检查");
    await command({
      id: state.id,
      action: "confirm",
      payload: { action: "submit" },
    });
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("an empty source follow-up leaves review while the site hides or removes it", async (t) => {
  for (const mode of ["hidden", "detached"])
    await t.test(mode, async () => {
      const h = setup(
        '<label>Source<select id="source" required><option value="">Select</option><option value="referral">Employee referral</option><option value="direct">Website</option></select></label><label hidden id="follow-up">Who referred you?<input required></label><label id="unrelated">Unrelated contact detail<input required></label>',
        async (message) =>
          message.fields.map((field) =>
            confirmedAnswer(field, {
              fieldId: field.fieldId,
              kind: "unknown",
              reasonZh: "请填写推荐人。",
            }),
          ),
        { url: "https://fixture.wd1.myworkdayjobs.com/jobs/apply" },
      );
      try {
        const form = h.w.document.querySelector("form");
        const source = form.querySelector("#source");
        const followUp = form.querySelector("#follow-up");
        const unrelated = form.querySelector("#unrelated");
        if (mode === "detached") {
          followUp.hidden = false;
          followUp.remove();
        }
        source.addEventListener("change", () => {
          const inactive = source.value !== "referral";
          if (mode === "hidden") followUp.hidden = inactive;
          else if (inactive) followUp.remove();
          else form.append(followUp);
        });
        const choose = (value) => {
          source.value = value;
          source.dispatchEvent(new h.w.Event("change", { bubbles: true }));
        };
        const published = () =>
          h.w.document.querySelector("#jobs-ai-review")?.shadowRoot.textContent;
        await h.run({
          action: "next",
          fill: () =>
            h.w.JobsFormPipeline.bind([
              {
                name: "source",
                revealsFields: true,
                find: () => source,
                answer: h.w.JobsProfileAnswers.literalSpec(
                  "fixture-source",
                  "Employee referral",
                ),
              },
            ]),
        });
        assert.equal(
          h.w.ledgerFor(form).peek(source).decider,
          "binding:source",
        );
        const review = () => h.w.JobsAIReview.remoteState(form);
        assert.match(published(), /Who referred you/);
        assert.equal(review().items.length, 2);
        const followUpId = h.w.JobsControlFields.create(h.w.document).identify(
          followUp.querySelector("input"),
        );
        const before = review().items.find(
          (item) => item.fieldId === followUpId,
        );
        choose("direct");
        await settled();
        assert.doesNotMatch(published(), /Who referred you/);
        assert.equal(review().items.length, 1);
        // An unrelated already visible question still owns its stale card.
        unrelated.remove();
        await settled();
        assert.match(published(), /Unrelated contact detail/);
        assert.equal(review().items.length, 1);
        assert.equal(h.clicks(), 0);
        form.append(unrelated);
        const other = unrelated.querySelector("input");
        other.value = "Fixture response";
        other.dispatchEvent(new h.w.Event("input", { bubbles: true }));
        await settled();
        choose("referral");
        await settled();
        assert.match(published(), /Who referred you/);
        assert.equal(review().items.length, 2);
        assert.ok(
          review().items.find((item) => item.itemId === before.itemId).version >
            before.version,
        );
        choose("direct");
        await settled();
        assert.equal(
          await h.w.JobsAIReview.remoteConfirm(form, review().id, () => true),
          true,
        );
        assert.equal(h.clicks(), 1);
      } finally {
        h.close();
      }
    });
});

test("a submit adopted while a fill confirmation is processed is shown for its own pointer confirmation, not clicked", async () => {
  // Regression: the step was checked only when the confirmation arrived; a
  // submit the run adopted during approve was then clicked.
  const listeners = [];
  const h = setup(
    '<label>Previously employed here?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
    async (message) =>
      message.fields.map((field) =>
        confirmedAnswer(field, {
          fieldId: field.fieldId,
          kind: "answer",
          value: "N",
          source: "ai",
        }),
      ),
    { listeners },
  );
  const command = (message) =>
    new Promise((resolve) => {
      for (const fn of listeners)
        fn(
          { type: "jobs:review-command", ...message },
          { id: "extension-fixture" },
          (value) => resolve(JSON.parse(JSON.stringify(value))),
        );
    });
  const form = () => h.w.document.querySelector("form");
  let shown;
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show(data, act) {
      shown = data;
      return view.show(data, act);
    },
  };
  try {
    await h.run({ action: "fill", review: true });
    const state = h.w.JobsAIReview.remoteState(form());
    assert.equal(state.action, "fill");
    // The adapter's own run attaches a submit while approve records answers.
    h.w.JobsAnswerMemory.confirmReview = () => {
      h.w.JobsAnswerMemory.confirmReview = () => {};
      void h.run({ action: "submit" });
    };
    const keyed = await command({
      id: state.id,
      action: "confirm",
      payload: { action: "fill", keyboard: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(keyed.error, /鼠标/);
    assert.equal(h.clicks(), 0, "nothing was submitted");
    const again = h.w.JobsAIReview.remoteState(form());
    assert.equal(again.action, "submit", "the submit step is shown");
    // The review the person confirmed stays, now for the submit, and says
    // why it waits (side panel and page card show its status).
    assert.equal(again.id, state.id);
    assert.equal(shown.action, "submit");
    assert.match(shown.status, /下一步会提交申请/);
    // Only its own pointer confirmation submits.
    const submitted = await command({
      id: again.id,
      action: "confirm",
      payload: { action: "submit" },
    });
    assert.equal(submitted.ok, true);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

// The page card with the side panel's view (review-view), sending what the
// person clicked to the page, plus every command it sent.
function cardOf(h) {
  const sent = [];
  const view = h.w.JobsReviewPresenter;
  h.w.JobsReviewPresenter = {
    ...view,
    show: (data, act) =>
      view.show(data, (...args) => {
        sent.push(JSON.parse(JSON.stringify(args)));
        return act(...args);
      }),
  };
  const shadow = () => h.w.document.querySelector("#jobs-ai-review").shadowRoot;
  return {
    sent,
    shadow,
    status: () => shadow().querySelector("#status").textContent,
    button: () => shadow().querySelector("#confirm"),
  };
}
const settleCard = () => new Promise((resolve) => setTimeout(resolve, 1500));

test("the side panel confirms an optional text draft cleared on both surfaces, even after the page revision changed", async () => {
  const h = setup("<label>Other links<input></label>", async ({ fields }) =>
    fields.map((field) => reply(field, "Synthetic draft")),
  );
  const card = cardOf(h);
  try {
    await h.run({ action: "fill" });
    const remembered = h.saved.length;
    const editor = card.shadow().querySelector(".editor input");
    assert.equal(editor.value, "Synthetic draft");
    editor.value = "";
    editor.oninput();
    const oldVersion = editor.draftVersion;
    const input = h.w.document.querySelector("form input");
    input.value = "";
    input.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    await Promise.resolve();
    assert.equal(
      card.shadow().querySelector(".use-page-value").textContent,
      "保持留空",
    );
    card.button().onclick({ isTrusted: true });
    await settleCard();
    const [, , payload] = card.sent.find(([action]) => action === "answer");
    assert.equal(payload.value, "");
    assert.equal(payload.acceptCurrent, true);
    assert.ok(payload.version > oldVersion);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(input.value, "");
    assert.equal(h.saved.length, remembered);
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

test("the card confirms the fill it showed when a submit is adopted while its typed answer is written", async () => {
  // Regression: the card read the step after writing its unsent answers, so
  // a submit the run adopted meanwhile was confirmed and clicked.
  const h = setup(
    "<label>Why this team?*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "Synthetic draft")),
  );
  const card = cardOf(h);
  let adopt = false;
  h.w.JobsAnswerMemory.remember = () => {
    if (!adopt) return;
    adopt = false;
    void h.run({ action: "submit" });
  };
  try {
    await h.run({ action: "fill", review: true });
    assert.equal(card.button().textContent, "确认答案");
    const box = card.shadow().querySelector(".editor textarea");
    box.value = "Typed by the person";
    box.oninput();
    adopt = true;
    card.button().onclick({ isTrusted: true });
    await settleCard();
    assert.deepEqual(
      card.sent
        .filter(([type]) => type === "confirm")
        .map(([, , payload]) => payload),
      [{ action: "fill" }],
      "the clicked step is what the card confirms",
    );
    assert.equal(h.clicks(), 0, "nothing was submitted");
    const form = h.w.document.querySelector("form");
    assert.equal(h.w.JobsAIReview.remoteState(form).action, "submit");
    assert.equal(card.status(), "下一步会提交申请，请核对后用鼠标点击确认。");
    assert.equal(card.button().textContent, "确认并提交");
  } finally {
    h.close();
  }
});

test("a submit adopted while the card's confirmation is processed keeps that review, titled and explained for the submit", async () => {
  // Regression: the page released the review and republished an empty one
  // titled 需要你补充 · 0 项, with an enabled 确认并提交 and no reason.
  const h = setup(
    "<label>Why this team?*<textarea required></textarea></label>",
    async (message) => message.fields.map((f) => reply(f, "Synthetic draft")),
  );
  const card = cardOf(h);
  const form = () => h.w.document.querySelector("form");
  try {
    await h.run({ action: "fill", review: true });
    const before = h.w.JobsAIReview.remoteState(form());
    h.w.JobsAnswerMemory.confirmReview = () => {
      h.w.JobsAnswerMemory.confirmReview = () => {};
      void h.run({ action: "submit" });
    };
    card.button().onclick({ isTrusted: true });
    await settleCard();
    assert.equal(h.clicks(), 0, "nothing was submitted");
    const after = h.w.JobsAIReview.remoteState(form());
    assert.equal(after.id, before.id, "the confirmed review stays");
    assert.equal(after.action, "submit");
    assert.doesNotMatch(
      card.shadow().querySelector("h2").textContent,
      /需要你补充 · 0/,
    );
    assert.equal(card.status(), "下一步会提交申请，请核对后用鼠标点击确认。");
    assert.equal(card.button().textContent, "确认并提交");
    // Its own pointer click submits.
    card.button().onclick({ isTrusted: true });
    await settleCard();
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

test("a reviewed control that leaves the page or cannot be told from its twin stays on the review, and confirming hands the step back", async (t) => {
  // A control is followed only to its one replacement. Otherwise its item
  // stays pending as 控件已变化 and a confirmation returns the step to the
  // person instead of clicking.
  const submitReview = async (html, change) => {
    const listeners = [];
    const h = setup(
      html,
      async (message) =>
        message.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            kind: "answer",
            value: field.type === "select-one" ? "a" : "Synthetic team",
            source: "ai",
          }),
        ),
      { listeners },
    );
    t.after(() => h.close());
    let shown;
    const view = h.w.JobsReviewPresenter;
    h.w.JobsReviewPresenter = {
      ...view,
      show(data, act) {
        shown = data;
        return view.show(data, act);
      },
    };
    const form = h.w.document.querySelector("form");
    const command = (message) =>
      new Promise((resolve) => {
        for (const fn of listeners)
          fn(
            { type: "jobs:review-command", ...message },
            { id: "extension-fixture" },
            (value) => resolve(JSON.parse(JSON.stringify(value))),
          );
      });
    await h.run();
    const state = h.w.JobsAIReview.remoteState(form);
    assert.equal(state.action, "submit");
    change(h.w);
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.w.JobsAIReview.update(form);
    return {
      h,
      state,
      shown: () => JSON.parse(JSON.stringify(shown)),
      command,
    };
  };
  const twins =
    '<div id="s1"><label>Team name*<input required></label></div><div id="s2"><label>Team name*<input required></label></div>';
  const confirmSubmit = (run) =>
    run.command({
      id: run.state.id,
      action: "confirm",
      payload: { action: "submit" },
    });

  // (a) A repeated section removed.
  const removed = await submitReview(twins, (w) =>
    w.document.querySelector("#s2").remove(),
  );
  const gone = removed.shown().items[1];
  assert.equal(gone.reviewState, "pending");
  assert.equal(gone.answer, "控件已变化，请检查");
  await confirmSubmit(removed);
  assert.equal(removed.h.clicks(), 0);

  // (b) One of two fields asking the same question re-mounted with its value.
  const remounted = await submitReview(twins, (w) => {
    const old = w.document.querySelector("#s1 input"),
      fresh = w.document.createElement("input");
    fresh.required = true;
    fresh.value = old.value;
    old.replaceWith(fresh);
  });
  const first = remounted.shown().items[0];
  assert.equal(first.reviewState, "pending");
  assert.equal(first.answer, "控件已变化，请检查");
  await confirmSubmit(remounted);
  assert.equal(remounted.h.clicks(), 0);
});

test("an intentional history review explains a manual stop on an otherwise ready form", async () => {
  const h = setup(
    '<label>First name<input value="Fixture" required></label>',
    async () => [],
  );
  const phases = [],
    prepared = [];
  h.w.JobsSubmissionGuard = {
    allowed: () => true,
    guard: (check) => check,
    verify: async () => {},
    beforeNavigate: async (action) => {
      prepared.push(action);
    },
  };
  try {
    await h.run({
      fill: async () => ({
        hold: "Review existing history rows",
        manualReview: true,
      }),
      setMessage: (phase) => phases.push(phase),
    });
    assert.equal(phases.at(-1), "complete-manually");
    assert.equal(h.clicks(), 0);
    assert.deepEqual(prepared, []);
  } finally {
    h.w.close();
  }
});
