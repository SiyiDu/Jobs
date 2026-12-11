import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { tagFixture } from "./helpers/tag-fixtures.mjs";
const plain = (value) => JSON.parse(JSON.stringify(value));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, message) {
  for (let i = 0; i < 300; i++) {
    if (read()) return;
    await delay(10);
  }
  assert.fail(message);
}

test("sign-in fields are filled outside a run: text by CSS, XPath or function, a choice spec and a check; a missing field is skipped", async (t) => {
  const p = await adapterPage(t, {
    html: `<form><label>Email<input id="email"></label><label>Code<input id="code"></label>
    <label>Country<select id="country"><option value="">Select</option><option>Canada</option><option>United States</option></select></label>
    <label><input type="checkbox" id="terms">Keep me signed in</label></form>`,
  });
  await p.w.jobsFillAccount([
    { find: "#email", value: "applicant@example.test" },
    { find: "//input[@id='code']", value: "fixture-value" },
    {
      find: () => p.doc.getElementById("country"),
      spec: p.w.JobsProfileAnswers.countrySpec("United States"),
    },
    { find: "#terms", checked: true },
    { find: "#missing", value: "ignored" },
  ]);
  assert.equal(p.value("#email"), "applicant@example.test");
  assert.equal(p.value("#code"), "fixture-value");
  assert.equal(p.value("#country"), "United States");
  assert.equal(p.doc.getElementById("terms").checked, true);
  assert.deepEqual(p.phases, [], "no run, rules or AI take part in sign-in");
});

test("a step navigates to Next, or submits on the last step, only when the person's settings allow it", async (t) => {
  const p = await adapterPage(t, {
    html: '<form><button id="next">Next</button><button id="submit">Submit</button></form>',
  });
  const step = (settings) =>
    plain(p.w.jobsStepNavigation(settings, "#next", "#submit"));
  assert.deepEqual(step({ autoClickNextPage: true }), {
    action: "next",
    stopBefore: "next",
    selector: "#next",
  });
  assert.deepEqual(step({ autoClickNextPage: false, autoSubmit: true }), {
    action: "fill",
    stopBefore: "next",
    selector: "#next",
  });
  p.doc.getElementById("next").remove();
  assert.deepEqual(step({ autoSubmit: true }), {
    action: "submit",
    stopBefore: "submit",
    selector: "#submit",
  });
  assert.deepEqual(step({ autoSubmit: false, autoClickNextPage: true }), {
    action: "fill",
    stopBefore: "submit",
    selector: "#submit",
  });
});

test("a checked binding sets a custom checkbox through its row setter and a native radio through its own choice", async (t) => {
  const p = await adapterPage(t, {
    html: `<form><div role="checkbox" id="agree" aria-checked="false" tabindex="0" aria-label="I agree to the terms"></div>
    <fieldset><legend>Preferred contact</legend><label><input type="radio" name="contact" value="email">Email</label><label><input type="radio" name="contact" value="phone">Phone</label></fieldset></form>`,
  });
  p.doc.getElementById("agree").addEventListener("click", (event) => {
    const node = event.currentTarget;
    node.setAttribute(
      "aria-checked",
      String(node.getAttribute("aria-checked") !== "true"),
    );
  });
  await p.fill((w) =>
    w.JobsFormPipeline.bind([
      { name: "agree", find: "#agree", checked: true },
      { name: "contact", find: "//input[@value='phone']", checked: true },
    ]),
  );
  assert.equal(
    p.doc.getElementById("agree").getAttribute("aria-checked"),
    "true",
  );
  assert.deepEqual(p.checked('input[name="contact"]'), ["phone"]);
  for (const name of ["agree", "contact"])
    assert(
      p.traces.some((entry) => entry.decider === "binding:" + name),
      name + " has its binding as decider",
    );
  // A second fill keeps what the page already holds rather than toggling it off.
  await p.fill((w) =>
    w.JobsFormPipeline.bind([{ name: "agree", find: "#agree", checked: true }]),
  );
  assert.equal(
    p.doc.getElementById("agree").getAttribute("aria-checked"),
    "true",
  );
});

