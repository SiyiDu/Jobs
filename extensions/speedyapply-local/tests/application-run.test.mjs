import { redirectedLaunchPosting } from "../src/custom/availability-context.js";
import test from "node:test";
import assert from "node:assert/strict";

import { switchedPosting } from "../src/custom/application-scope.js";
import { JobsJobMatch } from "../src/custom/job-match.js";
import {
  openJobsTab,
  applicationRun as realApplicationRun,
  endConfirmedApplication,
  finishApplication,
  initializeApplicationRuns,
  signInAttempt as runSignInAttempt,
} from "../src/custom/application-run.js";
import { JobsBrand } from "../src/custom/brand.js";
import { storePanelStatus } from "../src/custom/panel-state.js";
import { handleAutoClose } from "../src/custom/auto-close-background.js";
import { ultiproAuthDigest } from "../src/custom/ultipro-account.js";

const signInAttempt = (
  url,
  action,
  kind,
  storage,
  applicationId = "fixture-application",
) => runSignInAttempt(url, action, kind, storage, applicationId);
const applicationRun = async (...args) => {
  const { id, ...result } = await realApplicationRun(...args);
  return result;
};

const posting =
  "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Intern_R1/apply/applyManually";
const login = "https://acme.wd5.myworkdayjobs.com/en-US/careers/login";

function sessionStorage() {
  const values = new Map();
  const messages = [];
  let removed, created, updated;
  const tabs = new Map();
  globalThis.chrome = {
    storage: {
      session: {
        get: async () => ({}),
        getKeys: async () => [],
        remove: async () => {},
      },
      local: {
        get: async (key) =>
          values.has(key) ? { [key]: structuredClone(values.get(key)) } : {},
        set: async (entries) => {
          for (const [key, value] of Object.entries(entries))
            values.set(key, structuredClone(value));
        },
        remove: async (key) => void values.delete(key),
      },
    },
    tabs: {
      onCreated: { addListener: (fn) => (created = fn) },
      onRemoved: { addListener: (fn) => (removed = fn) },
      onUpdated: { addListener: (fn) => (updated = fn) },
      query: async () =>
        [...tabs.entries()].map(([id, tab]) => ({ id, ...tab })),
      sendMessage: async (tabId, message) => messages.push({ tabId, message }),
      get: async (tabId) => tabs.get(tabId) || {},
    },
  };
  return {
    values,
    messages,
    tabs,
    opened: (tab) => created(tab),
    updated: (id, change) => updated(id, change, tabs.get(id)),
    close: (tabId) => removed(tabId),
  };
}

test("Apply and sign-in claims are atomic across frames and tabs, and identification has its own attempt", async () => {
  sessionStorage();
  await applicationRun(7, posting, "start");
  const claims = await Promise.all([
    applicationRun(7, posting, "enter"),
    applicationRun(7, posting, "enter"),
  ]);
  assert.equal(claims.filter((result) => result.ok).length, 1);
  await applicationRun(7, login, "read");
  assert.deepEqual(
    await applicationRun(7, posting, "enter"),
    { ok: false },
    "returning to the posting cannot press Apply again",
  );
  const attempts = await Promise.all([
    signInAttempt(login, "begin"),
    signInAttempt(login, "begin"),
  ]);
  assert.equal(attempts.filter((result) => result.ok).length, 1);
  assert.deepEqual(await signInAttempt(login, "begin", "identify"), {
    ok: true,
  });
  await assert.rejects(
    signInAttempt(login, "succeeded", "identify"),
    /Unknown/,
  );
  assert.deepEqual(await signInAttempt(login, "check"), { attempted: true });
});

