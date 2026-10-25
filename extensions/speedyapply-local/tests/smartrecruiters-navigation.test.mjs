import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const fields = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
const adapter = await readModule(
  new URL("../source/content/adapters/smartrecruiters.js", import.meta.url),
  "utf8",
);
const navigation = await readModule(
  new URL("../source/content/shared/dom-controls.js", import.meta.url),
  "utf8",
);
const watcher = await readModule(
  new URL("../source/content/shared/step-watcher.js", import.meta.url),
  "utf8",
);
const guard = await readWithDependencies(
  new URL("../src/custom/submission-guard.js", import.meta.url),
  "utf8",
);
const matchRules = await readModule(
  new URL("../src/custom/job-match-rules.js", import.meta.url),
  "utf8",
);
const jobMatch = await readModule(
  new URL("../src/custom/job-match.js", import.meta.url),
  "utf8",
);
function fixture(t, root, buttons) {
  const w = new JSDOM(
    `<${root}><label>First name<input required value="Ada"></label>${buttons}</${root}>`,
    {
      url: "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1234567",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => {
    w.dispatchEvent(new w.Event("pagehide"));
    w.close();
  });
  w.eval(fields);
  w.eval(matchRules);
  w.eval(jobMatch);
  w.eval(navigation);
  w.eval(watcher);
  w.eval(adapter);
  const doc = w.document;
  return { w, doc, root: doc.querySelector(root) };
}

for (const [next, autoNext, autoSubmit, action] of [
  [false, true, true, "submit"],
  [false, false, true, "submit"],
  [false, true, false, "fill"],
  [true, true, false, "next"],
  [true, false, true, "fill"],
])
  test(`SmartRecruiters first-step navigation respects available buttons and settings: ${next}/${autoNext}/${autoSubmit}`, async (t) => {
    const h = fixture(
      t,
      "oc-oneclick-form",
      `${next ? '<button data-test="footer-next">Next</button>' : ""}<button data-test="footer-submit">Submit</button>`,
    );
    const steps = [];
    h.w.JobsAutomatic = {
      advance: async (options) => steps.push(options),
      release() {},
    };
    h.w.jobsWaitForCssNodes = (selector) =>
      h.doc.querySelector(selector)
        ? Promise.resolve([h.doc.querySelector(selector)])
        : new Promise(() => {});
    h.w.jobsReportJobTitle = async () => {};
    h.w.jobsMountManualAnswerControls = async () => {};
    await h.w.smartrecruitersRunApplication({
      getProfile: async () => ({}),
      setMessage: () => {},
      autofillSettings: {
        autoClickNextPage: autoNext,
        autoSubmit,
        saveApplications: false,
      },
    });
    await new Promise(setImmediate);
    assert.equal(steps.length, 1);
    assert.equal(steps[0].action, action);
    assert.equal(
      h.doc.querySelector(steps[0].selector)?.textContent,
      next ? "Next" : "Submit",
    );
  });

for (const nested of [false, true])
  test(`SmartRecruiters screening Submit has one actionable match: nested=${nested}`, async (t) => {
    const h = fixture(
      t,
      "oc-screening-questions",
      `<oc-nav-screening-questions>${nested ? '<oc-button data-test="footer-submit">' : ""}<spl-button type="primary">Submit</spl-button>${nested ? "</oc-button>" : ""}</oc-nav-screening-questions>`,
    );
    const selector = h.w.JobsPlatformConfig.structure.smartrecruiters.submit;
    assert.equal(h.doc.querySelectorAll(selector).length, 1);
    const button = h.w.JobsPlatformConfig.navigation(
      h.doc,
      "smartrecruiters",
      "submit",
    );
    assert.ok(button);
    let clicks = 0;
    button.onclick = () => clicks++;
    const reader = h.w.JobsControlFields.create(h.doc, () => h.root);
    const settled = await reader.settle({ selector, timeout: 1000 });
    assert.equal(settled?.button, button);
    h.w.JobsPageActions.click(settled.button);
    assert.equal(clicks, 1);
    button.setAttribute("disabled", "");
    assert.equal(
      h.w.JobsPlatformConfig.navigation(h.doc, "smartrecruiters", "submit"),
      null,
    );
  });

test("SmartRecruiters still refuses two distinct Submit controls", (t) => {
  const h = fixture(
    t,
    "oc-screening-questions",
    '<oc-nav-screening-questions><oc-button data-test="footer-submit"><spl-button type="primary">Submit</spl-button></oc-button><spl-button type="primary">Another submit</spl-button></oc-nav-screening-questions>',
  );
  assert.equal(
    h.w.JobsPlatformConfig.navigation(h.doc, "smartrecruiters", "submit"),
    null,
  );
});

const turn = () => new Promise((resolve) => setImmediate(resolve));
async function until(check) {
  for (let n = 0; n < 80 && !check(); n++) await turn();
  assert(check(), "step did not settle");
}
function steps(t, html, entryUrl) {
  const h = fixture(t, "main", html);
  const loadedUrl = entryUrl ?? h.w.location.href + "/screening";
  h.w.performance.getEntriesByType = (type) =>
    type === "navigation" && loadedUrl ? [{ name: loadedUrl }] : [];
  const runs = [],
    releases = [],
    messages = [];
  h.w.JobsAutomatic = {
    advance: async (options) => runs.push(options),
    release: (root) => releases.push(root),
  };
  h.w.jobsReportJobTitle = async () => {};
  h.w.jobsMountManualAnswerControls = async () => {};
  const controller = new h.w.AbortController();
  return {
    ...h,
    runs,
    releases,
    messages,
    controller,
    start: (settings = {}) =>
      h.w.smartrecruitersRunApplication({
        getProfile: async () => ({}),
        setMessage: (message) => messages.push(message),
        autofillSettings: {
          autoClickNextPage: true,
          autoSubmit: true,
          saveApplications: false,
          ...settings,
        },
        ctx: {
          signal: controller.signal,
          get isInvalid() {
            return controller.signal.aborted;
          },
          onInvalidated: (fn) =>
            controller.signal.addEventListener("abort", fn),
        },
      }),
  };
}
const firstStep =
  '<oc-oneclick-form><button data-test="footer-next">Next</button></oc-oneclick-form>';
const questionsStep =
  '<oc-screening-questions><input value="kept"><button data-test="footer-back">Back</button><oc-nav-screening-questions><oc-button data-test="footer-submit"><spl-button type="primary">Submit</spl-button></oc-button></oc-nav-screening-questions></oc-screening-questions>';

test("direct screening entry restores the prerequisite through site Back before any fill or submit", async (t) => {
  const h = steps(t, questionsStep);
  let backs = 0,
    retained;
  h.doc.querySelector('[data-test="footer-back"]').onclick = () => {
    backs++;
    retained = h.doc.querySelector("oc-screening-questions input").value;
    h.root.innerHTML = firstStep;
  };
  await h.start();
  await until(() => h.runs.length === 1);
  assert.equal(backs, 1);
  assert.equal(retained, "kept", "the site's Back owns answer preservation");
  assert.equal(h.runs[0].root.tagName, "OC-ONECLICK-FORM");
  assert.equal(h.runs[0].action, "next");
  h.root.innerHTML = questionsStep;
  await until(() => h.runs.length === 2);
  assert.equal(h.runs[1].root.tagName, "OC-SCREENING-QUESTIONS");
  assert.equal(h.runs[1].action, "submit");
  assert.equal(backs, 1);
});

for (const entry of ["first-page", "unknown", "another-job"])
  test(`attaching on screening does not infer missing first-page data: ${entry}`, async (t) => {
    const base =
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1234567";
    const h = steps(
      t,
      questionsStep,
      entry === "unknown"
        ? ""
        : entry === "another-job"
          ? base.replace("1234567", "7654321") + "/screening"
          : base,
    );
    h.w.history.replaceState(null, "", base + "/screening");
    let backs = 0;
    h.doc.querySelector('[data-test="footer-back"]').onclick = () => backs++;
    await h.start();
    await until(() => h.runs.length === 1 || backs > 0);
    assert.equal(backs, 0);
    assert.equal(h.runs.length, 1);
    assert.equal(h.runs[0].root.tagName, "OC-SCREENING-QUESTIONS");
    assert.equal(
      h.doc.querySelector("oc-screening-questions input").value,
      "kept",
    );
  });

test("screening recovery does not repeat Back when the site remounts screening instead of restoring the first page", async (t) => {
  const h = steps(t, questionsStep);
  let backs = 0;
  h.root.addEventListener("click", () => {
    backs++;
    if (backs < 3) h.root.innerHTML = questionsStep;
  });
  await h.start();
  await until(() => backs > 0);
  await turn();
  await turn();
  assert.equal(backs, 1);
  assert.equal(h.runs.length, 0);
  assert.equal(h.messages.at(-1), "restore-previous");
});

test("Back/Next remounts each SmartRecruiters step; field mutations do not replay it", async (t) => {
  const h = steps(t, firstStep);
  await h.start();
  await until(() => h.runs.length === 1);
  h.root.innerHTML = questionsStep;
  await until(() => h.runs.length === 2);
  const firstQuestions = h.runs[1].root;
  firstQuestions.querySelector("input").setAttribute("class", "selected");
  await turn();
  assert.equal(h.runs.length, 2);
  h.root.innerHTML = firstStep;
  await until(() => h.runs.length === 3);
  h.root.innerHTML = questionsStep;
  await until(() => h.runs.length === 4);
  assert.notEqual(firstQuestions, h.runs[3].root);
  assert.deepEqual(
    h.runs.map((r) => r.action),
    ["next", "submit", "next", "submit"],
  );
  assert(h.releases.includes(firstQuestions));
  h.controller.abort();
  h.root.innerHTML = firstStep;
  await turn();
  assert.equal(h.runs.length, 4, "an invalidated adapter never restarts");
});

test("disabled automatic continuation leaves direct screening untouched and explains its prerequisite", async (t) => {
  const h = steps(t, questionsStep);
  let clicks = 0;
  h.doc.querySelector('[data-test="footer-back"]').onclick = () => clicks++;
  await h.start({ autoClickNextPage: false });
  await until(() => h.messages.length > 0);
  assert.equal(h.messages.at(-1), "restore-previous");
  assert.equal(clicks, 0);
  assert.equal(h.runs.length, 0);
  h.root.innerHTML = firstStep;
  await until(() => h.runs.length === 1);
  assert.equal(h.runs[0].action, "fill");
});

test("a success-only page never starts filling or Back recovery", async (t) => {
  const h = steps(
    t,
    "<oc-success-page-content>Application submitted!</oc-success-page-content>",
  );
  await h.start();
  await turn();
  assert.equal(h.runs.length, 0);
  assert.equal(h.messages.length, 0);
});

for (const direct of [false, true])
  test(`real SmartRecruiters pipeline fills first page, clicks Next, fills questions and clicks Submit once: direct screening=${direct}`, async (t) => {
    const contact = `<oc-oneclick-form><oc-personal-information>
      <label>First name<input id="first-name-input" required></label>
      <label>Last name<input id="last-name-input" required></label>
      <label>Email<input id="email-input" type="email" required></label>
      <label>Confirm your email<input id="confirm-email-input" type="email" required></label>
      </oc-personal-information><button data-test="footer-next">Next</button></oc-oneclick-form>`;
    const questions = `<oc-screening-questions>
      <fieldset><legend>Are you legally authorized to work in the United States?</legend>
      <label><input type="radio" required name="authorization" value="Yes">Yes</label>
      <label><input type="radio" required name="authorization" value="No">No</label></fieldset>
      <button data-test="footer-back">Back</button><oc-nav-screening-questions>
      <oc-button data-test="footer-submit"><spl-button type="primary">Submit</spl-button></oc-button>
      </oc-nav-screening-questions></oc-screening-questions>`;
    const h = await adapterPage(t, {
      site: "smartrecruiters",
      html: direct ? questions : contact,
      url: `https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1234567${direct ? "/screening" : ""}`,
    });
    h.w.performance.getEntriesByType = (type) =>
      type === "navigation" ? [{ name: h.w.location.href }] : [];
    const messages = [],
      clicks = [],
      errors = [];
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.onMessage = { addListener() {} };
    h.w.chrome.runtime.sendMessage = async (message) => {
      messages.push(message.type);
      if (message.type === "jobs:removal-check")
        return { data: { removed: false } };
      if (message.type === "jobs:submission-prepare")
        return { data: { id: "fixture-submit" } };
      return send(message);
    };
    h.w.eval(guard);
    h.doc.addEventListener("click", (event) => {
      const action = event.target
        .closest("[data-test]")
        ?.getAttribute("data-test");
      try {
        if (action === "footer-back") {
          clicks.push("back");
          h.doc.body.innerHTML = contact;
        } else if (action === "footer-next") {
          for (const [id, expected] of [
            ["first-name-input", profile.nameData.firstName],
            ["last-name-input", profile.nameData.lastName],
            ["email-input", profile.contactData.email],
            ["confirm-email-input", profile.contactData.email],
          ])
            assert.equal(h.doc.getElementById(id).value, expected);
          clicks.push("next");
          h.doc.body.innerHTML = questions;
        } else if (action === "footer-submit") {
          assert.equal(
            h.doc.querySelector('[name="authorization"]:checked')?.value,
            "Yes",
          );
          clicks.push("submit");
          h.doc.body.innerHTML = `<oc-success-page-content><h2 data-test="success-page-confirmation">Application submitted!</h2><p>Your application for Engineer at Example has been submitted successfully.</p></oc-success-page-content>`;
        }
      } catch (error) {
        errors.push(error);
      }
    });
    await h.w.smartrecruitersRunApplication({
      getProfile: async () => profile,
      setMessage: (phase) => h.phases.push(phase),
      autofillSettings: {
        autoClickNextPage: true,
        autoSubmit: true,
        saveApplications: false,
      },
    });
    const deadline = Date.now() + 5000;
    while (
      !clicks.includes("submit") &&
      !errors.length &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(errors, []);
    assert.deepEqual(
      clicks,
      direct ? ["back", "next", "submit"] : ["next", "submit"],
      JSON.stringify(h.phases),
    );
    assert.equal(
      messages.filter((type) => type === "jobs:submission-prepare").length,
      1,
    );
    assert.equal(
      messages.filter((type) => type === "jobs:submission-attempted").length,
      1,
    );
    assert.equal(h.phases.filter((phase) => phase === "submitting").length, 1);
  });