test("a free-text tag is its own option: the rule accepts the query or nothing is added", async () => {
  const f = tagFixture("seek");
  try {
    f.open();
    assert.equal(
      await f.controls.chooseFrom(
        f.editor,
        (labels) => (labels.includes("Rust") ? null : labels[0]),
        { query: "Rust" },
      ),
      null,
    );
    assert.deepEqual(plain(f.controls.value(f.editor)), []);
    assert.equal(
      await f.window.JobsControlFields.chooseSpec(
        f.editor,
        f.window.JobsProfileAnswers.skillSpec("Python"),
      ),
      f.editor,
    );
    assert.deepEqual(plain(f.controls.value(f.editor)), ["Python"]);
    assert.equal(
      await f.window.JobsControlFields.chooseSpec(
        f.editor,
        f.window.JobsProfileAnswers.skillSpec("C++"),
      ),
      f.editor,
      "a skill is appended",
    );
    assert.deepEqual(plain(f.controls.value(f.editor)), ["Python", "C++"]);
  } finally {
    f.close();
  }
});

test("Indeed demographic questions run as one page run: ordinary privacy consent and Profile rules, with no navigation", async (t) => {
  const p = await adapterPage(t, {
    site: "indeed",
    replies: [
      {
        question:
          "I agree to the privacy policy for processing my personal data",
        response: "Yes",
      },
    ],
    url: "https://smartapply.indeed.com/beta/indeedapply/form/demographic-questions/1",
    html: `<main><form>
    <div class="ia-Questions-item"><fieldset><legend>Gender</legend><label><input type="radio" name="gender" value="Female">Female</label><label><input type="radio" name="gender" value="Male">Male</label></fieldset></div>
    <div class="ia-Questions-item"><label><input type="checkbox" name="consent" required>I agree to the privacy policy for processing my personal data</label></div>
    <button type="button" id="continue">Continue</button></form></main>`,
  });
  let clicks = 0;
  p.doc.getElementById("continue").addEventListener("click", () => clicks++);
  const phases = [];
  p.w.indeedRunApplication({
    setMessage: (message) => phases.push(message),
    getProfile: async () => profile,
    autofillSettings: { saveResponses: false, saveApplications: false },
    ctx: { addEventListener() {} },
  });
  await until(
    () =>
      p.checked('input[name="gender"]').length &&
      p.doc.querySelector('input[name="consent"]').checked,
    "the run did not fill the page",
  );
  assert.deepEqual(p.checked('input[name="gender"]'), ["Male"]);
  assert(
    p.traces.some((entry) => entry.decider === "ai"),
    "the required consent passes through verified standing authority",
  );
  // The run ends with the page filled and no continuation of its own.
  await until(
    () =>
      phases.length > 1 &&
      !["in-progress", "checking", "ai-thinking", "ai-filling"].includes(
        phases.at(-1),
      ),
    "the run did not end",
  );
  assert.equal(clicks, 0, "the person continues");
});

test("the Indeed review page names the job that is recorded once the application is sent", async (t) => {
  const p = await adapterPage(t, {
    site: "indeed",
    replies: [
      {
        question:
          "I agree to the privacy policy for processing my personal data",
        response: "Yes",
      },
    ],
    url: "https://smartapply.indeed.com/beta/indeedapply/form/review",
    html: '<div class="ia-JobHeader"><h1>Research Engineer</h1><span>Example Labs - Boston, MA</span></div><script>window.data={"jk":"abc123"}</script>',
  });
  assert.deepEqual(plain(p.w.indeedReadAttempt("https://www.indeed.com")), {
    jobTitle: "Research Engineer",
    jobLink: "https://www.indeed.com/viewjob?jk=abc123",
    companyName: "Example Labs",
    companyLink: "https://www.indeed.com/cmp/Example-Labs",
  });
  p.doc.querySelector("script").remove();
  assert.equal(
    p.w.indeedReadAttempt("https://www.indeed.com"),
    undefined,
    "without the job key nothing is recorded",
  );
});