test("the same employer may keep the step, never a different opening", async () => {
  const { tabs } = sessionStorage();
  const cases = [
    ["https://jobs.jobvite.com/example/job/j123", "j123/apply"],
    [
      "https://www.nimbleway.com/open-position?uid=AB.123",
      "?uid=ab.123&utm_source=board",
    ],
    [
      "https://recruiting.paylocity.com/Recruiting/Jobs/Details/123",
      "/Recruiting/Jobs/Apply/123",
    ],
    [
      "https://careers.example.org/global/en/apply?jobSeqNo=T123",
      "?jobSeqNo=T123&step=education",
    ],
    [
      "https://recruiting2.ultipro.com/fixture/JobBoard/abc/OpportunityApply?opportunityId=123",
      "#history",
    ],
    ["https://www.citadelsecurities.com/careers/details/role-123/", "#apply"],
    [
      "https://jobs.gusto.com/postings/example-123",
      "example-123/applicants/new",
    ],
    ["https://jobs.polymer.co/example/123", "#apply"],
    ["https://example.rippling-ats.com/job/123", "123/apply"],
    ["https://careers.example.org/careers/job/123", "/careers/apply?pid=123"],
    [
      "https://workforcenow.adp.com/mascsr/default/recruitment.html?jobId=123",
      "?jobId=123&step=address",
    ],
  ];
  for (const [url, step] of cases) {
    const form = new URL(step, url).href;
    const next = form.replace("123", "456");
    assert.equal(switchedPosting(url, form), false, form);
    assert.equal(switchedPosting(form, next), true, next);
    const read = (url, action = "read") => {
      tabs.set(42, { id: 42, url });
      return applicationRun(42, url, action);
    };
    assert.equal((await read(url, "start")).state, "started");
    assert.equal((await read(form)).state, "started", form);
    assert.equal((await read(next)).state, "", next);
    assert.equal(
      (await read(form)).state,
      "",
      "Back must not resurrect the old run",
    );
  }
});

test("a Jobs launch cannot move to another opening before the first read or on instant Back", async () => {
  const { tabs } = sessionStorage();
  const first = "https://jobs.jobvite.com/tenant/job/first/apply";
  const other = first.replace("first", "second");
  chrome.tabs.create = async () => ({ id: 9 });
  await openJobsTab(1, first);
  tabs.set(9, { id: 9, url: other });
  assert.equal((await realApplicationRun(9, other, "read")).fromJobs, false);

  await openJobsTab(1, first);
  tabs.set(9, { id: 9, url: first });
  assert.equal((await realApplicationRun(9, first, "read")).fromJobs, true);
  await realApplicationRun(9, first, "start");
  // tabs.onUpdated can deliver both events before the worker reads the tab.
  const [, back] = await Promise.all([
    realApplicationRun(9, other, "read"),
    realApplicationRun(9, first, "read"),
  ]);
  assert.equal(back.state, "");
  assert.equal(back.fromJobs, false);
});

test("starting on the sign-in page keeps the launch posting through the first redirect", async () => {
  for (const same of [true, false]) {
    const { tabs } = sessionStorage();
    chrome.tabs.create = async () => ({ id: 1 });
    await openJobsTab(1, posting);
    tabs.set(1, { id: 1, url: login });
    assert.equal((await applicationRun(1, login, "read")).fromJobs, true);
    await applicationRun(1, login, "start");
    const destination = same ? posting : posting.replace("_R1", "_R2");
    tabs.set(1, { id: 1, url: destination });
    const next = await applicationRun(1, destination, "read");
    assert.equal(next.state, same ? "started" : "");
    assert.equal(next.fromJobs, same);
  }
});

test("a pending launch and a paused frame lose their authority on another job", async () => {
  const { tabs, messages, opened } = sessionStorage();
  initializeApplicationRuns();
  const first = "https://jobs.jobvite.com/tenant/job/first/apply";
  const other = first.replace("first", "second");
  tabs.set(1, { id: 1, url: JobsBrand.origin });
  tabs.set(2, { id: 2, url: first });
  opened({ id: 2, openerTabId: 1, url: first });
  assert.equal((await applicationRun(2, first, "read")).fromJobs, true);
  tabs.set(2, { id: 2, url: other });
  assert.equal((await applicationRun(2, other, "read")).fromJobs, false);
  await applicationRun(2, other, "start");
  await applicationRun(2, other, "pause");
  messages.length = 0;
  tabs.set(2, { id: 2, url: first });
  assert.equal((await applicationRun(2, first, "read")).state, "");
  assert(
    messages.some(
      ({ tabId, message }) =>
        tabId === 2 &&
        message.type === "jobs:application-run-changed" &&
        message.state === "ready",
    ),
  );
  await assert.rejects(applicationRun(2, first, "resume"), /重新开始/);
});

test("SuccessFactors posting numbers cannot carry an application into another tenant", async () => {
  const store = sessionStorage();
  const url = "https://career.fixture.sapsf.eu/job/Engineer/123/?company=alpha";
  store.tabs.set(4, { url });
  await applicationRun(4, url, "start");
  assert((await applicationRun(4, url, "enter")).ok);
  const other = url.replace("alpha", "beta");
  store.tabs.set(4, { url: other });
  assert.equal((await applicationRun(4, other, "read")).state, "");
});

