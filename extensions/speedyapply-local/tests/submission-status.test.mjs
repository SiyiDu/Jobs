import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";

import { JobsJobMatch } from "../src/custom/job-match.js";

import { publicJobUrl } from "../src/custom/public-job-url.js";

const shell = await fixtureSource(["source/content/shell.js"], {
  doubles: {
    "control-content": ["JobsPageSession"],
    "review-presenter": ["JobsReviewPresenter"],
  },
});
const content = await fixtureSource(["applied-status"], {
  start: ["initializeAppliedStatus"],
  doubles: {
    "control-content": ["JobsPageSession"],
    diagnostics: ["JobsDiagnostics"],
    "automatic-fill": ["JobsAutomatic"],
  },
});
const worker = await fixtureSource(["source/applied-status-background.js"], {
  doubles: { sync: ["JobsSync"], "sync-requests": ["JobsRequests"] },
});
const capture = await fixtureSource(
  ["source/content/shared/response-capture.js"],
  {
    doubles: {
      "control-content": ["JobsPageSession"],
      "source/content/shared/runtime-messages.js": [
        "jobsReportJobTitle",
        "jobsSaveApplicationRecord",
      ],
    },
  },
);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check) {
  for (let i = 0; i < 100 && !check(); i++) await tick();
  assert(check());
}
const posting =
  "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/job/City/Engineer_R123";
const home = "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/userHome";
const oracleSite =
  "https://fixture.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1";
const oracleProfile = oracleSite + "/my-profile";
const oraclePosting = oracleSite + "/job/123/apply/section/3";
const rubrikPosting =
  "https://www.rubrik.com/company/careers/departments/job.8314058?gh_jid=8314058";
const rubrikReceipt =
  "https://www.rubrik.com/company/careers/departments/thank-you?gh_jid=8314058";
const rubrikQuote = "Your application has been received.";
const rubrikHtml = `<section>
  <div class="wrapper heading--container">
    <div class="heading-container"><h2 class="layout-container__title">Thank You For Applying</h2></div>
    <div><p>${rubrikQuote} If there is a fit, someone will be getting back to you.</p></div>
  </div>
</section>`;
const oracleRow = ({
  id = "123",
  date = new Date().toLocaleDateString("en-US"),
  status = "Under Consideration",
  separator = "<span>:</span>",
  attributes = "",
} = {}) => `<div ${attributes}><a href="${oracleSite.replace("CX_1", "jobsearch")}/job/${id}">Example Engineer</a>
  <button aria-haspopup="true"><span class="cs-job-status__label">Status</span>${separator}<span class="cs-job-status__value">${status}</span><i aria-hidden="true">&#xE21C;</i></button>
  <div><span>Example</span><span>${id}</span><span>Applied on ${date}</span></div></div>`;

function presenter(t, url = posting, respond = () => {}) {
  const w = new JSDOM("<body/>", {
    url,
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  const sent = [],
    listeners = [];
  w.chrome = {
    runtime: {
      id: "fixture",
      sendMessage: async (message) => {
        sent.push(message);
        return respond(message);
      },
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        },
        removeListener() {},
      },
    },
  };
  w.eval(shell);
  const present = w.statusPresenter({ onInvalidated() {} });
  const statuses = () =>
    sent.filter((message) => message.type === "jobs:panel-status");
  return {
    w,
    present,
    statuses,
    refresh: () =>
      listeners.forEach((fn) =>
        fn({ type: "jobs:status-refresh" }, { id: "fixture" }, () => {}),
      ),
  };
}

function submissionTimer(t, w) {
  const realSetTimeout = w.setTimeout.bind(w);
  const realClearTimeout = w.clearTimeout.bind(w);
  const timers = new Map();
  let started = 0;
  t.mock.method(w, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 30_000) return realSetTimeout(callback, delay, ...args);
    const id = 50_000 + ++started;
    timers.set(id, callback);
    return id;
  });
  t.mock.method(w, "clearTimeout", (id) => {
    if (!timers.delete(id)) realClearTimeout(id);
  });
  return {
    get started() {
      return started;
    },
    get pending() {
      return timers.size;
    },
    expire() {
      for (const [id, callback] of timers) {
        timers.delete(id);
        callback();
      }
    },
  };
}