test("declared application controls honor independent settings and reread an enabled or replaced button", async (t) => {
  for (const [site, url, form] of [
    [
      "freshteam",
      "https://example.freshteam.com/jobs/1",
      '<div id="applicant-form" style="display: block;"><form>',
    ],
    [
      "pinpoint",
      "https://example.pinpointhq.com/postings/1/applications/new",
      '<form id="application-form">',
    ],
    [
      "indeed",
      "https://smartapply.indeed.com/beta/indeedapply/form/questions/1",
      "<main><form>",
    ],
  ]) {
    const p = await adapterPage(t, {
      site,
      url,
      html:
        form +
        '<button type="button">Save draft</button><button type="button" id="action">Continue</button></form>',
    });
    const root = p.doc.querySelector("form"),
      button = p.doc.getElementById("action");
    const flow = (settings) => p.w.jobsFormNavigation(site, root, settings);
    assert.equal(flow({ autoSubmit: true }).action, "fill");
    assert.equal(flow({ autoClickNextPage: true }).target, button);
    assert.equal(flow({ autoClickNextPage: true }).action, "next");
    const run = flow({ autoSubmit: true });
    button.textContent = "Submit application";
    if (site === "indeed") {
      assert.equal(run.resolveNavigation().action, "fill");
      p.w.history.pushState({}, "", "/beta/indeedapply/form/review");
    }
    assert.equal(run.resolveNavigation().action, "submit");
    assert.equal(flow({ autoClickNextPage: true }).action, "fill");
    button.replaceWith(button.cloneNode(true), button.cloneNode(true));
    assert.equal(run.resolveNavigation().action, "fill");
    if (site !== "indeed") {
      root.insertAdjacentHTML(
        "beforeend",
        '<button type="button">Next</button>',
      );
      assert.equal(
        flow({ autoClickNextPage: true, autoSubmit: true }).action,
        "fill",
      );
    }
  }
});

test("Indeed routes a questionnaire to Next and a review to Submit through the actual guarded form run", async (t) => {
  for (const [stage, label, settings, clicksExpected] of [
    [
      "questions/1",
      "Continue",
      { autoClickNextPage: true, autoSubmit: false },
      1,
    ],
    [
      "review",
      "Submit application",
      { autoClickNextPage: false, autoSubmit: true },
      1,
    ],
    [
      "review",
      "Submit application",
      { autoClickNextPage: true, autoSubmit: false },
      0,
    ],
  ]) {
    const p = await adapterPage(t, {
      site: "indeed",
      url: "https://smartapply.indeed.com/beta/indeedapply/form/" + stage,
      html:
        '<div class="ia-JobHeader"><h1>Engineer</h1><span>Example</span></div><script>{"jk":"abc123"}</script><main><form><div class="ia-Questions-item">' +
        (stage === "questions/1"
          ? '<label>Email<input value="person@example.test"></label>'
          : "") +
        '</div><button type="button">' +
        label +
        "</button></form></main>",
    });
    let clicks = 0;
    p.doc.querySelector("button").onclick = () => clicks++;
    await p.w.indeedRunApplication({
      getProfile: async () => profile,
      setMessage() {},
      autofillSettings: settings,
      ctx: { addEventListener() {} },
    });
    if (clicksExpected)
      await until(() => clicks > 0, stage + " did not advance");
    assert.equal(clicks, clicksExpected);
  }
});

for (const acknowledged of [false, true])
  test(`Freshteam waits for its resume before filling or submitting: ${acknowledged}`, async (t) => {
    const p = await adapterPage(t, {
      site: "freshteam",
      url: "https://example.freshteam.com/jobs/1",
      waitCap: 60,
      html: `<div id="applicant-form" style="display: block;"><form>
        <input type="file" id="uploadFile"><label id="uploadValue"></label>
        <label>First name<input id="applicant_lead_attributes[first_name]"></label>
        <button type="button">Submit application</button></form></div>`,
    });
    const current = {
      ...profile,
      resumeData: { fileName: "fixture.pdf", resumeBase64: "JVBERg==" },
    };
    const first = p.doc.querySelector("label input");
    let clicks = 0,
      uploads = 0;
    p.doc.querySelector("button").onclick = () => clicks++;
    const send = p.w.chrome.runtime.sendMessage;
    p.w.chrome.runtime.sendMessage = async (message) =>
      message.type === "jobs:tab-profile"
        ? { data: { id: "fixture", profile: current } }
        : send(message);
    p.w.jobsUploadResume = () => {
      uploads++;
      if (acknowledged)
        p.doc.querySelector("#uploadValue").textContent =
          current.resumeData.fileName;
      return p.doc.querySelector("#uploadFile");
    };
    await p.w.freshteamRunApplication({
      getProfile: async () => current,
      setMessage: (phase) => p.phases.push(phase),
      autofillSettings: { autoSubmit: true },
      ctx: {},
    });
    await until(
      () => clicks || p.phases.includes("resume-save-unconfirmed"),
      "resume step did not settle",
    );
    assert.equal(uploads, 1);
    assert.equal(first.value, acknowledged ? profile.nameData.firstName : "");
    assert.equal(clicks, acknowledged ? 1 : 0);
    assert.equal(p.requests.length, 0);
  });