test("UKG hosted authentication continues only the same tab and posting, throughout a verified login-to-registration transition", async () => {
  const host = "https://recruiting2.ultipro.com";
  const board =
    "/JobBoard/12345678-abcd-1234-abcd-123456789abc/OpportunityDetail";
  const opportunity = "?opportunityId=12345678-abcd-1234-abcd-ab1234567890";
  const first = host + "/FixtureOne" + board + opportunity;
  const second = first.replace("FixtureOne", "FixtureTwo");
  const login = "https://signin-us.ultipro.com/u/login?state=synthetic-login";
  const signup = login
    .replace("/login", "/signup")
    .replace("synthetic-login", "synthetic-signup");
  const referrer = { origin: host };
  const read = (tabId, url, proof) =>
    realApplicationRun(tabId, url, "read", undefined, proof);
  const store = sessionStorage();
  initializeApplicationRuns();
  assert.equal((await read(10, login, referrer)).accountSource, undefined);
  assert.equal((await realApplicationRun(10, signup, "start")).state, "");
  await realApplicationRun(11, first, "start");
  const run = await read(11, first);
  assert.deepEqual(await realApplicationRun(11, first, "enter"), { ok: true });
  store.tabs.set(11, { url: first });
  store.opened({ id: 12, openerTabId: 11 });
  assert.equal((await read(12, login, referrer)).accountSource, undefined);
  assert.equal((await read(11, login)).accountSource, undefined);
  assert.equal((await read(11, login, referrer)).id, run.id);
  assert.equal((await read(11, login)).accountSource, first);
  assert.equal((await read(11, signup)).accountSource, undefined);
  const signupRun = await read(11, signup, {
    digest: await ultiproAuthDigest(login),
  });
  assert.equal(signupRun.id, run.id);
  assert.equal(signupRun.accountSource, first);
  assert.equal((await realApplicationRun(11, signup, "pause")).state, "paused");
  assert.equal((await read(11, signup)).state, "paused");
  assert(!JSON.stringify([...store.values]).includes("synthetic-signup"));
  const registration =
    host +
    "/FixtureOne/AuthCode/Register?state=" +
    encodeURIComponent(
      "returnUrl=/FixtureOne" +
        board.replace("OpportunityDetail", "OpportunityApply") +
        opportunity +
        "|ta=FixtureOne",
    );
  assert.equal((await read(11, registration)).id, run.id);
  assert.equal((await read(11, first)).entered, true);
  assert.equal((await read(11, second)).id, undefined);
  assert.equal((await read(11, signup, referrer)).accountSource, undefined);
  await realApplicationRun(11, second, "start");
  assert.equal(
    (await read(11, signup, { origin: "https://unrelated.test" }))
      .accountSource,
    undefined,
  );
  assert.equal((await read(11, signup, referrer)).accountSource, undefined);
});

test("SmartRecruiters keeps only the form linked by the claimed posting in its application", async () => {
  const listing =
    "https://jobs.smartrecruiters.com/Fixture/744000000000001-engineer";
  const form =
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const store = sessionStorage();
  initializeApplicationRuns();
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  await applicationRun(2, listing, "start");
  const before = await realApplicationRun(2, listing, "read");
  assert.ok(before.id);
  for (const wrong of [
    form.replace("/Fixture/", "/Other/"),
    listing,
    form + "/success",
  ])
    await assert.rejects(realApplicationRun(2, listing, "enter", wrong));
  assert.equal((await realApplicationRun(2, listing, "enter", form)).ok, true);
  assert.deepEqual(
    await realApplicationRun(2, form + "/screening", "read"),
    before,
  );
  assert.equal((await realApplicationRun(2, listing, "enter", form)).ok, false);
  const other = form.replace("aaaaaaaa-", "bbbbbbbb-");
  assert.equal(await finishApplication(2, other), false);
  assert.equal(await finishApplication(2, form + "/success"), true);
  assert.equal((await realApplicationRun(2, other, "read")).fromJobs, false);
});

