import { formSource } from "./helpers/fixture.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";

import { runAnswerStage } from "./helpers/answer-stage.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { questionTypeRuntime } from "./helpers/question-types.mjs";

const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: "https://jobs.ashbyhq.com/test",
  runScripts: "outside-only",
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { default: React, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");
const h = React.createElement;
const pageSource = await formSource(["ashby-controls"]);
window.eval(pageSource);
window.resolveProfile = window.JobsAnswerResolver.resolve;
const profile = (eligibilityUS, sponsorship) => ({
  addressData: { country: "United States" },
  employmentData: { eligibilityUS, sponsorship },
  websiteData: {},
  nameData: { firstName: "", lastName: "" },
});

const referral = "How did you hear about Gecko?";

function Radios({ question, options = ["Yes", "No"] }) {
  const [value, setValue] = React.useState(null);
  const name = React.useId();
  return h(
    "fieldset",
    { className: "ashby-application-form-input-radio-group" },
    h(
      "label",
      { className: "ashby-application-form-question-title" },
      question,
    ),
    options.map((answer, index) =>
      h(
        "div",
        { key: answer },
        h(
          "span",
          null,
          h("input", {
            type: "radio",
            name,
            id: `${name}-${index}`,
            checked: value === answer,
            onChange: () => flushSync(() => setValue(answer)),
          }),
        ),
        h("label", { htmlFor: `${name}-${index}` }, answer),
      ),
    ),
    h("output", { hidden: true }, value ?? "unanswered"),
  );
}

function Dropdown({
  initial = "",
  options = ["Friend or Referral", "LinkedIn Jobs"],
  question = referral,
}) {
  const [value, setValue] = React.useState(initial);
  const [open, setOpen] = React.useState(false);
  const [committed, setCommitted] = React.useState(initial);
  return h(
    "fieldset",
    null,
    h(
      "label",
      { className: "ashby-application-form-question-title" },
      question,
    ),
    h(
      "div",
      null,
      h("input", {
        role: "combobox",
        value,
        "aria-expanded": open,
        "aria-controls": open ? "referral-options" : undefined,
        onChange: (e) => setValue(e.target.value),
      }),
      h(
        "button",
        { type: "button", onClick: () => flushSync(() => setOpen(!open)) },
        "Toggle",
      ),
    ),
    open &&
      h(
        "div",
        { role: "listbox", id: "referral-options" },
        options.map((answer) =>
          h(
            "div",
            {
              key: answer,
              role: "option",
              "aria-selected": committed === answer,
              onClick: () =>
                flushSync(() => {
                  setValue(answer);
                  setCommitted(answer);
                  setOpen(false);
                }),
            },
            answer,
          ),
        ),
      ),
    h("output", { hidden: true }, committed || "unanswered"),
  );
}
async function fixture(element, run) {
  const root = createRoot(document.getElementById("root"));
  window.testResponses = [];
  try {
    await act(() => root.render(element));
    await run(document.getElementById("root"));
  } finally {
    await act(() => root.unmount());
  }
}

test("native setter updates real React state: direct value + input reproduces the empty-state bug", async () => {
  function Form() {
    const [value, setValue] = React.useState("");
    const [blurred, setBlurred] = React.useState(false);
    return h(
      "div",
      null,
      h("input", {
        "aria-label": "First Name",
        value,
        onChange: (e) => setValue(e.target.value),
        onBlur: () => setBlurred(true),
      }),
      h("output", { hidden: true }, JSON.stringify({ value, blurred })),
    );
  }
  await fixture(h(Form), async (root) => {
    const input = root.querySelector("input");
    await act(() => {
      input.value = "Example";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    assert.equal(
      JSON.parse(root.querySelector("output").textContent).value,
      "",
    );
  });
  await fixture(h(Form), async (root) => {
    await act(() => chooseAnswer(root.querySelector("input"), "Example"));
    assert.deepEqual(JSON.parse(root.querySelector("output").textContent), {
      value: "Example",
      blurred: true,
    });
  });
});

test("only the combobox-owned listbox is eligible; never a stray matching popup or submit", async () => {
  const question = "Which contact channel did the referrer use?";
  await fixture(
    h(
      "div",
      null,
      h(Dropdown, { question, options: ["Other"] }),
      h(
        "div",
        { role: "listbox", id: "unrelated" },
        h("div", { role: "option" }, "Friend or Referral"),
      ),
      h("button", { type: "submit" }, "Submit Application"),
    ),
    async (root) => {
      let submits = 0;
      root
        .querySelector('[type="submit"]')
        .addEventListener("click", () => submits++);
      window.testResponses = [
        {
          origin: "person",
          question,
          keywords: ["hear about"],
          appearances: 1,
          response: "Friend or Referral",
        },
      ];
      await act(() =>
        runAnswerStage(window, {
          root: root,
          profile: profile(),
          replies: window.testResponses,
          resolveAnswers: window.resolveProfile,
        }),
      );
      assert.equal(root.querySelector("output").textContent, "unanswered");
      assert.equal(submits, 0);
    },
  );
});
test("verified full option selects the radio; an ambiguous short answer remains unanswered", async () => {
  for (const [options, expected] of [
    [
      [
        "Yes, I am able and willing to work in the office.",
        "No, I am unable to work in the office.",
      ],
      "Yes, I am able and willing to work in the office.",
    ],
    [
      [
        "Yes - previous intern",
        "Yes - previous employee",
        "No - never worked here",
      ],
      "unanswered",
    ],
  ])
    await fixture(
      h(Radios, { question: "Office willingness", options }),
      async (root) => {
        window.testResponses = [
          {
            origin: "person",
            question: "Office willingness",
            keywords: ["office"],
            appearances: 1,
            response: expected === "unanswered" ? "Yes" : expected,
          },
        ];
        await act(() =>
          runAnswerStage(window, {
            root: root,
            profile: profile(),
            replies: window.testResponses,
            resolveAnswers: window.resolveProfile,
          }),
        );
        assert.equal(root.querySelector("output").textContent, expected);
      },
    );
});

// Structure and wording observed on Sydecar. No applicant values, server state,
// or claim that this fixture reproduces the earlier bad write.
test("observed Sydecar referral remains empty when only applicant identity is known", async () => {
  const dom = new JSDOM(
    `<form aria-labelledby="job-application-form">
 <div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title" for="name">Full Name</label><div><input id="name" type="text"></div></div>
 <div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title" for="referral">If you were referred by someone, please list them here:</label><div><input placeholder="Type here..." name="referral" id="referral" type="text" class="ashby-application-form-input-text"></div></div>
 </form>`,
    {
      url: "https://jobs.ashbyhq.com/fixture/application",
      runScripts: "outside-only",
    },
  );
  const w = dom.window;
  try {
    const decisions = [];
    w.JobsDiagnostics = {
      note() {},
      answers: (_q, _a, rows) => decisions.push(...rows),
    };
    w.eval(pageSource);
    w.chrome = questionTypeRuntime();
    const resolve = w.JobsAnswerResolver.resolve;
    const profile = {
      nameData: { firstName: "Example", lastName: "Applicant" },
    };
    await runAnswerStage(w, {
      root: w.document.querySelector("form"),
      profile,
      resolveAnswers: resolve,
    });
    assert.equal(w.document.getElementById("name").value, "Example Applicant");
    assert.equal(w.document.getElementById("referral").value, "");
    assert.equal(decisions[1].status, "unmatched");
  } finally {
    w.close();
  }
});