test("a Greenhouse form left open after submit reports uncertainty and can still show a late receipt", async (t) => {
  const job = "https://job-boards.greenhouse.io/fixture/jobs/123";
  const h = presenter(t, job);
  const timer = submissionTimer(t, h.w);
  h.w.JobsPageSession = {};
  h.w.document.body.innerHTML = `<form id="application-form"><button type="submit">Submit application</button></form>`;
  let submits = 0;
  h.w.document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  h.present.run("started", () => {});
  await h.present("submitting");
  await h.present(null);
  h.refresh();
  await tick();
  assert.equal(h.statuses().at(-1).phase, "submitting");
  assert.equal(timer.started, 1, "status refresh does not extend the wait");

  timer.expire();
  await h.present("idle");
  assert.equal(h.statuses().at(-1).phase, "submission-unconfirmed");
  assert.equal(h.statuses().at(-1).canFill, false);
  assert.match(h.statuses().at(-1).text, /上次提交没确认/);
  assert.equal(submits, 0);
  assert.equal(h.w.location.href, job);
  assert.equal(h.w.document.querySelector("button").disabled, false);

  await h.present("confirmed", { jobUrl: job });
  assert.equal(h.statuses().at(-1).phase, "confirmed");
  assert.equal(timer.pending, 0);
});

test("historical confirmation stays advisory beside current errors and never invites resubmission", async (t) => {
  const { w, present, statuses } = presenter(t);
  w.JobsJobMatch = JobsJobMatch;
  w.JobsPageSession = {
    blockers: () => [
      {
        fieldId: "upload",
        question: "Required document",
        reason: "required-empty",
      },
    ],
  };
  present.run("started", () => {});
  await present("previously-confirmed");
  assert.equal(statuses().at(-1).phase, "previously-confirmed");
  assert.match(statuses().at(-1).text, /之前已投递成功/);
  assert.equal(statuses().at(-1).canFill, false);
  for (const phase of [
    "in-progress",
    "complete-required",
    "form-error",
    "submission-error",
  ]) {
    await present(phase);
    assert.equal(statuses().at(-1).phase, phase);
    assert.match(statuses().at(-1).text, /之前已投递成功；当前页面：/);
  }
  assert.equal(statuses().at(-1).blockers[0].fieldId, "upload");
  // A delayed lookup must not hide an error that was already visible.
  await present("previously-confirmed");
  assert.equal(statuses().at(-1).phase, "submission-error");
  for (const phase of [null, "page-complete", "ready-next", "ready-submit"]) {
    await present(phase);
    assert.equal(statuses().at(-1).phase, "previously-confirmed");
    // The earlier success is all it says: no button to press again.
    assert.equal(statuses().at(-1).text, "之前已投递成功");
  }
  w.history.replaceState({}, "", posting.replace("R123", "R456"));
  await present("in-progress");
  assert.equal(statuses().at(-1).text, "正在填写");
  assert.equal(statuses().at(-1).canFill, true);
});

function receiptPage(t, html, respond, url = home) {
  const w = new JSDOM(html, { url, runScripts: "outside-only" }).window;
  t.after(() => {
    w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
    w.close();
  });
  const sent = [],
    messages = [];
  let confirmations = 0;
  w.JobsJobMatch = JobsJobMatch;
  w.JobsDiagnostics = { note() {} };
  w.JobsAutomatic = { cancel() {} };
  w.JobsPageSession = {
    root: () => w.document.body,
    confirmed: () => confirmations++,
  };
  w.chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        sent.push(message);
        return respond(message);
      },
    },
    storage: { onChanged: { addListener() {}, removeListener() {} } },
  };

  w.eval(content);
  w.JobsAppliedStatus.attach((message) => messages.push(message));
  return { w, sent, messages, confirmations: () => confirmations };
}