test("Dayforce identity redirects keep the pause, while another tenant starts a new application", async () => {
  sessionStorage();
  const page =
    "https://jobs.dayforcehcm.com/en-US/example/candidateportal/jobs/123";
  const identity = "https://dfid.dayforcehcm.com/globalidentity/account/login";
  await applicationRun(20, page, "start");
  await applicationRun(20, page, "pause");
  assert.equal((await applicationRun(20, identity, "read")).state, "paused");
  assert.equal((await applicationRun(20, page, "read")).state, "paused");
  assert.equal(
    (await applicationRun(20, page.replace("/example/", "/another/"), "read"))
      .state,
    "",
  );
});

test("the Jobsyn claim carries one Siemens run to the matching localized detail only", async () => {
  const guid = "A".repeat(32);
  const source = "https://jobs.sw.siemens.com/city/role/" + guid + "/job/";
  const href = "https://rr.jobsyn.org/" + guid + "10";
  const site = "https://jobs.siemens.com/zh_CN/externaljobs/";
  const detail = site + "JobDetail/123";
  for (const match of [true, false]) {
    sessionStorage();
    await realApplicationRun(12, source, "start");
    const { id } = await realApplicationRun(12, source, "read");
    const claim = (link) =>
      realApplicationRun(12, source, "enter", {
        href: link,
        requisition: "123",
      });
    await assert.rejects(claim(href + "0"));
    assert((await claim(href)).ok);
    assert(!(await claim(href)).ok);
    if (!match) {
      assert.equal(
        (await realApplicationRun(12, detail + "4", "read")).state,
        "",
      );
      continue;
    }
    assert.equal((await realApplicationRun(12, detail, "read")).id, id);
    const methods = site + "ApplicationMethods?folderId=123";
    assert((await realApplicationRun(12, detail, "enter", methods)).ok);
    assert.equal((await realApplicationRun(12, methods, "read")).id, id);
  }
});

test("Avature folder links keep one run and reject a different job or tenant", async () => {
  sessionStorage();
  const site = "https://jobs.siemens.com/en_US/externaljobs/";
  const job = site + "JobDetail/123";
  const methods = site + "ApplicationMethods?folderId=123";
  const form = site + "Register?folderId=123";
  await realApplicationRun(21, job, "start");
  const initial = await realApplicationRun(21, job, "read");
  for (const wrong of [
    form,
    methods + "&folderId=123",
    methods + "&jobId=456",
    methods.replace("123", "456"),
    methods.replace("en_US", "de_DE"),
    methods.replace("siemens.com", "siemens.com.invalid"),
    "https://intuit.avature.net/externalCareers/JobApplication?pipelineId=123",
  ])
    await assert.rejects(realApplicationRun(21, job, "enter", wrong));
  assert.equal((await realApplicationRun(21, job, "enter", methods)).ok, true);
  for (const url of [methods, form]) {
    assert.equal(JobsJobMatch.key(url), JobsJobMatch.key(job));
    assert.equal((await realApplicationRun(21, url, "read")).id, initial.id);
  }
  assert.equal((await realApplicationRun(21, job, "enter", methods)).ok, false);
  assert.equal(
    (await realApplicationRun(21, form.replace("123", "456"), "read")).state,
    "",
  );
});

test("a saved frame receipt keeps Jobs ownership when the top page rechecks the same posting", async () => {
  const top = "https://www.comeet.com/jobs/fixture/43.001/engineer/C1.77F";
  const frame = "https://www.comeet.co/jobs/43.001/C1.77F/apply";
  const store = sessionStorage();
  initializeApplicationRuns();
  const session = {};
  chrome.storage.session.set = async (data) => Object.assign(session, data);
  chrome.storage.session.get = async (key) => ({ [key]: session[key] });
  chrome.runtime = { id: "extension", sendMessage: async () => {} };
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.tabs.set(2, { url: top });
  store.opened({ id: 2, openerTabId: 1 });
  await realApplicationRun(2, frame, "start");
  const before = await realApplicationRun(2, frame, "read");
  assert.equal(before.fromJobs, true);
  const status = await storePanelStatus(2, {
    url: top,
    documentUrl: frame,
    documentId: "frame",
    id: "receipt",
    phase: "confirmed",
    closeReason: "submitted",
  });
  assert.equal(status.applicationId, before.id);
  assert.equal(status.closeReason, "submitted");
  const removed = [];
  chrome.tabs.remove = async (id) => removed.push(id);
  const request = {
    type: "jobs:auto-close",
    url: top,
    reason: status.closeReason,
    sourceDocumentId: status.documentId,
  };
  const sender = {
    id: chrome.runtime.id,
    tab: { id: 2 },
    frameId: 0,
    documentId: "top",
  };
  chrome.tabs.sendMessage = async (_, message, target) =>
    target.documentId === "frame" ? { url: frame } : request;
  assert.equal((await handleAutoClose(request, sender)).state, "closed");
  assert.deepEqual(removed, [2]);
  const other = top.replace("C1.77F", "C1.78F");
  assert.equal((await realApplicationRun(2, other, "read")).fromJobs, false);
});

