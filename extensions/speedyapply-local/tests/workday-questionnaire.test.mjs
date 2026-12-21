import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
  doubles: {
    "control-config": ["JobsControlConfig"],
    "page-state": ["pageFacts"],
  },
});
function setup({
  choiceOptions = [
    ["yes-id", "Yes"],
    ["no-id", "No"],
  ],
  answerSource = "ai",
} = {}) {
  const field = (i) =>
    `<div data-automation-id="formField-q${i}"><div data-automation-id="richText">Question ${i}</div><button type="button" id="q${i}" name="q${i}" aria-haspopup="listbox" aria-label=" ${i < 2 ? "Yes" : "Select One"} Required" aria-invalid="${i >= 2}"><span>${i < 2 ? "Yes" : "Select One"}</span></button><input type="text" style="display:none" value="${i < 2 ? "existing-id" : ""}">${i >= 2 ? '<p data-automation-id="inputAlert">Required</p>' : ""}</div>`;
  const dom = new JSDOM(
      `<div data-automation-id="applyFlowPage"><div data-automation-id="applyFlowPrimaryQuestionsPage">${Array.from({ length: 6 }, (_, i) => field(i)).join("")}<div><label for="text">Other answer</label><input id="text" value="Existing answer"></div></div><button type="button" id="next">Save and Continue</button></div>`,
      {
        url: "https://fixture.myworkdayjobs.com/en-US/Careers/job/SF/Engineer_R123/apply",
        runScripts: "outside-only",
      },
    ),
    w = dom.window;
  const root = w.document.querySelector('[data-automation-id="applyFlowPage"]'),
    profile = { profileName: "Newgrad" },
    messages = [],
    requests = [],
    events = [],
    saved = [];
  let clicks = 0,
    serial = 0;
  w.JobsControlConfig = { observe: true, enabled: false };
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (msg) => {
        if (msg.type === "jobs:tab-profile")
          return { data: { id: "ng", profile } };
        if (msg.type === "saveResponses") {
          saved.push(...msg.data);
          return { ok: true };
        }
        if (msg.type === "jobs:auto-answers") {
          requests.push(msg);
          return {
            data: {
              answers: msg.fields.map((field) => ({
                ...confirmedAnswer(field, {
                  fieldId: field.fieldId,
                  kind: "answer",
                  value:
                    field.options?.find(
                      (option) => option.label === choiceOptions.at(-1)[1],
                    )?.value ?? "No",
                  source: answerSource,
                }),
                reason: "Synthetic test",
                questionZh: "测试问题",
                answerZh: "否",
              })),
            },
          };
        }
        throw Error("Unexpected message");
      },
    },
  };

  mountReviewPanel(w);
  w.eval(pageSource);
  w.pageFacts = { ...w.pageFacts, root: () => root, profile: () => profile };
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });

  function close(button) {
    w.document.getElementById(button.getAttribute("aria-controls"))?.remove();
    button.removeAttribute("aria-controls");
  }
  for (const button of root.querySelectorAll('[aria-haspopup="listbox"]')) {
    button.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close(button);
    });
    button.addEventListener("click", () => {
      const list = w.document.createElement("ul");
      list.id = "list-" + ++serial;
      list.setAttribute("role", "listbox");
      button.setAttribute("aria-controls", list.id);
      w.document.body.append(list);
      setTimeout(() => {
        if (!list.isConnected) return;
        for (const [value, label] of [
          ["select-one", "Select One"],
          ...choiceOptions,
        ]) {
          const option = w.document.createElement("li");
          option.id = value;
          option.setAttribute("role", "option");
          option.textContent = label;
          list.append(option);
          option.onclick = () => {
            button.firstElementChild.textContent = label;
            button.setAttribute("aria-invalid", "false");
            button.nextElementSibling.value = value;
            button.parentElement
              .querySelector('[data-automation-id="inputAlert"]')
              ?.remove();
            close(button);
          };
        }
      }, 5);
    });
  }
  w.document.querySelector("#next").onclick = () => clicks++;
  return {
    w,
    root,
    profile,
    messages,
    requests,
    events,
    saved,
    clicks: () => clicks,
    close: () => w.close(),
  };
}

