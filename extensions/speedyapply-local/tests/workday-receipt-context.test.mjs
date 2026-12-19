import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import {
  submitAttemptMatchesPage,
  submissionJobForPage,
} from "../src/custom/tab-submissions.js";

initializeJobMatchRules();
initializeJobMatch();
const [api, receiptWorker, config, observer, shell] = await Promise.all(
  [
    "source/background-api.js",
    "source/applied-status-background.js",
    "src/custom/platform-config.js",
    "src/custom/applied-status.js",
    "source/content/shell.js",
  ].map((path) => readModule(new URL("../" + path, import.meta.url), "utf8")),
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
  vm.runInContext(receiptWorker, context);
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
  async function open({ dialog = true, spa = false, html } = {}) {
    close();
    listeners = [];
    w = new JSDOM(
      html ??
        (dialog
          ? '<div role="dialog" aria-modal="true"><h2>Application Submitted</h2></div>'
          : "<main>Candidate Home</main>"),
      { url, runScripts: "outside-only" },
    ).window;
    originalUrl = spa ? posting + "/apply" : url;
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
    w.eval(config);
    w.eval(observer);
    w.eval(shell);
    assert.equal(await w.startPage(w.lifecycle()), true);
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
    attempt: () => {
      h.local["jobsTabSubmit:1"] = {
        jobUrl: posting,
        at: Date.now(),
        id: "fixture-attempt",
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

test("Workday confirms the signed-out result before login only with visible evidence", async (t) => {
  const h = fixture(t, landing);
  h.attempt();
  const title = "<title>Congratulations</title>";
  for (const html of [
    title,
    title + "<h2 hidden>Congratulations!</h2>",
    title + "<p>Your application was not submitted.</p>",
    '<main data-automation-id="jobPostingDescription"><h2>Application Submitted</h2></main>',
  ]) {
    await h.open({ html });
    await tick();
    assert.equal(h.writes.length, 0);
  }
  await h.open({ html: title + "<main><h1>Congratulations!</h1></main>" });
  await until(async () => (await h.read()).status?.phase === "confirmed");
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0].jobLink, posting);
  assert.equal(h.writes[0][1].proof, "ats_confirmation");
});

test("only the original Workday career site root can host the application result", () => {
  const attempt = { jobUrl: posting, at: Date.now() };
  const root = receiptUrl(landing).split("?")[0];
  assert(submitAttemptMatchesPage(attempt, root + "/" + landing));
  for (const url of [
    root,
    root + "?Job_Application_ID=",
    root + landing + "&Job_Application_ID=other",
    root + "/login" + landing,
    root.replace("/external", "/internal") + landing,
    root.replace("fixture.", "other.") + landing,
  ])
    assert.equal(submitAttemptMatchesPage(attempt, url), false, url);
});

test("Workday matches the submitted date and status on the exact requisition after sign-in", async (t) => {
  const h = fixture(t, "userHome");
  h.attempt();
  const today = new Date().toLocaleDateString("en-US", { dateStyle: "long" });
  const link = posting.replace("/City/", "/");
  const row = (url, status, date = today) =>
    `<tr data-automation-id="taskListRow"><th><a href="${url}">Engineer</a></th><td>R123</td><td><span>${status}</span></td><td>${date}</td><td></td></tr>`;
  const other = row(link.replace("R123", "R456"), "Application Received");
  const current = row(link, "Under Consideration");
  for (const invalid of [
    row(link, "Under Consideration", "January 1, 2020"),
    row(link, "Application Received", "January 1, 2020"),
    row(link, "Under Consideration", ""),
    row(link, "Application In Progress"),
    row(link, "Not Submitted"),
    row(link, "Under Consideration", `<span hidden>${today}</span>`),
    current.replace("<tr ", "<tr hidden "),
    current + current,
  ]) {
    await h.open({ html: `<table>${other}${invalid}</table>` });
    await tick();
    await tick();
    assert.equal(h.writes.length, 0, invalid);
    assert.equal((await h.state()).confirmed, false);
  }
  await h.open({ html: `<table>${other}${current}</table>` });
  await until(async () => (await h.read()).status?.phase === "confirmed");
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0].jobLink, posting);
});

