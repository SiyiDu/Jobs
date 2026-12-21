import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";

import { JobsJobMatch } from "../src/custom/job-match.js";
import {
  submitAttemptMatchesPage,
  submissionJobForPage,
  workdaySubmitDocument,
} from "../src/custom/tab-submissions.js";

const api = await fixtureSource(
  ["source/background-api.js", "source/applied-status-background.js"],
  {
    doubles: {
      "private-session": ["JobsPrivateSession"],
      "tab-profiles": ["JobsTabProfiles"],
      sync: ["JobsSync"],
      "sync-requests": ["JobsRequests"],
    },
  },
);
const shell = await fixtureSource(
  ["applied-status", "source/content/shell.js"],
  {
    start: ["initializeAppliedStatus"],
    doubles: {
      "control-content": ["JobsPageSession"],
      diagnostics: ["JobsDiagnostics"],
      "automatic-fill": ["JobsAutomatic"],
      "source/content/routing.js": ["jobsAdapterRoutes", "jobsRunAdapter"],
    },
  },
);
const posting =
  "https://fixture.wd1.myworkdayjobs.com/en-US/external/job/City/Engineer_R123";
const landing = "?Job_Application_ID=fixture-application";
const routes = ["userHome", "jobTasks/completed/application", landing];
const receiptUrl = (route) =>
  "https://fixture.wd1.myworkdayjobs.com/en-US/external" +
  (route.startsWith("?") ? route : "/" + route);
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await tick();
  }
  assert(await check(), "receipt did not settle");
}
function fixture(t, route) {
  let holdNotice = false,
    releaseNotice;
  let w,
    listeners = [],
    documentId = "receipt-document",
    originalUrl;
  const writes = [],
    requests = [];
  const h = panelWorker({
    send: async (_tab, message, target) => {
      if (target.documentId && target.documentId !== documentId)
        throw Error("Old document");
      if (message.type === "jobs:document-check")
        return { active: true, url: w.location.href };
      return dispatch(listeners, message, { id: "jobs" });
    },
  });
  h.chrome.runtime.onConnect = { addListener() {} };
  const context = vm.createContext({
    URL,
    Date,
    JobsJobMatch,
    JobsPrivateSession: {
      epoch: 1,
      commit: async (_epoch, data) => h.chrome.storage.session.set(data),
    },
    JobsTabProfiles: {},
    JobsRequests: { resolveJob: async () => null },
    JobsSync: { record: async (...args) => writes.push(args) },
    chrome: h.chrome,
  });

  vm.runInContext(api, context);
  const url = receiptUrl(route);
  Object.assign(h.tabs.get(1), {
    url,
    title: "Candidate Home",
    status: "complete",
  });
  const sender = () => ({
    id: "jobs",
    tab: { ...h.tabs.get(1) },
    frameId: 0,
    documentId,
    url: originalUrl || url,
  });
  const metadata = (appUrl, title = "") =>
    context.handle(
      {
        type: "storeJobDetails",
        appUrl,
        title,
        observedTitle: title,
        company: title ? "Fixture" : "",
        description: "",
      },
      sender(),
    );
  const close = () => {
    if (!w) return;
    w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
    w.close();
  };
  t.after(close);
  async function open({
    dialog = true,
    spa = false,
    via,
    html,
    referrer,
    navigationType,
  } = {}) {
    close();
    listeners = [];
    originalUrl = spa ? posting + "/apply" : url;
    w = new JSDOM(
      html ??
        (dialog
          ? '<div role="dialog" aria-modal="true"><h2>Application Submitted</h2></div>'
          : "<main>Candidate Home</main>"),
      { url: originalUrl, referrer, runScripts: "outside-only" },
    ).window;
    if (navigationType)
      w.performance.getEntriesByType = () => [{ type: navigationType }];
    w.JobsJobMatch = JobsJobMatch;
    w.JobsDiagnostics = { note() {} };
    w.JobsAutomatic = { cancel() {} };
    w.JobsPageSession = { root: () => w.document.body, confirmed() {} };
    w.jobsAdapterRoutes = [];
    w.jobsRunAdapter = () =>
      assert.fail("receipt must not start a form adapter");
    w.chrome = {
      runtime: {
        id: "jobs",
        onMessage: {
          addListener: (fn) => listeners.push(fn),
          removeListener: (fn) =>
            (listeners = listeners.filter((x) => x !== fn)),
        },
        sendMessage: async (message) => {
          requests.push(message);
          const result = await h.call(message, sender());
          if (holdNotice && message.type === "jobs:submitted-notice-observed") {
            holdNotice = false;
            await new Promise((resolve) => {
              releaseNotice = resolve;
            });
          }
          return result;
        },
      },
      storage: { onChanged: event() },
    };

    w.eval(shell);
    if (spa) {
      if (via) {
        w.history.pushState({}, "", via);
        w.dispatchEvent(new w.Event("jobs:locationchange"));
      }
      w.history.pushState({}, "", url);
      w.dispatchEvent(new w.Event("jobs:locationchange"));
    }
    assert.equal(await w.startPage(w.lifecycle()), true);
    return w;
  }
  return {
    ...h,
    context,
    url,
    writes,
    requests,
    metadata,
    open,
    holdNotice: () => {
      holdNotice = true;
    },
    noticeHeld: () => !!releaseNotice,
    releaseNotice: () => releaseNotice(),
    storageChanged: () =>
      w.chrome.storage.onChanged.emit(
        { "jobsTabSubmit:1": { newValue: h.local["jobsTabSubmit:1"] } },
        "session",
      ),
    read: () => h.call({ type: "jobs:panel-read", tabId: 1 }),
    state: () =>
      context.handle({ type: "jobs:application-status", url }, sender()),
    attempt: (workdayDocument) => {
      h.local["jobsTabSubmit:1"] = {
        jobUrl: posting,
        at: Date.now(),
        id: "fixture-attempt",
        ...(workdayDocument ? { workdayDocument } : {}),
      };
    },
  };
}

