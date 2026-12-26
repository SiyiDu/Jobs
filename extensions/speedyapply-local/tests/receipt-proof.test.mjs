import { fixtureSource, formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import { installPageLifecycle } from "./helpers/page-lifecycle.mjs";

const source = await formSource(
  [
    "source/content/shared/dom-controls.js",
    "source/content/shared/response-capture.js",
    "source/content/adapters/workday.js",
  ],
  {
    doubles: {
      "source/content/shared/runtime-messages.js": [
        "jobsReportJobTitle",
        "jobsSaveApplicationRecord",
      ],
    },
  },
);
const sync = await fixtureSource(["job-match", "sync"], {
  start: ["initializeSync"],
  doubles: { "management-sync": ["JobsManagementSync"] },
});
function page(t, html, url = "https://jobs.polymer.co/acme/123/application") {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" }),
    w = dom.window;
  installPageLifecycle(w);
  t.after(() => w.close());
  w.eval(source);
  return w;
}

const markers = {
  adp: '<div id="vdlContainerFluid"><div class="success-message-container">Application submitted</div></div>',
  ashby:
    '<div class="ashby-application-form-success-container"><h2>Success</h2><p>Your application was received.</p></div>',
  bamboohr: "<p>Your application has been submitted.</p>",
  comeet:
    '<div id="jobFormDiv"><div role="alert"><p ng-show="!state.currentError.displayMessage">Merci !</p></div></div>',
  dayforce: '<div test-id="success-dayforce-jobs">Application sent</div>',
  dover: "<div>Thanks for applying!</div>",
  eightfold: '<h2 id="form-submission-success-message">Application sent</h2>',
  freshteam: '<div id="applicant-success">Application sent</div>',
  gusto: "<ol><li></li><li></li><li><span>Thank you</span></li></ol>",
  icims:
    '<div class="iCIMS_SuccessMessage">Your application has been submitted</div>',
  jobvite: '<div class="jv-page-applyconfirm">Application sent</div>',
  lever: '<div class="thanks">Thank you for applying</div>',
  paylocity:
    '<div id="appSubmitResponseDiv">Your application has been successfully submitted.</div>',
  pinpoint: '<section id="application-thanks">Merci !</section>',
  polymer: "<h2>Your application has been sent!</h2>",
  seek: '<div id="applicationSent">Application sent</div>',
  smartrecruiters:
    "<oc-success-page-content>Application sent</oc-success-page-content>",
  successfactors: '<div id="applyConfirmMsg">Application sent</div>',
  tesla: '<div class="Confirmation_message">Application sent</div>',
  ultipro: '<div id="ApplicationSubmitted">Application sent</div>',
  workable: '<div data-ui="successful-submit">Application sent</div>',
};
test("every declared ATS receipt requires its visible confirmation, not a hidden success template", (t) => {
  for (const [name, html] of Object.entries(markers)) {
    const w = page(
      t,
      "",
      name === "bamboohr"
        ? "https://fixture.bamboohr.com/careers/123"
        : "https://jobs.ashbyhq.com/example/123/application",
    );
    w.document.body.innerHTML = "<div hidden>" + html + "</div>";
    assert.equal(
      w.JobsPlatformConfig.confirmation(w.document, name),
      null,
      name + " hidden",
    );
    w.document.body.firstElementChild.hidden = false;
    assert(
      w.JobsPlatformConfig.confirmation(w.document, name),
      name + " visible",
    );
    w.document.body.firstElementChild.style.display = "none";
    assert.equal(
      w.JobsPlatformConfig.confirmation(w.document, name),
      null,
      name + " display:none",
    );
  }
  const w = page(t, "", "https://fixture.bamboohr.com/careers/123");
  for (const [name, html] of [
    ["bamboohr", "<a>See all job openings</a>"],
    [
      "comeet",
      '<div id="jobFormDiv"><div role="alert"><p ng-show="state.currentError.displayMessage">Merci !</p></div></div>',
    ],
    ["comeet", markers.comeet.replace("<p ", '<p class="ng-hide" ')],
    [
      "paylocity",
      '<div id="appSubmitResponseDiv">Unable to submit your application. Please try again.</div>',
    ],
  ]) {
    w.document.body.innerHTML = html;
    assert.equal(
      w.JobsPlatformConfig.confirmation(w.document, name),
      null,
      name + " is not success",
    );
  }
});

test("a single visible receipt owns the write across concurrent watches, abort and a routed receipt", async (t) => {
  const w = page(t, "<div hidden>" + markers.polymer + "</div>");
  const records = [];
  w.jobsSaveApplicationRecord = async (value) => {
    records.push(value);
    return { ok: true, data: { receiptSaved: true } };
  };
  const watch = () =>
    w.jobsWatchConfirmation("polymer", () => ({ jobLink: w.location.href }));
  const life = new w.AbortController();
  w.jobsBindLifecycle(life.signal);
  assert.equal(watch(), false);
  watch();
  assert.equal(records.length, 0);
  w.document.body.firstElementChild.hidden = false;
  await new Promise(setImmediate);
  assert.equal(records.length, 1);
  assert.equal(records[0].jobsSyncProof, "ats_confirmation");
  assert.equal(watch(), true);
  w.document.body.replaceChildren();
  watch();
  life.abort();
  w.document.body.innerHTML = markers.polymer;
  await new Promise(setImmediate);
  assert.equal(records.length, 1);
  const routed = page(
    t,
    "",
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/job/123",
  );
  routed.jobsSaveApplicationRecord = w.jobsSaveApplicationRecord;
  routed.jobsWatchConfirmation("smartrecruiters", {
    jobLink: routed.location.href,
  });
  routed.history.replaceState({}, "", routed.location.pathname + "/success");
  routed.document.body.innerHTML = markers.smartrecruiters;
  await new Promise(setImmediate);
  assert.equal(
    records.length,
    1,
    "dedicated receipt observer must check the posting",
  );
});

test("a paused form stops tracking clicks even when its button survives restart", async (t) => {
  const w = page(t, '<button id="send">Submit</button>');
  const records = [];
  w.jobsReportJobTitle = async () => true;
  w.jobsSaveApplicationRecord = async (record) => records.push(record);
  const watch = (title) => {
    const life = new w.AbortController();
    w.jobsBindLifecycle(life.signal);
    w.jobsTrackSubmitAttempt("#send", {
      jobTitle: title,
      jobLink: w.location.href,
    });
    return life;
  };
  const button = w.document.querySelector("#send");
  watch("old").abort();
  button.click();
  assert.equal(records.length, 0);
  watch("current");
  button.click();
  assert.deepEqual(
    records.map((r) => [r.jobTitle, r.jobsSyncProof]),
    [["current", "submit_attempt"]],
  );
});

test("the Workday Review submit click is an attempt, never an ATS confirmation", async (t) => {
  const w = page(
    t,
    '<h3>Engineer</h3><section data-automation-id="applyFlowReviewPage"></section><button data-automation-id="pageFooterNextButton">Submit</button>',
    "https://example.myworkdayjobs.com/en-US/careers/job/Engineer_123/apply",
  );
  const records = [];
  w.jobsReportJobTitle = async () => false;
  w.jobsSaveApplicationRecord = async (value) => records.push(value);

  const life = new w.AbortController();
  w.workdayTrackReviewSubmitClick(true, life.signal);
  w.workdayTrackReviewSubmitClick(true, life.signal);
  const oldButton = w.document.querySelector("button");
  oldButton.replaceWith(oldButton.cloneNode(true));
  assert.equal(records.length, 0);
  w.document.querySelector("button").click();
  assert.equal(records.length, 1);
  assert.equal(records[0].jobsSyncProof, "submit_attempt");
  await new Promise(setImmediate);
  life.abort();
  w.document.querySelector("button").click();
  assert.equal(records.length, 1);
});

function background(session = {}) {
  const storage = { jobsSyncV1: { outbox: [] } },
    noop = { addListener() {} };
  const chrome = {
    runtime: {
      id: "fixture",
      onMessage: noop,
      onInstalled: noop,
      onStartup: noop,
    },
    storage: {
      local: {
        get: async () => storage,
        set: async (data) => Object.assign(storage, data),
      },
      session: {
        getKeys: async () => Object.keys(session),
        get: async (keys) =>
          structuredClone(
            keys === null
              ? session
              : Object.fromEntries(
                  [keys].flat().map((key) => [key, session[key]]),
                ),
          ),
        set: async (data) => Object.assign(session, structuredClone(data)),
        remove: async (keys) => {
          for (const key of [keys].flat()) delete session[key];
        },
      },
    },
    tabs: {
      query: async () => [],
      sendMessage: async () => {},
      onCreated: noop,
      onUpdated: noop,
      onRemoved: noop,
    },
    alarms: { create() {}, onAlarm: noop },
  };
  const ctx = vm.createContext({
    JobsManagementSync: { forProfile: async () => ({ ok: true }) },
    chrome,
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    URL,
    AbortSignal,
    Date,
    console,
  });
  vm.runInContext(sync, ctx);
  return { api: ctx.JobsSync, match: ctx.JobsJobMatch, storage, ctx };
}
test("Comeet confirmation retains proof across hosts only for the same tenant and posting", async () => {
  const sourceUrl = "https://www.comeet.co/jobs/01.ABC/12.DEF/apply";
  const jobUrl = "https://www.comeet.com/jobs/example/01.ABC/engineer/12.DEF";
  for (const [target, proof] of [
    [jobUrl, "ats_confirmation"],
    [jobUrl.replace("12.DEF", "12.AAA"), "tracker_record"],
    [jobUrl.replace("01.ABC", "02.ABC"), "tracker_record"],
  ]) {
    const h = background();
    await h.api.record(
      { status: "applied", jobLink: target, jobTitle: "Engineer" },
      {
        url: sourceUrl,
        tabId: 7,
        proof: "ats_confirmation",
        embeddedSourceUrl: "https://example.com/job?uid=12.DEF",
      },
    );
    const event = h.storage.jobsSyncV1.outbox[0].payload;
    assert.equal(event.proof, proof);
    assert.equal(!!event.embedded_source_url, proof === "ats_confirmation");
  }
});