test("an attempt saved before the unattributed reply arrives immediately retries the receipt", async (t) => {
  const h = fixture(t, routes[1]);
  await h.metadata(posting, "Software Engineer");
  await h.metadata(h.url);
  h.holdNotice();
  await h.open();
  await until(h.noticeHeld);
  h.attempt();
  h.storageChanged();
  h.releaseNotice();
  await until(async () => (await h.read()).status?.phase === "confirmed");
  assert.equal((await h.read()).job.title, "Software Engineer");
  assert.equal(h.writes.length, 1);
});

test("an older build's erased title recovers only from the retained posting and never delays local status", async (t) => {
  const h = fixture(t, routes[1]);
  h.attempt();
  h.storage.job_1 = { appUrl: h.url, title: "", company: "" };
  let resolve;
  const queried = [];
  h.context.JobsRequests.resolveJob = (url) => {
    queried.push(url);
    return new Promise((done) => {
      resolve = done;
    });
  };
  assert.equal((await h.state()).applied, true);
  await until(() => resolve);
  assert.deepEqual(queried, [posting]);
  assert.equal((await h.read()).job.title, "");
  resolve({ state: "matched", title: "Software Engineer", company: "Fixture" });
  await until(async () => (await h.read()).job.title === "Software Engineer");
  assert.equal(h.storage.job_1.appUrl, posting);
  assert.equal(
    h.writes.length,
    0,
    "metadata recovery never confirms a submission",
  );
  assert(h.notifications.some((x) => x.type === "jobs:panel-changed"));
});

test("a delayed title lookup cannot restore metadata after the tab or attempt changes", async (t) => {
  for (const change of ["attempt", "navigation", "observed-title"]) {
    const h = fixture(t, routes[1]);
    h.attempt();
    let resolve;
    h.context.JobsRequests.resolveJob = () =>
      new Promise((done) => {
        resolve = done;
      });
    await h.state();
    await until(() => resolve);
    if (change === "attempt") h.local["jobsTabSubmit:1"].id = "new-attempt";
    if (change === "navigation")
      h.tabs.get(1).url = posting.replace("R123", "R456");
    if (change === "observed-title")
      h.storage.job_1 = { appUrl: posting, title: "Observed title" };
    resolve({ state: "matched", title: "Stale lookup", company: "Fixture" });
    await tick();
    await tick();
    assert.notEqual(h.storage.job_1?.title, "Stale lookup", change);
  }
});

for (const route of routes)
  for (const spa of [false, true]) {
    test(`Workday ${route} retains posting/title and confirms once across ${spa ? "SPA" : "full"} navigation`, async (t) => {
      const h = fixture(t, route);
      await h.metadata(posting, "Software Engineer");
      // Receipt metadata wins the race with asynchronous attempt persistence.
      await h.metadata(h.url);
      assert.equal(h.storage.job_1.appUrl, posting);
      assert.equal(h.storage.job_1.title, "Software Engineer");
      assert.equal(
        (await h.read()).job.title,
        "",
        "unattributed page cannot expose stale metadata",
      );
      h.attempt();
      assert.equal((await h.state()).applied, true);
      assert.equal((await h.state()).confirmed, false);
      await h.open({ spa });
      await until(async () => (await h.read()).status?.phase === "confirmed");
      assert.equal((await h.read()).job.title, "Software Engineer");
      assert.equal((await h.read()).job.company, "Fixture");
      assert.equal(h.writes.length, 1);
      assert.equal(h.writes[0][0].jobLink, posting);
      assert.equal(h.writes[0][1].url, h.url);
      assert.equal(h.writes[0][1].proof, "ats_confirmation");
      assert.equal((await h.state()).confirmed, true);
      await h.metadata(h.url, "Application Submitted");
      assert.equal(h.storage.job_1.title, "Software Engineer");
      // New content context / worker reads retain outcome even with dialog gone.
      await h.open({ dialog: false });
      await until(async () => (await h.read()).status?.phase === "confirmed");
      assert.equal((await h.read()).job.title, "Software Engineer");
      assert.equal(h.writes.length, 1);
      assert(!h.requests.some((x) => x.type === "getAutofillConfig"));
      await h.metadata(posting.replace("R123", "R456"));
      assert.equal(h.storage.job_1.title, "");
      assert.equal(h.local["jobsTabSubmit:1"], undefined);
      assert.equal((await h.state()).applied, false);
    });
  }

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
  await until(
    async () => (await h.read()).status?.phase === "submission-unconfirmed",
  );
  assert.equal(h.writes.length, 0);
  assert.equal((await h.state()).confirmed, false);
  assert.equal((await h.read()).job.title, "Software Engineer");
});
