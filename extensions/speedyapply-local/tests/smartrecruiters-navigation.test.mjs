import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const source = await formSource(
  [
    "source/content/shared/dom-controls.js",
    "source/content/adapters/smartrecruiters.js",
    "source/content/shared/step-watcher.js",
  ],
  {
    doubles: {
      "automatic-fill": ["JobsAutomatic"],
      "source/content/shared/runtime-messages.js": ["jobsReportJobTitle"],
      "source/content/shared/answer-ui.js": ["jobsMountManualAnswerControls"],
    },
  },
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

  w.eval(source);
  const doc = w.document;
  return { w, doc, root: doc.querySelector(root) };
}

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
function steps(t, html) {
  const h = fixture(t, "main", html);
  const loadedUrl = h.w.location.href + "/screening";
  h.w.performance.getEntriesByType = (type) =>
    type === "navigation" ? [{ name: loadedUrl }] : [];
  const runs = [],
    messages = [];
  h.w.JobsAutomatic = {
    advance: async (options) => runs.push(options),
    release() {},
  };
  h.w.jobsReportJobTitle = async () => {};
  h.w.jobsMountManualAnswerControls = async () => {};
  const controller = new h.w.AbortController();
  return {
    ...h,
    runs,
    messages,
    start: () =>
      h.w.smartrecruitersRunApplication({
        getProfile: async () => ({}),
        setMessage: (message) => messages.push(message),
        autofillSettings: {
          autoClickNextPage: true,
          autoSubmit: true,
          saveApplications: false,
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

const questionsStep =
  '<oc-screening-questions><input value="kept"><button data-test="footer-back">Back</button><oc-nav-screening-questions><oc-button data-test="footer-submit"><spl-button type="primary">Submit</spl-button></oc-button></oc-nav-screening-questions></oc-screening-questions>';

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
