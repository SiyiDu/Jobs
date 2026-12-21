import { fixtureReply } from "./helpers/fixture-provider.mjs";

import { inspectAnswerers } from "./helpers/one-answerer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { withQuestionTypes } from "./helpers/question-types.mjs";
const pageSource = await formSource(["source/content/adapters/workday.js"], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

const profile = {
  profileName: "Fixture",
  nameData: { firstName: "Ada", lastName: "Lovelace" },
  addressData: { country: "United States" },
  employmentData: { eligibilityUS: true, sponsorship: false },
  educationData: [],
  jobData: [],
  websiteData: {},
  resumeData: {},
};

test("Workday declarations wait for country and preferred-name redraws; saveResponses excludes only decided fields", async (t) => {
  const w = new JSDOM(
    '<form data-automation-id="applyFlowMyInfoPage"><label>Country<button type="button" data-automation-id="countryDropdown" aria-haspopup="listbox">Select One</button></label></form>',
    {
      url: "https://fixture.myworkdayjobs.com/en-US/careers/job/Role_R1/apply",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  const root = w.document.querySelector("form"),
    notes = [],
    p = {
      ...profile,
      nameData: {
        firstName: "Ada",
        lastName: "Lovelace",
        preferredName: true,
        preferredFirstName: "Augusta",
      },
      contactData: {},
    };
  w.chrome = {
    runtime: {
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile: p } };
        return {
          data: {
            answers: (message.fields || []).map((field) =>
              fixtureReply(w.JobsProfileAnswers, field, p),
            ),
          },
        };
      }),
    },
  };
  w.JobsDiagnostics = { note: (...args) => notes.push(args), trace() {} };
  w.eval(pageSource);
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });

  const inspected = inspectAnswerers(w);
  const country = root.querySelector("button");
  let opens = 0;
  country.onclick = () => {
    opens++;
    country.setAttribute("aria-controls", "countries");
    root.insertAdjacentHTML(
      "beforeend",
      '<ul id="countries" role="listbox"><li role="option">United States</li></ul>',
    );
    root.querySelector("li").onclick = () => {
      country.textContent = "United States";
      root.querySelector("ul").remove();
      country.removeAttribute("aria-controls");
      root.insertAdjacentHTML(
        "beforeend",
        '<label>First name<input id="name--legalName--firstName" required></label><label>Last name<input id="name--legalName--lastName" required></label><label>Preferred name<input type="checkbox" id="name--preferredCheck"></label><div data-automation-id="formField-auth"><label>Are you authorized to work in the United States?<input id="auth" required></label></div><label>Personal note<input id="manual"></label>',
      );
      root.querySelector("#name--preferredCheck").onclick = () =>
        root.insertAdjacentHTML(
          "beforeend",
          '<div id="Preferred-Name-section"><label>Preferred first name<input id="name--preferredName--firstName" required></label><label>Preferred last name<input id="name--preferredName--lastName" required></label></div>',
        );
    };
  };
  w.jobsMountManualAnswerControls = async () => {};
  assert.equal(
    await w.JobsAutomatic.advance({
      root,
      profile: p,
      action: "fill",
      resolveAnswers: w.JobsAnswerResolver.resolve,
      fill: async (current) => {
        await w.workdayFillInformationPage(p, current);
        await w.workdayFillQuestionnaire("//form", {});
      },
    }),
    true,
    JSON.stringify(notes),
  );
  assert.equal(opens, 1);
  assert.equal(
    root.querySelector("#name--preferredName--firstName").value,
    "Augusta",
  );
  assert.equal(root.querySelector("#auth").value, "Yes");
  inspected.check(root);
  assert.equal(inspected.visits.has(country), false);
  const handlers = {},
    saved = [],
    add = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, listener, ...args) => {
    handlers[type] = listener;
    return add(type, listener, ...args);
  };
  w.pageSessionState.profile = p;
  w.JobsAnswerMemory.start(
    w.document,
    true,
    (rows) => saved.push(...rows),
    () => root,
  );
  root.querySelector("#manual").value = "A manual answer";
  for (const target of root.querySelectorAll("input"))
    handlers.change({ type: "change", isTrusted: true, target });
  w.JobsAnswerMemory.flush();
  await Promise.resolve();
  assert.deepEqual(
    Array.from(saved, (item) => item.response),
    ["A manual answer"],
  );
});