test("a confirmed alias keeps the Jobs tab eligible for the shared automatic close", async (t) => {
  const store = sessionStorage();
  const source = "https://careers.fixture.org/careers/job/123456";
  const records = {};
  chrome.storage.session.get = async (key) => ({ [key]: records[key] });
  chrome.storage.session.set = async (data) => Object.assign(records, data);
  chrome.runtime = { id: "extension" };
  chrome.tabs.create = async ({ url }) => {
    store.tabs.set(2, { url });
    return { id: 2 };
  };
  await openJobsTab(1, source);
  await realApplicationRun(2, source, "start");
  const before = await realApplicationRun(2, source, "read");
  store.tabs.set(2, { url: posting });
  assert.equal(
    await endConfirmedApplication(2, posting, [JobsJobMatch.key(posting)]),
    false,
  );
  const identityKeys = [JobsJobMatch.key(source), JobsJobMatch.key(posting)];
  store.values.set("jobsSyncV1", { token: "fixture-token" });
  const requested = Promise.withResolvers();
  const reply = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", () => {
    requested.resolve();
    return reply.promise;
  });
  const reading = realApplicationRun(2, posting, "read");
  await requested.promise;
  // The receipt may be restored while the navigation lookup is in flight.
  assert.equal(await endConfirmedApplication(2, posting, identityKeys), true);
  reply.resolve(Response.json({ identity_job_keys: identityKeys }));
  const resolved = await reading;
  assert.equal(resolved.id, before.id);
  assert.equal(resolved.state, "finished");
  const status = await storePanelStatus(2, {
    url: posting,
    documentUrl: posting,
    documentId: "document",
    id: "history",
    phase: "previously-confirmed",
    closeReason: "submitted",
  });
  assert.equal(status.applicationId, before.id);
  const request = {
    type: "jobs:auto-close",
    url: posting,
    reason: status.closeReason,
    sourceDocumentId: status.documentId,
  };
  const removed = [];
  chrome.tabs.remove = async (id) => removed.push(id);
  chrome.tabs.sendMessage = async () => request;
  assert.equal(
    (
      await handleAutoClose(request, {
        id: chrome.runtime.id,
        tab: { id: 2 },
        frameId: 0,
        documentId: "document",
      })
    ).state,
    "closed",
  );
  assert.deepEqual(removed, [2]);
});

test("receipt redirects keep the same run through navigation and replay, never another posting", async () => {
  for (const [listing, receipt] of [
    [
      "https://fixture.applytojob.com/apply/AbC12345/Engineer",
      "https://fixture.applytojob.com/apply/confirm/AbC12345",
    ],
    [
      "https://fixture.breezy.hr/p/abc12345",
      "https://fixture.breezy.hr/p/abc12345/apply/submitted",
    ],
    [
      "https://jobs.lever.co/fixture/abc12345",
      "https://jobs.lever.co/fixture/abc12345/thanks",
    ],
  ]) {
    const store = sessionStorage();
    initializeApplicationRuns();
    store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
    store.opened({ id: 2, openerTabId: 1 });
    await realApplicationRun(2, listing, "start");
    const before = await realApplicationRun(2, listing, "read");
    store.updated(2, { url: receipt });
    assert.deepEqual(await realApplicationRun(2, receipt, "read"), before);
    assert.deepEqual(
      await Promise.all([
        finishApplication(2, receipt),
        finishApplication(2, receipt),
      ]),
      [true, false],
    );
    assert.deepEqual(await realApplicationRun(2, receipt, "read"), {
      ...before,
      state: "finished",
    });
    for (const other of [
      receipt.replace("12345", "12346"),
      receipt.replace("fixture", "other"),
    ])
      assert.equal(await finishApplication(2, other), false);
    assert.equal(
      (await realApplicationRun(2, receipt.replace("12345", "12346"), "read"))
        .fromJobs,
      false,
    );
  }
});

