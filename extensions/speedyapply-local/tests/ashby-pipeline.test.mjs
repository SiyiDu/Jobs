import { fixtureReply } from "./helpers/fixture-provider.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { inspectAnswerers } from "./helpers/one-answerer.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";

const read = (path) =>
  readWithDependencies(new URL("../" + path, import.meta.url), "utf8");
const scripts = await Promise.all(
  [
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "ashby-controls",
    "legacy-select-controls",
    "aria-controls",
    "form-pipeline",
    "answer-memory",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) => read("src/custom/" + name + ".js")),
);
const shared = await Promise.all(
  ["dom-controls", "answer-helpers"].map((name) =>
    read("source/content/shared/" + name + ".js"),
  ),
);
const adapter = await read("source/content/adapters/ashby.js");
const profile = {
  profileName: "Fixture",
  nameData: { firstName: "Ada", lastName: "Lovelace" },
  contactData: { email: "ada@example.test", phoneNumber: "5550100" },
  addressData: {
    country: "United States",
    city: "Boston",
    state: "Massachusetts",
  },
  websiteData: { linkedin: "https://linkedin.example/ada" },
  educationData: [],
  jobData: [],
  employmentData: { eligibilityUS: true, sponsorship: false },
  resumeData: {},
};
const entry = (id, title, control) =>
  `<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title" for="${id}">${title}</label>${control}</div>`;
const form = `<form aria-labelledby="job-application-form"><div class="ashby-application-form-section-container">
  ${entry("_systemfield_name", "Name *", '<input id="_systemfield_name" type="text" required>')}
  ${entry("_systemfield_email", "Email *", '<input id="_systemfield_email" type="email" required>')}
  ${entry("phone", "Phone", '<input id="phone" type="tel">')}
  <div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">LinkedIn</label><input id="linkedin" type="text"></div>
  <fieldset class="ashby-application-form-field-entry"><legend class="ashby-application-form-question-title">Will you be able to work onsite? *</legend>
    <label><input type="radio" name="onsite" value="a" required>Yes, I am able to work onsite</label><label><input type="radio" name="onsite" value="b">No</label></fieldset>
  ${entry("why", "Why do you want to join? *", '<textarea id="why" required></textarea>')}
  <button type="submit" class="ashby-application-form-submit-button">Submit Application</button>
</div></form>`;

function fixture(t, saved = [], values = {}) {
  const dom = new JSDOM("<!doctype html>" + form, {
      url: "https://jobs.ashbyhq.com/example/1b2c3d4e-0000-4000-8000-000000000000/application",
      runScripts: "outside-only",
    }),
    w = dom.window,
    doc = w.document;
  const requests = [],
    notes = [],
    traces = [],
    phases = [],
    stops = [];
  let submits = 0;
  w.chrome = {
    runtime: {
      id: "test",
      sendMessage: withQuestionTypes(async (message) => {
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          requests.push(message);
          return {
            data: {
              answers: message.fields.map((field) =>
                fixtureReply(w.JobsProfileAnswers, field, profile, {
                  text: "The mission and the team.",
                  values: {
                    "Will you be able to work onsite":
                      "Yes, I am able to work onsite",
                    "Preferred team": "Platform",
                    ...values,
                  },
                }),
              ),
            },
          };
        }
        return {};
      }),
    },
  };
  w.JobsDiagnostics = {
    note: (type, node, detail) => notes.push({ type, detail }),
    trace: (node, entry) => traces.push(entry),
    perform: (operation, target, run) => run(),
  };
  for (const code of [...scripts, ...shared]) w.eval(code);
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });
  w.eval(adapter);
  installAnswerResolver(w, saved);
  const answerers = inspectAnswerers(w);
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
    configurable: true,
  });
  // Page chrome outside this pipeline.
  Object.assign(w, {
    jobsReportJobTitle: async () => false,
    jobsMountManualAnswerControls: async () => {},
    jobsFormatCityRegion: (address) => address.city + ", " + address.state,
    jobsUploadResume: () => null,
  });
  doc.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  t.after(() => {
    w.jobsFindAllXPath = () => [w.document];
    for (const stop of stops) stop();
    w.close();
  });
  const run = (autoSubmit) =>
    w.ashbyRunApplication({
      setMessage: (message) => phases.push(message),
      getProfile: async () => profile,
      autofillSettings: {
        autoSubmit,
        saveResponses: false,
        saveApplications: false,
      },
      ctx: { onInvalidated: (stop) => stops.push(stop) },
    });
  const until = async (check, label) => {
    for (let i = 0; i < 250 && !check(); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert(check(), label + JSON.stringify({ phases, notes, requests }));
  };
  return {
    w,
    answerers,
    doc,
    requests,
    notes,
    traces,
    phases,
    run,
    until,
    submits: () => submits,
    value: (id) => doc.getElementById(id).value,
  };
}