test("hidden, long, negative and non-heading receipt wording is not a receipt", async (t) => {
  for (const html of [
    '<div role="dialog" hidden><h2>Application Submitted</h2></div>',
    '<div style="display:none"><h2>Application Submitted</h2></div>',
    "<p>Application Submitted</p>",
    "<h2>Your application was not submitted.</h2>",
    "<h2>Application Submitted for another candidate on our partner site today</h2>",
    '<div data-automation-id="jobPostingDescription"><h2>Application Submitted</h2></div>',
    "<main><h2>Application Submitted</h2></main>",
  ]) {
    const h = receiptPage(t, html, async () => ({
      data: { ok: true, state: "pending" },
    }));
    await tick();
    assert.equal(h.sent.length, 0, html);
  }
});

function background({
  attempt,
  observed = { url: home, quote: "Application Submitted" },
  live = { url: home, quote: "Application Submitted" },
  onRecord = async () => {},
} = {}) {
  const session = attempt ? { "jobsTabSubmit:4": attempt } : {},
    writes = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: {
      storage: {
        session: { get: async () => ({}), remove: async () => {} },
        local: {
          get: async (key) => ({ [key]: session[key] }),
          set: async (data) => Object.assign(session, data),
          remove: async (key) => delete session[key],
        },
      },
      tabs: {
        sendMessage: async (_tab, message, target) => {
          assert.equal(message.type, "jobs:submitted-notice-check");
          assert.equal(target.documentId, "home-doc");
          return typeof live === "function" ? live(message) : live;
        },
      },
    },
    JobsSync: {
      record: async (...args) => {
        writes.push(args);
        await onRecord();
      },
    },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "home-doc",
    frameId: 0,
    tab: { id: 4 },
    url: home,
  };
  return {
    writes,
    session,
    run: (change = {}, notice = observed) =>
      context.recordSubmittedNotice(notice, { ...sender, ...change }),
  };
}

test("Rubrik's branded Greenhouse redirect confirms only the matching tab attempt", async (t) => {
  const h = receiptPage(t, rubrikHtml, () => {}, rubrikReceipt);
  const observed = h.w.detectSubmittedNotice();
  assert.equal(observed?.quote, rubrikQuote);
  assert.equal(h.w.detectAppliedStatus(), null, "requires tab attribution");
  const at = Date.now();
  const attempt = { jobUrl: rubrikPosting, at };
  for (const other of [
    undefined,
    { ...attempt, jobUrl: rubrikPosting.replaceAll("8314058", "8314059") },
    { ...attempt, jobUrl: rubrikPosting.replace("rubrik.com", "example.com") },
  ]) {
    const worker = background({ attempt: other, observed, live: observed });
    assert.equal(
      (await worker.run({ url: rubrikReceipt })).state,
      "unattributed",
    );
    assert.equal(worker.writes.length, 0);
  }
  const worker = background({ attempt, observed, live: observed });
  assert.equal((await worker.run({ url: rubrikReceipt })).state, "pending");
  assert.equal(worker.writes[0][0].jobLink, rubrikPosting);
  assert.equal(worker.writes[0][1].proof, "ats_confirmation");

  const doc = h.w.document;
  doc.querySelector("p").hidden = true;
  assert.equal(h.w.detectSubmittedNotice(), null);
  doc.querySelector("p").hidden = false;
  h.w.history.replaceState({}, "", rubrikPosting);
  assert.equal(h.w.detectSubmittedNotice(), null, "requires the receipt route");
});

test("Rubrik receipt restores a saved submission in the panel after reconnect", async (t) => {
  const { w, statuses } = presenter(t, rubrikReceipt, ({ type, url }) => {
    if (type === "jobs:application-status") {
      assert.equal(url, rubrikReceipt);
      return { data: { applied: true, confirmed: true } };
    }
  });
  assert.equal(await w.startPage(w.lifecycle()), true);
  await until(() => statuses().at(-1)?.phase === "confirmed");
  assert.equal(statuses().at(-1).canFill, false);
});

const oracleTile = (
  id = "123",
  status = "Under Consideration",
  date = new Date().toLocaleDateString("en-US"),
) =>
  `<li class="cs-application-tile">
    <span class="cs-job-info__title cs-button--link">Example Engineer</span>
    <button aria-haspopup="true"><span>Status</span><span>${status}</span></button>
    <div class="cs-job-info__metadata"><span>Example</span><span>${id}</span><i18n><span>Applied on ${date}</span></i18n></div>
  </li>`;