test("SuccessFactors stops retrying after a child tab takes over", async (t) => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const url = "https://brandjobs.example.test/job/Engineer/123";
  store.tabs.set(2, { url });
  await applicationRun(2, url, "start");
  const enter = () =>
    applicationRun(2, url, "enter", undefined, undefined, true, true);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  assert((await enter()).ok);
  store.opened({ id: 3, openerTabId: 2 });
  t.mock.timers.tick(10000);
  assert.deepEqual(await enter(), { ok: false, answered: "tab" });
});

test("only the same public requisition can recover its batch launch URL", async () => {
  const { values } = sessionStorage();
  chrome.tabs.create = async () => ({ id: 12 });
  const listed = "https://www.example.test/careers/list/123456";
  const destination = "https://jobs.example.test/en/jobs/123456/";
  await openJobsTab(1, listed + "?utm_source=board");
  await realApplicationRun(12, destination, "read");
  const run = values.get("jobsApplicationRun:12");
  assert.equal(redirectedLaunchPosting(destination, run), listed);
  for (const other of [
    destination.replace("123456", "123457"),
    destination.replace("example.test", "other.test"),
    destination + "?token=private",
    destination.replace("/jobs/", "/jobs/login/"),
  ])
    assert.equal(redirectedLaunchPosting(other, run), "");
  assert.equal(
    redirectedLaunchPosting(destination, { ...run, state: "started" }),
    "",
  );
  await openJobsTab(1, listed + "?token=private");
  assert.equal(values.get("jobsApplicationRun:12").launchUrl, "");
});

test("only a matching embedded Greenhouse receipt finishes the Jobs wrapper run", async () => {
  const top = "https://careers.example.org/description?gh_jid=123";
  const store = sessionStorage();
  initializeApplicationRuns();
  chrome.runtime = { id: "extension", sendMessage: async () => {} };
  const session = {};
  chrome.storage.session.set = async (data) => Object.assign(session, data);
  chrome.storage.session.get = async (key) => ({ [key]: session[key] });
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.tabs.set(2, { url: top });
  store.opened({ id: 2, openerTabId: 1 });
  await realApplicationRun(2, top, "start");
  const before = await realApplicationRun(2, top, "read");
  assert.equal(before.fromJobs, true);
  for (const token of ["456", "123"]) {
    const url =
      "https://job-boards.greenhouse.io/embed/job_app/confirmation?for=fixture&token=" +
      token;
    const sender = {
      tab: { id: 2, url: top },
      frameId: 3,
      documentId: "frame",
      url,
    };
    chrome.scripting = {
      executeScript: async () => [
        { frameId: 0, result: { url: top } },
        { frameId: 3, documentId: "frame", result: { url, direct: true } },
      ],
    };
    const status = await storePanelStatus(
      2,
      {
        url: top,
        documentUrl: url,
        documentId: "frame",
        id: "receipt",
        phase: "confirmed",
        closeReason: "submitted",
      },
      sender,
    );
    assert.equal(status.closeReason, token === "123" ? "submitted" : "");
    const run = await realApplicationRun(2, top, "read");
    assert.equal(run.id, before.id);
    assert.equal(run.state, token === "123" ? "finished" : "started");
    if (token !== "123") continue;
    const request = {
      type: "jobs:auto-close",
      url: top,
      reason: status.closeReason,
      sourceDocumentId: "frame",
    };
    const removed = [];
    chrome.tabs.remove = async (id) => removed.push(id);
    chrome.tabs.sendMessage = async (_, message, target) =>
      target.documentId === "frame" ? { url } : request;
    assert.equal(
      (
        await handleAutoClose(request, {
          ...sender,
          id: chrome.runtime.id,
          frameId: 0,
          documentId: "top",
          url: top,
        })
      ).state,
      "closed",
    );
    assert.deepEqual(removed, [2]);
  }
});