function locationField(f, { title, description = "" }) {
  f.doc
    .querySelector(".ashby-application-form-section-container")
    .insertAdjacentHTML(
      "afterbegin",
      entry(
        "_systemfield_location",
        title,
        `<p>${description}</p><div><input id="_systemfield_location" role="combobox" aria-haspopup="listbox" aria-expanded="false" required><button type="button">Toggle</button></div>`,
      ),
    );
  const input = f.doc.getElementById("_systemfield_location");
  const selected = [];
  const open = () => {
    const old = f.doc.getElementById("location-options");
    if (old) return;
    const list = f.doc.createElement("div");
    list.id = "location-options";
    list.setAttribute("role", "listbox");
    for (const label of [
      "Boston, Massachusetts, United States",
      "United States",
      "Canada",
    ]) {
      const option = f.doc.createElement("div");
      option.setAttribute("role", "option");
      option.textContent = label;
      option.addEventListener("click", () => {
        selected.push(label);
        input.value = label;
        input.setAttribute("aria-expanded", "false");
        list.remove();
      });
      list.append(option);
    }
    f.doc.querySelector("form").append(list);
    input.setAttribute("aria-controls", list.id);
    input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("input", open);
  input.parentElement.querySelector("button").addEventListener("click", open);
  return { input, selected };
}

test("Ashby location captions use their descriptions before choosing a Profile address", async (t) => {
  for (const [title, description, expected] of [
    ["Location", "Country you're currently residing in", "United States"],
    [
      "Preferred location",
      "Choose the country where you would like to work",
      "Canada",
    ],
  ]) {
    const f = fixture(t, [], { [title]: expected });
    const { input, selected } = locationField(f, { title, description });
    await f.run(false);
    await f.until(() => f.phases.includes("ready-submit"), "form completes");
    assert.deepEqual(selected, [expected], "never selects the city first");
    const sent = f.requests
      .flatMap((request) => request.fields)
      .filter((field) => field.question === title);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].description, description);
    assert.equal(f.w.JobsFormPipeline.outcome(input).by, "ai");
    assert.equal(f.submits(), 0);
    f.answerers.check(f.doc.querySelector("form"));
  }
});

test("Ashby explicit city location still uses the shared Profile rule without an AI request", async (t) => {
  const f = fixture(t);
  const { input, selected } = locationField(f, { title: "Location (City)" });
  await f.run(false);
  await f.until(() => f.phases.includes("ready-submit"), "form completes");
  assert.deepEqual(selected, ["Boston, Massachusetts, United States"]);
  assert.equal(f.w.JobsFormPipeline.outcome(input).by, "rule");
  assert(
    !f.requests.some((request) =>
      request.fields.some((field) => field.question === "Location (City)"),
    ),
  );
  f.answerers.check(f.doc.querySelector("form"));
});

test("an AI city and state query commits the country-qualified search result", async (t) => {
  const title = "Current Location";
  const query = "Boston, Massachusetts";
  const f = fixture(t, [], { [title]: query });
  const { input, selected } = locationField(f, {
    title,
    description: "Choose your place of residence for scheduling.",
  });
  await f.run(false);
  await f.until(() => f.phases.includes("ready-submit"), "place committed");
  const sent = f.requests.flatMap((request) => request.fields);
  assert(
    sent.some(
      (field) => field.question === title && field.type === "search-choice",
    ),
  );
  assert.deepEqual(selected, [query + ", United States"]);
  assert.equal(f.w.JobsFormPipeline.outcome(input).by, "ai");
  assert.equal(f.submits(), 0);
});

const onsite = "Will you be able to work onsite?";
test("new candidates reach the closed-choice fallback when the open picker aria-hides its instructions", async (t) => {
  const title = "Current Location";
  const description = "Select your residence for scheduling.";
  const selectedLabel = "Boston, Massachusetts, United States";
  const replies = { [title]: "Boston MA" };
  const f = fixture(t, [], replies);
  const { input, selected } = locationField(f, { title, description });
  const help = input
    .closest(".ashby-application-form-field-entry")
    .querySelector("p");
  input.addEventListener("input", () => {
    if (input.getAttribute("aria-expanded") === "true") {
      help.setAttribute("aria-hidden", "true");
      replies[title] = selectedLabel;
    }
  });
  await f.run(false);
  await f.until(() => f.phases.includes("ready-submit"), "candidate chosen");
  const fields = f.requests
    .flatMap((request) => request.fields)
    .filter((field) => field.question === title);
  assert.deepEqual(
    fields.map((field) => [field.type, field.description]),
    [
      ["search-choice", description],
      ["combobox", description],
    ],
  );
  assert.equal(fields[0].options.length, 0);
  assert.deepEqual(
    Array.from(fields[1].options, (option) => option.label),
    [selectedLabel, "United States", "Canada"],
  );
  assert.deepEqual(selected, [selectedLabel]);
  assert.equal(f.submits(), 0);
});