for (const scenario of [
  {
    name: "the annual USD options identify the only matching range",
    upper: "USD 130k–150k/year",
    value: "first",
    calls: 0,
  },
  {
    name: "the question already specifies an annual base salary in US dollars",
    question: "Which annual base salary band in US Dollars applies to you?",
    upper: "130k–150k",
    value: "first",
    calls: 0,
    period: "annual_base",
  },
  {
    name: "both ranges overlap equally",
    upper: "USD 110k–130k/year",
    value: "",
    calls: 1,
  },
  {
    name: "a confirmed answer resolves the tie",
    upper: "USD 110k–130k/year",
    value: "second",
    calls: 1,
    source: "saved",
  },
  {
    name: "the internship Profile has only hourly pay",
    upper: "USD 130k–150k/year",
    value: "",
    calls: 1,
    hourly: true,
  },
]) {
  test(`Workday resolves salary after opening the menu when ${scenario.name}`, async (t) => {
    const h = setup({
      choiceOptions: [
        ["first", scenario.question ? "90k–110k" : "USD 90k–110k/year"],
        ["second", scenario.upper],
      ],
      answerSource: scenario.source,
    });
    t.after(h.close);
    const page = h.root.firstElementChild;
    const button = page.querySelector("#q2");
    page.replaceChildren(button.parentElement);
    page.querySelector('[data-automation-id="richText"]').textContent =
      scenario.question || "Which expected salary band applies to you?";
    h.profile.applicationData = {
      salaryPreference: "custom",
      salaryCurrency: "USD",
      ...(scenario.hourly
        ? { salaryHourlyRange: "50-70" }
        : {
            salaryBaseRange: "100000-120000",
            salaryTotalRange: "140000-160000",
          }),
    };
    const recognition = [];
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type !== "jobs:question-types") return send(message);
      recognition.push(message.fields[0].options.length);
      return {
        data: {
          types: Object.fromEntries(
            message.fields.map(({ fieldId }) => [
              fieldId,
              {
                type: "salary_expectation",
                parameters: { period: scenario.period || "unspecified" },
              },
            ]),
          ),
        },
      };
    };
    await h.w.JobsAutomatic.advance({
      root: h.root,
      profile: h.profile,
      action: "fill",
      resolveAnswers: h.w.JobsAnswerResolver.resolve,
    });
    assert.deepEqual(recognition, [0, 2]);
    assert.equal(button.nextElementSibling.value, scenario.value);
    assert.equal(h.requests.length, scenario.calls);
    assert.equal(h.w.JobsAIReview.pending(), !scenario.value);
    if (scenario.hourly) {
      const view = h.w.document.getElementById("jobs-ai-review")?.shadowRoot;
      assert.match(
        view?.querySelector(".input-hint")?.textContent ?? "",
        /没有与这道题同周期的薪资/,
      );
    }
    if (!scenario.calls) {
      const notes = h.events.map(([event]) => event);
      assert.ok(notes.includes("auto_options_ready"));
      assert.ok(
        notes.indexOf("auto_known_answer_applied") >
          notes.indexOf("auto_options_ready"),
      );
    }
    assert.equal(h.clicks(), 0);
  });
}

test("Workday supplements unmarked questionnaire fields across control types only within the question step", async () => {
  const h = setup();
  try {
    const page = h.root.firstElementChild;
    page.setAttribute("data-automation-id", "applyFlowSecondaryQuestionsPage");
    const button = page.querySelector("#q2");
    page.replaceChildren(button.parentElement);
    button.removeAttribute("aria-label");
    button.removeAttribute("aria-invalid");
    page.querySelector('[data-automation-id="inputAlert"]').remove();
    page.insertAdjacentHTML(
      "beforeend",
      `<label>Question 3<textarea></textarea></label>
       <fieldset><legend>Question 4</legend>
         <label><input type="radio" name="q4" value="yes">Yes</label>
         <label><input type="radio" name="q4" value="no">No</label>
       </fieldset>`,
    );
    h.root.insertAdjacentHTML(
      "beforeend",
      "<label>Outside questionnaire<textarea></textarea></label>",
    );
    await h.w.JobsAutomatic.advance({
      root: h.root,
      profile: h.profile,
      action: "fill",
      resolveAnswers: async () => [],
    });
    const fields = h.requests.flatMap((request) => request.fields);
    assert.deepEqual(fields.map((field) => field.question).sort(), [
      "Question 2",
      "Question 3",
      "Question 4",
    ]);
    assert.ok(fields.every((field) => field.required === false));
    assert.equal(page.querySelector("textarea").value, "No");
    assert.equal(page.querySelector("input:checked")?.value, "no");
    assert.equal(button.textContent, "No");
    assert.equal(button.nextElementSibling.value, "no-id");
  } finally {
    h.close();
  }
});