test("a claimed SAP Apply waits for the top document and binds one tenant", async () => {
  const source = "https://careers.example.org/job/Engineer/123/";
  const target = "https://career5.successfactors.eu/careers?company=alpha";
  const origin = new URL(source).origin;
  for (const [tab, destination, ref, expected] of [
    [1, target, origin, true],
    [
      2,
      "https://career-hcm20.ns2cloud.com/careers?company=alpha",
      origin,
      true,
    ],
    [1, target, "", false],
    [1, target, origin + ".invalid", false],
    [1, target + "&company=beta", origin, false],
    [1, target.replace(".eu/", ".eu.invalid/"), origin, false],
  ]) {
    const store = sessionStorage();
    initializeApplicationRuns();
    store.tabs.set(1, { url: source });
    await applicationRun(1, source, "start");
    const before = await realApplicationRun(1, source, "read");
    await applicationRun(1, source, "enter", undefined, undefined, true, true);
    if (tab === 2) store.opened({ id: tab, openerTabId: 1 });
    store.tabs.set(tab, { url: destination });
    store.updated(tab, { url: destination });
    assert.equal((await applicationRun(tab, destination, "read")).state, "");
    const run = await realApplicationRun(
      tab,
      destination,
      "read",
      undefined,
      { origin: ref },
      true,
    );
    assert.equal(run.state, expected ? "started" : "");
    if (!expected) continue;
    assert.equal(run.id, before.id);
    const register =
      destination.replace("/careers?", "/career?") + "&career_job_req_id=456";
    assert.equal(
      (await realApplicationRun(tab, register, "read")).id,
      before.id,
    );
    assert.equal(
      store.values.get("jobsApplicationRun:" + tab).queueScope,
      "successfactors:alpha",
    );
    const other =
      tab === 1
        ? register.replace("456", "457")
        : destination.replace("alpha", "beta");
    assert.equal(
      (await applicationRun(tab, other, "read", undefined, { origin })).state,
      "",
    );
  }
});

test("expired SAP entry cannot reactivate a different document", async (t) => {
  sessionStorage();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const source = "https://jobs.example.org/job/Engineer/123/";
  await applicationRun(1, source, "start");
  await applicationRun(1, source, "enter", undefined, undefined, true, true);
  t.mock.timers.tick(60001);
  const result = await applicationRun(
    1,
    "https://career.test.sapsf.com/careers?company=alpha",
    "read",
    undefined,
    { origin: new URL(source).origin },
  );
  assert.equal(result.state, "");
});

test("iCIMS hosted login keeps the original portal and job only after a matching referral", async () => {
  const portal = "https://careers-example.icims.com/jobs/123/engineer/login";
  const hosted = "https://login.icims.com/u/login";
  const origin = new URL(portal).origin;
  sessionStorage();
  await applicationRun(3, portal, "start");
  const run = await realApplicationRun(3, portal, "read");
  assert.equal((await applicationRun(3, hosted, "read")).state, "");
  assert.equal(
    (await realApplicationRun(3, hosted, "read", undefined, { origin })).id,
    run.id,
  );
  assert.equal(
    (await realApplicationRun(3, hosted + "/password", "read")).id,
    run.id,
  );
  assert.equal((await realApplicationRun(3, portal, "read")).id, run.id);
  assert.equal(
    (
      await applicationRun(3, hosted, "read", undefined, {
        origin: "https://other.icims.com",
      })
    ).state,
    "",
  );
});

test("verified host aliases keep a paused run only for the same requisition", async () => {
  for (const [source, target, wrong, replacement] of [
    [
      "https://a.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Intern_R1",
      "https://wd5.myworkdaysite.com/recruiting/a/careers/job/Boston/Intern_R1/apply",
      "/a/",
      "/b/",
    ],
    [
      "https://lifeattiktok.com/search/123",
      "https://careers.tiktok.com/position/123/detail",
      "123",
      "456",
    ],
    [
      "https://careers.oracle.com/en/sites/jobsearch/job/123",
      "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/123/apply",
      "CX_45001",
      "CX_99999",
    ],
  ]) {
    sessionStorage();
    await applicationRun(4, source, "start");
    await applicationRun(4, source, "pause");
    assert.equal((await applicationRun(4, target, "read")).state, "paused");
    assert.equal(
      (await applicationRun(4, target.replace(wrong, replacement), "read"))
        .state,
      "",
    );
  }
});