test("an Ashby form fills in one pipeline run: bindings, rule answers with the Yes/No policy, then AI for the gap", async (t) => {
  const f = fixture(t, [
    {
      origin: "person",
      question: onsite,
      response: "Yes",
      keywords: ["onsite"],
      appearances: 1,
    },
  ]);
  await f.run(false);
  await f.until(
    () => f.phases.includes("ready-submit"),
    "the single run reaches ready-submit",
  );
  assert.equal(f.value("_systemfield_name"), "Ada Lovelace");
  assert.equal(f.value("_systemfield_email"), "ada@example.test");
  assert.equal(f.value("phone"), "5550100");
  assert.equal(f.value("linkedin"), "https://linkedin.example/ada");
  assert.equal(
    f.doc.querySelector('input[name="onsite"]:checked')?.value,
    "a",
    "an exact saved Yes selects the unique Yes option",
  );
  assert.equal(f.value("why"), "The mission and the team.");
  assert.equal(f.requests.length, 1);
  assert.equal(
    f.notes.filter((note) => note.type === "auto_step_started").length,
    1,
  );
  assert(
    f.traces.some(
      (entry) =>
        entry.source === "binding:name" && entry.result === "committed",
    ),
  );
  assert.equal(f.submits(), 0);
  f.answerers.check(f.doc.querySelector("form"));
});

test("with Auto-Submit the Ashby run submits once, without the old fixed delay", async (t) => {
  const f = fixture(t, [
    {
      origin: "person",
      question: onsite,
      response: "Yes",
      keywords: ["onsite"],
      appearances: 1,
    },
  ]);
  await withFixtureClock(f.w, async () => {
    const submitted = new Promise((resolve) =>
      f.doc.addEventListener("submit", resolve, { once: true }),
    );
    const start = f.w.Date.now();
    await f.run(true);
    await submitted;
    await new Promise((resolve) => f.w.setTimeout(resolve, 300));
    assert(f.w.Date.now() - start < 4000);
  });
  assert.equal(f.submits(), 1);
  f.answerers.check(f.doc.querySelector("form"));
  assert.equal(
    f.notes.filter((note) => note.type === "auto_step_started").length,
    1,
  );
});

test("Ashby optional keyword memory stays blank while the exact saved question fills", async (t) => {
  const f = fixture(t, [
    {
      origin: "person",
      question: onsite,
      response: "Yes",
      keywords: ["onsite"],
      appearances: 1,
    },
    {
      origin: "person",
      keywords: ["favorite"],
      response: "Python",
      appearances: 1,
    },
    {
      origin: "person",
      question: "Preferred team",
      keywords: ["team"],
      response: "Platform",
      appearances: 1,
    },
  ]);
  f.doc
    .querySelector(".ashby-application-form-section-container")
    .insertAdjacentHTML(
      "afterbegin",
      entry("favorite", "Favorite tool", '<input id="favorite">') +
        entry("team", "Preferred team", '<input id="team">'),
    );
  await f.run(false);
  await f.until(() => f.phases.includes("ready-submit"), "form completes");
  assert.equal(f.value("favorite"), "");
  assert.equal(f.value("team"), "Platform");
  assert(
    f.requests.some((request) =>
      request.fields.some(
        (field) => field.question === "Favorite tool" && !field.required,
      ),
    ),
  );
  f.answerers.check(f.doc.querySelector("form"));
});

test("manual Ashby refill uses the same single run without submitting", async (t) => {
  const f = fixture(t, [
    {
      origin: "person",
      question: onsite,
      response: "Yes",
      keywords: ["onsite"],
      appearances: 1,
    },
  ]);
  let refill;
  f.w.JobsPageSession = {
    setAutofill: (callback) => {
      refill = callback;
    },
  };
  await f.run(false);
  await f.until(
    () => f.phases.includes("ready-submit"),
    "initial form completes",
  );
  f.doc.querySelector("#why").value = "";
  await refill();
  assert.equal(f.value("why"), "The mission and the team.");
  assert.equal(f.submits(), 0);
  assert.equal(
    f.notes.filter((note) => note.type === "auto_step_started").length,
    2,
  );
});