test("confirmation hands an unreadable field back without navigation while status follows its later answer", async () => {
  const h = setup();
  try {
    h.root.innerHTML =
      '<label for="missing">Required detail*</label><input id="missing" required><label for="kept">Existing detail</label><input id="kept" value="fixture">';
    const observed = h.w.JobsAutomatic.observe({
      setMessage: (message) => h.messages.push(message),
      getProfile: async () => h.profile,
    });
    const profile = await observed.getProfile();
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) =>
      message.type === "jobs:auto-answers"
        ? {
            data: {
              answers: message.fields.map((f) => ({
                fieldId: f.fieldId,
                state: "needs_input",
                value: null,
                source: "unknown",
              })),
            },
          }
        : send(message);
    await h.w.JobsAutomatic.advance({
      root: h.root,
      profile,
      action: "fill",
      setMessage: observed.setMessage,
    });
    const input = h.root.querySelector("#missing");
    input.disabled = true;
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.w.JobsAIReview.remoteState(h.root), null);
    h.root.append(h.w.document.createElement("span"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.messages.at(-1), "complete-required");
    input.disabled = false;
    input.value = "Fixture response";
    input.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.clicks(), 0);
    assert.equal(await h.w.JobsAIReview.confirm(), false);
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(h.messages.at(-1), "page-complete");
    assert.equal(h.root.querySelector("#kept").value, "fixture");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

// Structure observed on GM's Voluntary Disclosures page: a labelled outer
// fieldset, an inner ethnicityMulti-CheckboxGroup, and aria-required on every
// checkbox. These options are one multi-select question, not eight yes/no facts.
function gmDisclosures(selected = [1]) {
  const h = setup();
  const labels = [
    "American Indian or Alaska Native",
    "Asian",
    "Black or African American",
    "Hispanic or Latino",
    "I do not wish to answer.",
    "Native Hawaiian or Other Pacific Islander",
    "Two or More Races",
    "White",
  ];
  h.root.innerHTML = `<div data-automation-id="formField-ethnicityMulti"><fieldset><legend><label>What is / are your race(s) / ethnicity(ies)?<abbr aria-hidden="true">*</abbr></label></legend><div>
 <fieldset data-automation-id="ethnicityMulti-CheckboxGroup" id="personalInfoUS--ethnicityMulti" aria-required="true"><div role="grid"><div role="row">
 ${labels.map((label, index) => `<div role="gridcell"><input id="race${index}" type="checkbox" aria-required="true" ${selected.includes(index) ? "checked" : ""}><label for="race${index}">${label} (United States of America)</label></div>`).join("")}
 </div></div></fieldset></div></fieldset></div>
 <div data-automation-id="formField-gender"><div data-automation-id="richText">What is your gender?</div><button aria-haspopup="listbox" id="gender">Male</button></div>
 <div data-automation-id="formField-veteran"><div data-automation-id="richText">What is your veteran status?*</div><button aria-haspopup="listbox" id="veteran" aria-label="Veteran Required">I AM NOT A VETERAN</button></div>
 <label for="consent">Consent*</label><input id="consent" type="checkbox" checked required><button id="next" type="button">Save and Continue</button>`;
  h.root.querySelector("#next").onclick = () => h.events.push(["fixture_next"]);
  return h;
}

test("GM answered race group is one completed question and continues once with zero AI requests or checkbox changes", async () => {
  const h = gmDisclosures();
  try {
    const reader = h.w.JobsControlFields.create(h.w.document, () => h.root),
      rows = reader.scan();
    assert.equal(rows.length, 4);
    assert.equal(rows[0].public.type, "select-multiple");
    assert.equal(rows[0].public.options.length, 8);
    assert.equal(
      rows[0].public.question,
      "What is / are your race(s) / ethnicity(ies)?*",
    );
    assert.equal(rows[0].public.required, true);
    assert.equal(rows[0].public.filled, true);
    assert.equal(rows[0].public.invalid, false);
    assert.equal(
      reader.response(rows[0]).response,
      "Asian (United States of America)",
    );
    assert.equal(reader.state().ready, true);
    assert.equal(
      rows.filter((row) => h.w.JobsControlFields.needsAnswer(row.public))
        .length,
      0,
    );
    let edits = 0;
    h.root.addEventListener("change", () => edits++);
    assert.equal(
      await h.w.JobsAutomatic.advance({
        root: h.root,
        profile: h.profile,
        action: "next",
        selector: "#next",
      }),
      true,
    );
    assert.equal(h.requests.length, 0);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(edits, 0);
    assert.equal(
      h.events.filter(([name]) => name === "fixture_next").length,
      1,
    );
    assert.deepEqual(
      [...h.root.querySelectorAll('[id^="race"]:checked')].map(
        (node) => node.id,
      ),
      ["race1"],
    );
  } finally {
    h.close();
  }
});

test("GM truly blank required race group produces one question with eight options rather than eight boolean questions", async () => {
  const h = gmDisclosures([]);
  try {
    const original = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type !== "jobs:auto-answers") return original(message);
      h.requests.push(message);
      return {
        data: {
          answers: message.fields.map((field) => ({
            fieldId: field.fieldId,
            state: "needs_input",
            value: null,
            reason: "No confirmed choice",
          })),
        },
      };
    };
    assert.equal(
      await h.w.JobsAutomatic.advance({
        root: h.root,
        profile: h.profile,
        action: "fill",
        resolveAnswers: async () => [],
      }),
      false,
    );
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].fields.length, 1);
    assert.equal(h.requests[0].fields[0].type, "select-multiple");
    assert.equal(h.requests[0].fields[0].options.length, 8);
    assert.equal(h.root.querySelectorAll('[id^="race"]:checked').length, 0);
  } finally {
    h.close();
  }
});