test("Avature hosted registration keeps its posting across steps but not tenants or jobs", async () => {
  sessionStorage();
  for (const [family, key] of [
    ["careers", "jobId"],
    ["externalCareers", "pipelineId"],
    ["externaljobs", "folderId"],
  ]) {
    const base = "https://one.avature.net/en_US/" + family + "/";
    const form = base + "Register?" + key + "=123";
    const previous = form.replace("Register", "JobApplication");
    for (const next of [
      form.replace("123", "456"),
      form.replace("one.", "two."),
    ]) {
      await realApplicationRun(72, previous, "start");
      const initial = await realApplicationRun(72, previous, "read");
      assert(initial.id);
      assert.equal((await realApplicationRun(72, form, "read")).id, initial.id);
      assert.equal((await realApplicationRun(72, next, "read")).state, "");
    }
  }
});

test("Google sign-in retains the Jobs run through Workday receipt and automatic close", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const records = {};
  chrome.storage.session.get = async (key) => ({ [key]: records[key] });
  chrome.storage.session.set = async (data) => Object.assign(records, data);
  chrome.runtime = { id: "extension" };
  store.tabs.set(1, { url: JobsBrand.origin });
  store.tabs.set(2, { url: posting });
  store.opened({ id: 2, openerTabId: 1 });
  await realApplicationRun(2, posting, "start");
  const before = await realApplicationRun(2, posting, "read");
  const provider = "https://accounts.google.com/v3/signin/identifier";
  store.tabs.set(2, { url: provider });
  store.updated(2, { url: provider });
  assert.equal((await realApplicationRun(2, provider, "read")).state, "");
  store.tabs.set(2, { url: posting });
  assert.deepEqual(await realApplicationRun(2, posting, "read"), before);
  const url = login.replace("/login", "/jobTasks/completed/application");
  store.tabs.set(2, { url });
  store.updated(2, { url });
  const status = await storePanelStatus(2, {
    url,
    documentUrl: url,
    documentId: "top",
    id: "receipt",
    phase: "confirmed",
    closeReason: "submitted",
  });
  assert.equal(status.applicationId, before.id);
  assert.equal(status.closeReason, "submitted");
  const request = {
    type: "jobs:auto-close",
    url,
    reason: "submitted",
    sourceDocumentId: "top",
  };
  const removed = [];
  chrome.tabs.sendMessage = async () => request;
  chrome.tabs.remove = async (id) => removed.push(id);
  await handleAutoClose(request, {
    id: chrome.runtime.id,
    tab: { id: 2 },
    frameId: 0,
    documentId: "top",
  });
  assert.deepEqual(removed, [2]);
});

test("a branded Eightfold Apply reaches the matching Workday tenant only from its own board", async () => {
  const source = "https://jobs.acme.com/careers/job/123456";
  const target = posting.replace("/applyManually", "?source=Eightfold");
  for (const [origin, destination, expected] of [
    ["https://jobs.acme.com", target, "started"],
    ["https://jobs.other.com", target, ""],
    ["https://jobs.acme.com", target.replace("acme.", "other."), ""],
  ]) {
    const store = sessionStorage();
    initializeApplicationRuns();
    store.tabs.set(1, { url: JobsBrand.origin });
    store.tabs.set(2, { url: source });
    store.opened({ id: 2, openerTabId: 1, url: source });
    await realApplicationRun(2, source, "start");
    const before = await realApplicationRun(2, source, "read");
    await realApplicationRun(2, source, "enter", undefined, undefined, true);
    store.tabs.set(2, { url: destination });
    store.updated(2, { url: destination });
    const next = await realApplicationRun(2, destination, "read", undefined, {
      origin,
    });
    assert.equal(next.state, expected);
    if (expected) {
      assert.equal(next.id, before.id);
      assert.equal(next.fromJobs, true);
      assert.equal(
        (await realApplicationRun(2, posting, "read")).id,
        before.id,
      );
    }
  }
});

test("a Google round trip preserves a pause and cannot start another requisition", async () => {
  sessionStorage();
  const provider = "https://accounts.google.com/signin";
  await realApplicationRun(2, posting, "start");
  await realApplicationRun(2, posting, "pause");
  const paused = await realApplicationRun(2, posting, "read");
  await realApplicationRun(2, provider, "read");
  assert.deepEqual(await realApplicationRun(2, posting, "read"), paused);
  await realApplicationRun(2, provider, "read");
  const other = await realApplicationRun(
    2,
    posting.replace("_R1", "_R2"),
    "read",
  );
  assert.equal(other.state, "");
  assert.equal(other.fromJobs, false);
});