const oracleThanks = "Thank you for your job application.";
const oracleToast = `<div class="notifications" role="alert" aria-live="assertive">
  <div><span>${oracleThanks}</span><button>Close</button></div></div>`;

test("Oracle ignores unrelated notifications, conflicting rows and unbound or expired attempts", async (t) => {
  const h = receiptPage(t, "<main></main>", () => {}, oracleProfile);
  const doc = h.w.document;
  const main = doc.querySelector("main");
  for (const html of [
    oracleToast.replace("notifications", "description"),
    oracleToast.replace('role="alert"', 'hidden role="alert"'),
    oracleToast.replace(oracleThanks, "Thank you for your interest."),
    oracleToast.replace(oracleThanks, oracleThanks + " Confirmation required."),
    oracleToast + `<ul>${oracleTile("123", "Unconfirmed")}</ul>`,
    oracleToast +
      `<ul><li>${oracleRow({ status: "NEW" })}<button>Confirm</button></li></ul>`,
    oracleToast + `<ul>${oracleTile("456")}</ul>`,
    oracleToast + `<ul>${oracleTile("123", "NEW", "1/2/2020")}</ul>`,
    oracleToast + `<ul>${oracleTile("123", "NEW")}${oracleTile()}</ul>`,
    `<ul>${oracleTile("123", "NEW")}</ul>`,
  ]) {
    main.innerHTML = html;
    assert.equal(
      h.w.detectSubmittedNotice(doc, oraclePosting, Date.now()),
      null,
      html,
    );
  }
  main.innerHTML = oracleToast;
  const observed = h.w.detectSubmittedNotice(doc);
  assert.equal(observed?.quote, oracleThanks);
  for (const attempt of [
    undefined,
    { jobUrl: oraclePosting, at: Date.now() - 31 * 60 * 1000 },
    { jobUrl: oraclePosting.replace("CX_1", "CX_2"), at: Date.now() },
  ]) {
    const worker = background({
      attempt,
      observed,
      live: () => assert.fail("unbound toast"),
    });
    assert.equal((await worker.run()).state, "unattributed");
    assert.equal(worker.writes.length, 0);
  }
});

test("a delayed receipt cannot replace or confirm a newer attempt in the same tab", async () => {
  let release;
  const h = background({
    attempt: { jobUrl: posting, at: Date.now(), id: "first" },
    onRecord: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const result = h.run();
  await until(() => release);
  h.session["jobsTabSubmit:4"] = {
    jobUrl: posting.replace("R123", "R456"),
    at: Date.now(),
    id: "second",
  };
  release();
  assert.equal((await result).state, "unattributed");
  assert.equal(h.session["jobsTabSubmit:4"].id, "second");
  assert.equal(h.session["jobsTabSubmit:4"].confirmed, undefined);
  assert.equal(h.writes[0][0].jobLink, posting);
});

test("an attempt is recorded before fast close, without waiting for unload or confirmation", async () => {
  const dom = new JSDOM('<button id="submit">Submit</button>', {
      url: "https://job-boards.greenhouse.io/example/jobs/1",
      runScripts: "outside-only",
    }),
    w = dom.window,
    records = [];
  w.jobsReportJobTitle = async () => false;
  w.jobsSaveApplicationRecord = async (record) => records.push(record);
  w.eval(capture);
  try {
    let notified = 0;
    w.jobsTrackSubmitAttempt("#submit", {
      jobTitle: "Engineer",
      jobLink: w.location.href,
      companyLink: "https://example.com",
      companyName: "Example",
      onRecorded: () => notified++,
    });
    const original = w.document.querySelector("button");
    original.replaceWith(original.cloneNode(true));
    w.document.querySelector("button").click();
    assert.equal(records.length, 1);
    w.document.querySelector("button").click();
    w.dispatchEvent(new w.Event("beforeunload"));
    await Promise.resolve();
    assert.equal(records.length, 1);
    assert.equal(records[0].companyName, "Example");
    assert.equal(records[0].jobsSyncProof, "submit_attempt");
    assert.equal(notified, 1);
  } finally {
    w.close();
  }
});