test("Workday grouped choices do not swallow separate consent boxes or suppress actual group validation", () => {
  const h = gmDisclosures();
  try {
    h.root.querySelector("#consent").checked = false;
    const reader = h.w.JobsControlFields.create(h.w.document, () => h.root),
      rows = reader.scan();
    assert.equal(rows[3].public.type, "checkbox");
    assert.equal(rows[3].public.filled, false);
    assert.equal(reader.state().ready, false);
    h.root.querySelector("#consent").checked = true;
    h.root
      .querySelector('[data-automation-id="ethnicityMulti-CheckboxGroup"]')
      .setAttribute("aria-invalid", "true");
    assert.equal(reader.scan()[0].public.invalid, true);
    assert.equal(reader.state().ready, false);
  } finally {
    h.close();
  }
});

test("Workday recovers a delayed questionnaire rollback once before writing the next answer", async (t) => {
  const h = setup();
  t.after(h.close);
  const page = h.root.firstElementChild;
  const first = page.querySelector("#q2"),
    next = page.querySelector("#q3");
  page.replaceChildren(first.parentElement, next.parentElement);
  const order = [];
  h.w.document.addEventListener(
    "click",
    (event) => {
      if (!event.target.matches('[role="option"]')) return;
      const button = page.querySelector("[aria-controls]");
      order.push(button.id);
      if (order.length === 1)
        h.w.setTimeout(() => {
          first.firstElementChild.textContent = "Select One";
          first.nextElementSibling.value = "";
        }, 610);
    },
    true,
  );
  await h.w.JobsAutomatic.advance({
    root: h.root,
    profile: h.profile,
    action: "fill",
    resolveAnswers: async () => [],
  });
  assert.deepEqual(order, ["q2", "q2", "q3"]);
  assert.equal(first.textContent, "No");
  assert.equal(next.textContent, "No");
  assert.equal(h.requests.length, 1);
});

test("Workday waits for a late definition and hands off a second rollback", async (t) => {
  const h = setup();
  t.after(h.close);
  const page = h.root.firstElementChild,
    button = page.querySelector("#q2");
  page.replaceChildren(button.parentElement);
  let writes = 0;
  const state = (pending, revision) =>
    h.w.document.documentElement.setAttribute(
      "data-jobs-form-commit",
      JSON.stringify({ pending, revision, failed: false }),
    );
  state(0, 0);
  h.w.document.addEventListener(
    "click",
    (event) => {
      if (!event.target.matches('[role="option"]')) return;
      writes++;
      if (writes === 1) h.w.setTimeout(() => state(1, 1), 100);
      h.w.setTimeout(
        () => {
          button.firstElementChild.textContent = "Select One";
          button.nextElementSibling.value = "";
          state(0, 2);
        },
        writes === 1 ? 950 : 150,
      );
    },
    true,
  );
  await h.w.JobsAutomatic.advance({
    root: h.root,
    profile: h.profile,
    action: "fill",
    resolveAnswers: async () => [],
  });
  assert.equal(writes, 2);
  assert.equal(h.w.JobsAIReview.pending(), true);
  assert.equal(h.clicks(), 0);
});