test("Freshteam binds work history and education to their own Profile facts", async (t) => {
  const p = await adapterPage(t, { site: "freshteam", html: "<form></form>" });
  const groups = {};
  p.w.JobsFormPipeline = {
    ...p.w.JobsFormPipeline,
    section: async (_name, run) => run(),
    bind: async (values) => {
      if (values.length) groups[values[0].name] = values;
    },
  };
  // The adapter looks up its existing history rows with these normal controls.
  p.doc.querySelector("form").innerHTML =
    '<button>Add Employer</button><div class="employer-group"></div><button>Add Education</button><div class="education-group"></div>';
  await p.w.freshteamFillApplication({
    ...profile,
    jobData: [
      { jobTitle: "Past role", endDate: "2020-02", graduationDate: "2030-02" },
    ],
    educationData: [
      {
        school: "University",
        currentlyAttending: true,
        currentlyWorkHere: false,
        endDate: "2020-02",
      },
    ],
  });
  const binding = (group, name) => groups[group].find((b) => b.name === name);
  assert.match(binding("title", "end-date").answer, /2020$/);
  assert.equal(binding("degree", "current").checked, true);
  assert.equal(binding("degree", "end-date").answer, undefined);
});

test("Freshteam and Pinpoint enter the regular submit flow only with automatic submission enabled", async (t) => {
  for (const [site, url, markup] of [
    [
      "freshteam",
      "https://example.freshteam.com/jobs/1",
      '<div id="applicant-form" style="display: block;"><form>',
    ],
    [
      "pinpoint",
      "https://example.pinpointhq.com/postings/1/applications/new",
      '<form id="application-form"><fieldset id="application-fieldset-questions"></fieldset>',
    ],
  ]) {
    for (const autoSubmit of [true, false]) {
      const p = await adapterPage(t, {
        site,
        url,
        html:
          markup +
          '<label>Email<input value="person@example.test"></label><button type="button">Submit application</button></form>',
      });
      let clicks = 0;
      const phases = [];
      p.doc.querySelector("button").onclick = () => clicks++;
      await p.w[site + "RunApplication"]({
        getProfile: async () => ({ ...profile, resumeData: {} }),
        setMessage: (m) => phases.push(m),
        autofillSettings: { autoSubmit },
        ctx: {},
      });
      await until(
        () => (autoSubmit ? clicks > 0 : phases.includes("ready-submit")),
        site + " did not finish: " + autoSubmit,
      );
      assert.equal(clicks, autoSubmit ? 1 : 0);
    }
  }
});

test("turning off autoSubmit while a filled form waits stops the current automatic click", async (t) => {
  const p = await adapterPage(t, {
    site: "pinpoint",
    html: '<form id="application-form"><label>Email<input value="person@example.test"></label><button type="button">Submit application</button></form>',
  });
  const root = p.doc.querySelector("form");
  const listeners = new Set();
  p.w.chrome.storage = {
    onChanged: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
  };
  const settings = { autoSubmit: true, autoClickNextPage: false };
  const phases = [];
  const wrapped = p.w.JobsAutomatic.observe({
    ctx: {},
    autofillSettings: settings,
    getProfile: async () => profile,
    setMessage: (message) => phases.push(message),
  });
  let clicks = 0;
  root.querySelector("button").onclick = () => clicks++;
  const options = p.w.jobsFormNavigation("pinpoint", root, settings);
  assert.equal(options.action, "submit");
  const task = p.w.JobsAutomatic.advance({
    root,
    profile,
    ...options,
    setMessage: wrapped.setMessage,
    fill: () => {
      for (const notify of listeners)
        notify(
          {
            settings: { newValue: { autofillSettings: { autoSubmit: false } } },
          },
          "local",
        );
    },
  });
  await task;
  assert.equal(clicks, 0);
  assert.equal(phases.at(-1), "ready-submit");
});