test("Candidate Home's received status belongs to the exact attempted posting row", async (t) => {
  const h = fixture(t, "userHome");
  const row = (url, status) =>
    `<tr data-automation-id="taskListRow"><td><a href="${url}">Engineering Intern</a></td><td>${status}</td></tr>`;
  const other = posting.replace("R123", "R456");
  h.attempt();
  for (const first of [
    row(posting, "Not Submitted"),
    row(posting, "Application In Progress"),
    row(posting, "Not Submitted") + row(posting, "Application Received"),
    row(posting.replace("/external/", "/other/"), "Application Received"),
    row(posting, "<span hidden>Application Received</span>"),
  ]) {
    await h.open({
      html: `<table>${first}${row(other, "Application Received")}</table>`,
    });
    await tick();
    await tick();
    assert.equal(h.writes.length, 0);
  }
  await h.open({
    html: `<table>${row(other, "Application Received")}${row(posting, "Application Received")}</table>`,
  });
  await until(() => h.writes.length === 1);
  assert.equal(h.writes[0][0].jobLink, posting);
});

test("anonymous Workday receipts reject stale, other-tab, other-site and other-tenant attribution", async (t) => {
  const h = fixture(t, routes[1]);
  await h.metadata(posting, "Software Engineer");
  h.attempt();
  const valid = h.local["jobsTabSubmit:1"];
  const shared =
    "https://wd1.myworkdaysite.com/en-US/recruiting/tenant/external/";
  assert(
    submitAttemptMatchesPage(
      { jobUrl: shared + "job/City/Engineer_R1", at: Date.now() },
      shared + routes[1],
    ),
  );
  assert(
    !submitAttemptMatchesPage(
      { jobUrl: shared + "job/City/Engineer_R1", at: Date.now() },
      shared.replace("/tenant/", "/other/") + routes[1],
    ),
  );
  assert(submitAttemptMatchesPage(valid, h.url.replace("/en-US/", "/fr-CA/")));
  for (const url of [
    h.url.replace("fixture.", "other."),
    h.url.replace("/external/", "/internal/"),
    h.url.replace("/completed/", "/pending/"),
    posting.replace("R123", "R456"),
  ])
    assert.equal(submitAttemptMatchesPage(valid, url), false, url);
  for (const attempt of [
    undefined,
    { ...valid, at: Date.now() - 31 * 60000 },
    { ...valid, at: Date.now() + 60000 },
    { ...valid, at: null },
  ]) {
    h.local["jobsTabSubmit:1"] = attempt;
    assert.equal((await h.state()).applied, false);
    assert.equal((await h.read()).job.title, "");
  }
  h.local["jobsTabSubmit:2"] = valid;
  assert.equal(
    (await h.state()).applied,
    false,
    "another tab's attempt cannot be borrowed",
  );
  h.local["jobsTabSubmit:1"] = {
    ...valid,
    jobUrl: posting.replace("R123", "R456"),
  };
  assert.equal(
    (await h.read()).job.title,
    "",
    "another posting cannot inherit the retained title",
  );
  assert.equal(
    submissionJobForPage(h.storage.job_1, valid, h.url)?.title,
    "Software Engineer",
  );
});

test("a successful-looking URL without a visible receipt preserves only a pending attempt", async (t) => {
  const h = fixture(t, routes[1]);
  await h.metadata(posting, "Software Engineer");
  h.attempt();
  await h.open({ dialog: false });
  await until(async () => (await h.read()).status?.phase === "submitting");
  assert.equal(h.writes.length, 0);
  assert.equal((await h.state()).confirmed, false);
  h.local["jobsTabSubmit:1"].at -= 31000;
  await h.open({ dialog: false });
  await until(
    async () => (await h.read()).status?.phase === "submission-unconfirmed",
  );
  assert.equal(h.writes.length, 0);
  assert.equal((await h.state()).confirmed, false);
  assert.equal((await h.read()).job.title, "Software Engineer");
});

test("a blank Workday completion confirms the original form submission", async (t) => {
  const url = posting + "/apply";
  const source = (id) =>
    workdaySubmitDocument(
      { frameId: 0, documentId: id, tab: { url } },
      posting,
    );

  const full = fixture(t, routes[1]);
  full.attempt(source("form-document"));
  for (const navigation of [
    { navigationType: "navigate" },
    { referrer: url, navigationType: "reload" },
    { referrer: url.replace("R123", "R456"), navigationType: "navigate" },
  ]) {
    await full.open({ dialog: false, ...navigation });
    await tick();
    assert.equal(full.writes.length, 0);
  }
  await full.open({ dialog: false, referrer: url, navigationType: "navigate" });
  await until(async () => (await full.read()).status?.phase === "confirmed");
  assert.equal(full.writes.length, 1);

  const spa = fixture(t, routes[1]);
  spa.attempt(source("receipt-document"));
  await spa.open({ dialog: false, spa: true, via: receiptUrl("userHome") });
  await tick();
  assert.equal(spa.writes.length, 0);
  delete spa.local["jobsTabSubmit:1"];
  await spa.open({ dialog: false, spa: true });
  spa.attempt(source("receipt-document"));
  spa.storageChanged();
  await until(async () => (await spa.read()).status?.phase === "confirmed");
  assert.equal(spa.writes.length, 1);
  assert.equal(spa.writes[0][0].jobLink, posting);
  assert.equal(spa.writes[0][1].proof, "ats_confirmation");
  assert.equal((await spa.state()).confirmed, true);
});

const searchPage = `
<button id="accountSettingsButton">Account</button>
<button data-automation-id="navigationItem-Candidate Home">Candidate Home</button>
<main data-automation-id="jobSearchPage">Search for Jobs</main>`;

test("Workday confirms the guest receipt component with employer-supplied text", async (t) => {
  const h = fixture(t, landing);
  await h.metadata(posting, "Software Engineer");
  h.attempt();
  h.local["jobsApplicationRun:1"] = {
    id: "fixture-run",
    state: "started",
    fromJobs: true,
    host: new URL(posting).host,
    job: JobsJobMatch.key(posting),
  };
  const w = await h.open({
    html: `<title>Search for Jobs</title>
    <section role="dialog" data-automation-id="popUpDialog">
      <div data-automation-id="signInContent">
        <div data-automation-id="auth_form_img_container">
          <span><svg class="wd-icon-check-circle wd-icon" role="presentation"></svg></span>
        </div>
        <div>
          <h1>Congratulations!</h1>
          <div>You have successfully applied for this  position.&nbsp;Thank  you.</div>
        </div>
        <form>
          <input data-automation-id="email" disabled>
          <input data-automation-id="password" type="password">
          <input data-automation-id="verifyPassword" type="password">
          <button data-automation-id="createAccountSubmitButton" type="submit">Create Account</button>
        </form>
      </div>
    </section>`,
  });
  await until(async () => (await h.read()).status?.closeReason === "submitted");
  const status = (await h.read()).status;
  assert.equal(status.phase, "confirmed");
  assert.equal(status.text, "投递成功");
  assert.equal(status.run, "finished");
  assert.equal(status.canFill, false);
  assert.equal(status.mailSince, undefined);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0].jobLink, posting);
  assert.equal((await h.state()).confirmed, true);
  w.document.querySelector('[role="dialog"]').remove();
  await tick();
  assert.equal((await h.read()).status?.phase, "confirmed");
  assert.equal(h.writes.length, 1);
  assert(
    !h.requests.some(
      ({ type, phase }) =>
        type === "jobs:panel-status" &&
        ["sign-in-yours", "account-verification"].includes(phase),
    ),
  );
});

test("Workday landing rejects copy and checks outside a visible receipt component", async (t) => {
  const h = fixture(t, landing);
  h.attempt();
  await h.open({
    html: `<main>
      <p>Your application has been submitted.</p>
      <svg class="wd-icon-check-circle"></svg>
    </main>
    <section role="dialog" data-automation-id="popUpDialog">
      <div data-automation-id="signInContent">
        <svg class="wd-icon-check-circle"></svg>
        <div data-automation-id="auth_form_img_container" hidden>
          <svg class="wd-icon-check-circle"></svg>
        </div>
        <h1>Sign In</h1>
        <button data-automation-id="signInSubmitButton">Sign In</button>
      </div>
    </section>`,
  });
  await tick();
  assert.equal(h.writes.length, 0);
  assert.equal((await h.state()).confirmed, false);
});

test("Workday never navigates a read-only, paused or obstructed landing", async (t) => {
  const h = fixture(t, landing);
  h.attempt();
  const w = await h.open({ html: searchPage });
  let clicks = 0;
  w.document.addEventListener("click", () => clicks++);
  await tick();
  assert.equal(clicks, 0);
  const run = new w.AbortController();
  w.document.body.insertAdjacentHTML(
    "beforeend",
    '<div role="dialog">Sign In</div>',
  );
  w.JobsAppliedStatus.followWorkday(run.signal);
  await tick();
  run.abort();
  w.document.querySelector('[role="dialog"]').remove();
  await tick();
  assert.equal(clicks, 0);
  assert.equal(h.writes.length, 0);
});

test("Workday matched brand overrides the payroll entity only on the matching posting", () => {
  const job = { appUrl: posting, company: "Payroll" };
  const matched = { key: JobsJobMatch.key(posting), company: "Brand" };
  assert.ok(matched.key);
  const url = posting + "/apply/applyManually";
  assert.equal(submissionJobForPage(job, null, url, matched).company, "Brand");
  assert.equal(
    submissionJobForPage(job, null, url.replace("R123", "R456"), matched)
      .company,
    "Payroll",
  );
  assert.equal(
    submissionJobForPage(job, null, receiptUrl("userHome"), matched),
    undefined,
  );
});

test("Workday panel keeps the resolved brand across later page metadata", async (t) => {
  const h = fixture(t, routes[0]);
  const tab = h.tabs.get(1);
  tab.url = posting + "/apply/applyManually";
  h.context.JobsRequests.resolveJob = async () => ({
    state: "matched",
    company: "Brand",
  });
  await h.context.handle(
    { type: "jobs:application-status", url: tab.url },
    { id: "jobs", tab, frameId: 0, documentId: "form", url: tab.url },
  );
  await h.metadata(tab.url, "Engineer");
  assert.equal((await h.read()).job.company, "Brand");
});
