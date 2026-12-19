import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture } from "./helpers/account-memory.mjs";
import { JSDOM } from "jsdom";
import { readModule, functionBlock } from "./helpers/module-source.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import {
  applicationRun as realApplicationRun,
  finishApplication,
  initializeApplicationRuns,
  openJobsTab,
  signInAttempt as runSignInAttempt,
} from "../src/custom/application-run.js";
import { JobsBrand } from "../src/custom/brand.js";
import { ultiproAuthDigest } from "../src/custom/ultipro-account.js";
initializeJobMatchRules();
initializeJobMatch();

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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const posting =
  "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Intern_R1/apply/applyManually";
const login = "https://acme.wd5.myworkdayjobs.com/en-US/careers/login";
const other =
  "https://other.wd1.myworkdayjobs.com/en-US/ext/job/Remote/Analyst_R2/apply";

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

test("a fast batch page reads the Jobs launch before deciding whether to start", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  let firstRead;
  chrome.tabs.create = async ({ url }) => {
    store.opened({ id: 2, pendingUrl: url });
    firstRead = applicationRun(2, url, "read");
    return { id: 2 };
  };
  await openJobsTab(7, posting);
  assert.deepEqual(await firstRead, {
    state: "",
    fromJobs: true,
    entered: false,
  });
  assert.equal((await applicationRun(3, posting, "read")).fromJobs, false);
});

test("Jobs opener is remembered before the first read; Apply children inherit started and paused applications", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  assert.deepEqual(await applicationRun(2, posting, "read"), {
    state: "",
    fromJobs: true,
    entered: false,
  });
  await applicationRun(2, posting, "start");
  assert.deepEqual(await applicationRun(2, posting, "enter"), { ok: true });
  store.tabs.set(2, { url: posting });
  for (const [id, state] of [
    [3, "started"],
    [4, "paused"],
  ]) {
    if (state === "paused") await applicationRun(2, posting, "pause");
    store.opened({ id, openerTabId: 2 });
    assert.deepEqual(await applicationRun(id, posting, "read"), {
      state,
      fromJobs: true,
      entered: true,
    });
  }
  assert.deepEqual(
    await applicationRun(5, posting, "read"),
    { state: "", fromJobs: false, entered: false },
    "a known posting alone is not a Jobs opener",
  );
});

test("a receipt before Start keeps its Jobs opener only for that posting after finishing", async () => {
  for (const receipt of [
    "https://fixture.breezy.hr/p/abc123-engineer/apply/submitted",
    "https://jobs.lever.co/fixture/97f4f811-1212-4123-b456-123456789abc/already-received",
    posting,
  ]) {
    const store = sessionStorage();
    initializeApplicationRuns();
    store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
    store.opened({ id: 2, openerTabId: 1 });
    assert.equal(await finishApplication(2, receipt), true);
    assert.deepEqual(await applicationRun(2, receipt, "read"), {
      state: "finished",
      fromJobs: true,
      entered: false,
    });
    const next = receipt
      .replace("abc123", "abc124")
      .replace("97f4f811", "97f4f812")
      .replace("R1", "R2");
    assert.equal((await applicationRun(2, next, "read")).fromJobs, false);
  }
});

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

test("SuccessFactors keeps one Apply claim across languages and releases it for another posting", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const url =
    "https://careers.fixture.test/job/Engineer/123/?ats=successfactors";
  const localized =
    "https://careers.fixture.test/job/Ingenieur/123/?locale=fr_FR#apply";
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.tabs.set(2, { url });
  store.opened({ id: 2, openerTabId: 1 });
  assert((await applicationRun(2, url, "read")).fromJobs);
  await applicationRun(2, url, "start");
  assert((await applicationRun(2, url, "enter")).ok);
  store.tabs.set(2, { url: localized });
  assert((await applicationRun(2, localized, "read")).entered);
  assert.equal((await applicationRun(2, localized, "enter")).ok, false);
  const other = localized.replace("/123/", "/456/");
  store.tabs.set(2, { url: other });
  assert.deepEqual(await applicationRun(2, other, "read"), {
    state: "",
    fromJobs: false,
    entered: false,
  });
});

test("an older SuccessFactors direct Apply claim survives reload and a translated URL", async () => {
  const store = sessionStorage();
  const original = "https://jobs.fixture.test/job/Engineer/123/";
  const translated =
    "https://jobs.fixture.test/job/Ingenieur/123/?locale=fr_FR";
  store.tabs.set(3, { url: translated });
  store.values.set("jobsApplicationRun:3", {
    host: "jobs.fixture.test",
    company: "",
    state: "started",
    id: "older-application",
    at: Date.now(),
    entered: JobsJobMatch.key(original),
  });
  const run = await realApplicationRun(3, translated, "read");
  assert.equal(run.id, "older-application");
  assert(run.entered);
  assert.equal((await applicationRun(3, translated, "enter")).ok, false);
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

test("UKG carries the posting through its Quick Apply route and requires its exact identity on a recruiting host change", async () => {
  sessionStorage();
  const posting =
    "https://recruiting2.ultipro.com/fixture/JobBoard/12345678-abcd-1234-abcd-123456789abc/OpportunityDetail?opportunityId=12345678-0000-1234-abcd-123456789abc";
  const entry = posting.replace("/OpportunityDetail", "/QuickApply");
  const otherHost = "https://recruiting.ultipro.com";
  const alias = entry.replace(
    "recruiting2.ultipro.com",
    "recruiting.ultipro.com",
  );
  const login = "https://signin-us.ultipro.com/u/login";
  for (const [tabId, hop, origin, continues] of [
    [20, entry.split("?")[0], new URL(posting).origin, true],
    [21, alias, otherHost, true],
    [22, alias.split("?")[0], otherHost, false],
    [23, alias.replace("12345678-0000", "12345678-0001"), otherHost, false],
    [24, alias.replace("/fixture/", "/other/"), otherHost, false],
    [25, alias, new URL(posting).origin, false],
  ]) {
    await realApplicationRun(tabId, posting, "start");
    const original = await realApplicationRun(tabId, posting, "read");
    await realApplicationRun(tabId, hop, "read");
    const auth = await realApplicationRun(tabId, login, "read", undefined, {
      origin,
    });
    assert.equal(auth.accountSource, continues ? posting : undefined);
    assert.equal(auth.id, continues ? original.id : undefined);
  }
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

test("a branded iCIMS Apply carries the run to the same requisition and adopts the ATS company queue", async () => {
  const listing = "https://careers.fixture.test/jobs/123?icims=1&lang=en-us";
  const login = "https://careers-fixture.icims.com/jobs/123/login";
  const form = login.replace("/login", "/engineer/candidate");
  const otherJob = login.replace("/123/", "/456/");
  const store = sessionStorage();
  initializeApplicationRuns();
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  await applicationRun(2, listing, "start");
  const before = await realApplicationRun(2, listing, "read");
  assert.ok(before.id);
  assert.equal(before.fromJobs, true);

  for (const wrong of [
    otherJob,
    login.replace(".com", ".com.fixture.test"),
    login.replace("https://", "http://"),
    form,
  ])
    await assert.rejects(realApplicationRun(2, listing, "enter", wrong));
  assert.equal((await realApplicationRun(2, listing, "enter", login)).ok, true);
  assert.deepEqual(
    await realApplicationRun(2, login + "?src=fixture", "read"),
    before,
  );
  assert.deepEqual(await realApplicationRun(2, form, "read"), before);
  assert.equal((await realApplicationRun(2, listing, "read")).entered, true);
  assert.equal(
    (await realApplicationRun(2, listing, "enter", login)).ok,
    false,
  );
  assert.equal((await applicationRun(3, otherJob, "start")).state, "queued");
  assert.equal(await finishApplication(2, otherJob), false);
  assert.equal(await finishApplication(2, form), true);
  assert.equal((await applicationRun(3, otherJob, "read")).state, "started");
});

test("a site-prefixed iCIMS posting keeps its application across the login handoff", async () => {
  const listing = "https://jobs.fixture.test/careers-home/jobs/123";
  const target = "https://careers-fixture.icims.com/jobs/123/login";
  sessionStorage();
  initializeApplicationRuns();
  await applicationRun(2, listing, "start");
  const { id } = await realApplicationRun(2, listing, "read");
  assert.ok(id);
  await assert.rejects(
    realApplicationRun(2, listing, "enter", target.replace("123", "456")),
  );
  assert.deepEqual(await applicationRun(2, listing, "enter", target), {
    ok: true,
  });
  assert.equal((await realApplicationRun(2, target, "read")).id, id);
});

test("Lever's receipt retains the Jobs application and another posting clears it", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const listing =
    "https://jobs.eu.lever.co/fixture/97f4f811-994c-4116-af95-07f861d6653f";
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  await applicationRun(2, listing + "/apply", "start");
  const before = await realApplicationRun(2, listing, "read");
  assert.ok(before.id);
  assert.equal(before.fromJobs, true);
  assert.deepEqual(
    await realApplicationRun(2, listing + "/thanks", "read"),
    before,
  );
  const duplicate = listing + "/already-received?ms=1700000000000";
  assert.deepEqual(await realApplicationRun(2, duplicate, "read"), before);
  const unrelated = duplicate.replace("97f4f811", "97f4f812");
  assert.equal(await finishApplication(2, unrelated), false);
  assert.equal(await finishApplication(2, duplicate), true);
  assert.equal((await applicationRun(2, unrelated, "read")).fromJobs, false);
});

test("a Breezy receipt finishes only its original Jobs-opened application", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  const form = "https://fixture.breezy.hr/p/abc123-engineer/apply";
  await applicationRun(2, form, "start");
  const receipt = form + "/submitted";
  const before = await realApplicationRun(2, form, "read");
  assert.equal(before.fromJobs, true);
  assert.deepEqual(await realApplicationRun(2, receipt, "read"), before);
  assert.equal(
    await finishApplication(2, receipt.replace("abc123", "abc124")),
    false,
  );
  assert.equal(await finishApplication(2, receipt), true);
});

test("a tab's application keeps its started or paused state through the employer's sign-in pages and ends at another employer", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const reading = (state) => ({ state, fromJobs: false, entered: false });
  assert.deepEqual(await applicationRun(7, posting, "read"), reading(""));
  assert.deepEqual(await applicationRun(7, posting, "start"), {
    state: "started",
  });
  assert.deepEqual(await applicationRun(7, login, "read"), reading("started"));
  assert.deepEqual(await applicationRun(7, login, "pause"), {
    state: "paused",
  });
  assert.deepEqual(await applicationRun(7, posting, "read"), reading("paused"));
  assert.deepEqual(await applicationRun(8, posting, "read"), reading(""));
  await applicationRun(7, posting, "resume");
  assert.deepEqual(
    store.messages,
    ["started", "paused", "started"].map((state) => ({
      tabId: 7,
      message: { type: "jobs:application-run-changed", state },
    })),
    "each run change is broadcast to every frame of its tab",
  );
  assert.deepEqual(await applicationRun(7, other, "read"), reading(""));
  assert.equal(store.values.size, 0, "another employer is a new application");
  await assert.rejects(applicationRun(7, posting, "submit"), /Unknown/);
  await applicationRun(9, posting, "start");
  store.close(9);
  await delay(0);
  assert.equal(store.values.size, 0, "closing the tab ends its application");
});

test("fallback sign-in is attempted once per application and site and never inferred successful from leaving a form", async () => {
  sessionStorage();
  assert.deepEqual(await signInAttempt(login, "check"), { attempted: false });
  await signInAttempt(login, "begin");
  assert.deepEqual(await signInAttempt(posting, "check"), { attempted: true });
  assert.deepEqual(await signInAttempt(other, "check"), { attempted: false });
  await assert.rejects(signInAttempt(login, "succeeded"), /Unknown/);
  assert.deepEqual(await signInAttempt(login, "check"), { attempted: true });
  await assert.rejects(signInAttempt(login, "retry"), /Unknown/);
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

test("Dayforce claims the guest choice separately and retains the run through the guest form", async () => {
  const store = sessionStorage();
  const detail =
    "https://jobs.dayforcehcm.com/en-US/fixture/candidateportal/jobs/123";
  const choice = detail + "/apply?flowSelection=true";
  const form = detail + "/apply/manualApplication?applicationSource=Manual";
  await realApplicationRun(20, detail, "start");
  const run = await realApplicationRun(20, detail, "read");
  assert((await realApplicationRun(20, detail, "enter")).ok);
  const claims = await Promise.all([
    realApplicationRun(20, choice, "continue-entry"),
    realApplicationRun(20, choice, "continue-entry"),
  ]);
  assert.equal(claims.filter((claim) => claim.ok).length, 1);
  assert.equal((await realApplicationRun(20, form, "read")).id, run.id);
  await realApplicationRun(20, form, "pause");
  await assert.rejects(
    realApplicationRun(20, choice, "continue-entry"),
    /尚未开始/,
  );
  await realApplicationRun(20, choice, "resume");
  assert.equal(
    (await realApplicationRun(20, choice, "continue-entry")).ok,
    false,
  );
  assert.equal((await realApplicationRun(20, detail, "enter")).ok, false);
  assert.equal(
    (await realApplicationRun(20, form.replace("/123/", "/456/"), "read")).id,
    undefined,
  );

  // A paused form left by a pre-update build keeps its run and pause.
  await realApplicationRun(21, detail, "start");
  await realApplicationRun(21, detail, "pause");
  const record = store.values.get("jobsApplicationRun:21");
  record.job = JSON.stringify([
    "jobs.dayforcehcm.com",
    "path",
    new URL(form).pathname,
  ]);
  const migrated = await realApplicationRun(21, choice, "read");
  assert.equal(migrated.id, record.id);
  assert.equal(migrated.state, "paused");
});

test("Dover queues postings by the employer shown on the current application", async () => {
  const { tabs } = sessionStorage();
  const post = (id) => "https://jobs.dover.com/job/" + id;
  const first = post("aaaaaaaa-1111-4111-8111-111111111111");
  const second = post("bbbbbbbb-2222-4222-8222-222222222222");
  const third = post("cccccccc-3333-4333-8333-333333333333");
  tabs.set(21, {
    url: first,
    title: "Apply for Engineering Intern at Example A",
  });
  tabs.set(22, { url: second, title: "Dover" });
  tabs.set(23, { url: third, title: "Apply for Platform Intern at Example A" });
  assert.equal((await applicationRun(21, first, "start")).state, "started");
  assert.equal((await applicationRun(22, second, "start")).state, "queued");
  tabs.set(22, {
    url: second,
    title: "Apply for Engineering Intern at Example B",
  });
  assert.equal((await applicationRun(22, second, "read")).state, "started");
  assert.equal((await applicationRun(23, third, "start")).state, "queued");
  await applicationRun(21, first, "pause");
  assert.equal((await applicationRun(23, third, "read")).state, "queued");
  assert.equal(await finishApplication(21, third), false);
  assert.equal((await applicationRun(23, third, "read")).state, "queued");
  assert.equal(await finishApplication(21, first), true);
  assert.equal((await applicationRun(23, third, "read")).state, "started");
});

test("Dover wakes an existing host-wide application when its tab identifies the employer", async () => {
  const store = sessionStorage();
  initializeApplicationRuns();
  const uuid = "dddddddd-4444-4444-8444-444444444444";
  const url = "https://jobs.dover.com/job/" + uuid;
  const key = "jobsApplicationRun:24";
  store.tabs.set(24, { url, title: "Dover" });
  store.values.set("jobsCompanyApplicationsV1", {
    rows: {
      24: {
        scope: "jobs.dover.com",
        app: "existing-run",
        order: 1,
        seq: 2,
        paused: false,
      },
    },
    owners: { "jobs.dover.com": "existing-run" },
    finished: {},
    sequence: 2,
  });
  store.values.set(key, {
    id: "existing-run",
    job: "",
    state: "started",
    company: "",
    host: "jobs.dover.com",
    queueScope: "jobs.dover.com",
    at: Date.now(),
    fromJobs: true,
  });
  assert.equal((await applicationRun(24, url, "read")).state, "queued");
  store.tabs.get(24).title = "Apply for Intern at Example B";
  store.updated(24, { title: store.tabs.get(24).title });
  await delay(0);
  assert.ok(
    store.messages.some((m) => m.tabId === 24 && m.message.state === "started"),
  );
  assert.equal(store.values.get(key).id, "existing-run");
  assert.equal(store.values.get(key).fromJobs, true);
  const alias = "https://app.dover.io/apply/job/" + uuid;
  assert.equal((await applicationRun(24, alias, "read")).state, "started");
  assert.equal(await finishApplication(24, alias), true);
});

const runtime = await Promise.all(
  [
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "form-pipeline",
  ].map((name) =>
    readWithDependencies(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const controls = await readModule(
  new URL("../source/content/shared/dom-controls.js", import.meta.url),
  "utf8",
);
const steps = await readWithDependencies(
  new URL("../source/content/shared/application-steps.js", import.meta.url),
  "utf8",
);
const workday = await readModule(
  new URL("../source/content/adapters/workday.js", import.meta.url),
  "utf8",
);
function page(html, url = login) {
  const w = new JSDOM("<!doctype html><body>" + html + "</body>", {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  }).window;
  const attempts = [];
  const backend = memoryFixture();
  backend.sender.url = url;
  backend.current.email = "applicant@example.test";
  const ready = backend.act("submitted", { mode: "default" });
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        attempts.push(message.action);
        await ready;
        if (w.attempted && !(await backend.read()).flow.login)
          await backend.act("claim", {
            automatic: "login",
            revision: (await backend.read()).revision,
            flowRevision: (await backend.read()).flow.revision,
            at: 1,
          });
        return {
          data: await backend.api.act(backend.sender, message.action, message),
        };
      },
    },
  };
  runtime.forEach((code) => w.eval(code));
  w.eval(controls);
  w.eval(steps);
  w.eval(functionBlock(workday, "workdayFillAccount"));
  w.eval(functionBlock(workday, "workdayAccountStep"));
  return { w, attempts, value: (id) => w.document.getElementById(id).value };
}

test("waits and watchers an adapter started end with its page session", async () => {
  const { w } = page("<main></main>");
  try {
    const session = new w.AbortController();
    w.jobsBindLifecycle(session.signal);
    let settled = false,
      seen = 0;
    w.jobsWaitForXPathNodes("//*[@id='late']").then(() => (settled = true));
    w.jobsWatchXPathPresence("//*[@id='late']", () => seen++);
    const slept = w.jobsDelay(20).then(() => (settled = true));
    session.abort("application-run");
    w.document.querySelector("main").innerHTML = '<p id="late"></p>';
    await delay(60);
    assert.equal(settled, false, "a paused application writes nothing later");
    assert.equal(seen, 0);
    void slept;
    const next = new w.AbortController();
    w.jobsBindLifecycle(next.signal);
    assert.equal((await w.jobsWaitForXPathNodes("//*[@id='late']")).length, 1);
    assert.equal(await w.jobsWaitForXPathRemoval("//*[@id='late']", 30), null);
  } finally {
    w.close();
  }
});

const signIn = `<form>
  <input data-automation-id="email" id="email">
  <input type="password" data-automation-id="password" id="password">
  <div data-automation-id="click_filter" role="button" aria-label="Sign In" id="go">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true" tabindex="-2">Sign In</button>
</form>`;
const account = {
  accountEmail: "applicant@example.test",
  accountPassword: "synthetic-only",
};
const button = "//*[@data-automation-id='signInSubmitButton']";

test("Workday Sign In is pressed once when the person's settings allow it and the form is left after it", async () => {
  const { w, attempts, value } = page(signIn);
  try {
    const reports = [];
    let presses = 0,
      submitted;
    w.document.getElementById("go").onclick = () => {
      presses++;
      submitted = [value("email"), value("password")];
      w.document.querySelector("form").remove();
    };
    await w.workdayAccountStep(
      "sign-in",
      button,
      account,
      { autoClickNextPage: true },
      (phase) => reports.push(phase),
    );
    assert.deepEqual(submitted, [
      account.accountEmail,
      account.accountPassword,
    ]);
    assert.equal(presses, 1);
    assert.deepEqual(reports, []);
    assert.deepEqual(attempts, ["read", "claim", "read", "pressed"]);
  } finally {
    w.close();
  }
});

test("Workday sign-in leaves the click to the person when their settings, their own entry or an earlier attempt says so", async () => {
  for (const scenario of [
    { settings: {}, expected: "ready-sign-in", attempts: ["read"] },
    {
      settings: { autoClickNextPage: true },
      prefilled: true,
      expected: "sign-in-yours",
      attempts: ["read"],
    },
    {
      settings: { autoClickNextPage: true },
      account: { accountEmail: account.accountEmail },
      expected: "sign-in-yours",
      attempts: ["read"],
    },
    {
      settings: { autoClickNextPage: true },
      attempted: true,
      expected: "manual-account",
      attempts: ["read"],
    },
  ]) {
    const { w, attempts, value } = page(signIn);
    try {
      if (scenario.prefilled)
        w.document.getElementById("password").value = "typed-by-person";
      w.attempted = scenario.attempted;
      const reports = [];
      let presses = 0;
      w.document.getElementById("go").onclick = () => presses++;
      await w.workdayAccountStep(
        "sign-in",
        button,
        scenario.account || account,
        scenario.settings,
        (phase, meta) => {
          if (scenario.attempted) assert.equal(meta?.reason, "unconfirmed");
          reports.push(phase);
        },
      );
      assert.equal(presses, 0, scenario.expected);
      assert.deepEqual(reports, [scenario.expected]);
      assert.deepEqual(attempts, scenario.attempts);
      assert.equal(value("email"), account.accountEmail);
      if (scenario.prefilled)
        assert.equal(value("password"), "typed-by-person");
    } finally {
      w.close();
    }
  }
});

test("a Sign In that does not leave the form is reported once and never pressed again", async () => {
  const { w, attempts } = page(signIn);
  try {
    const reports = [];
    // The site keeps its form after a rejected password; shorten the wait.
    const until = w.JobsDOMWait.until;
    w.JobsDOMWait = {
      ...w.JobsDOMWait,
      until: (read, options) => until(read, { ...options, timeout: 30 }),
    };
    await w.workdayAccountStep(
      "sign-in",
      button,
      account,
      { autoClickNextPage: true },
      (phase) => reports.push(phase),
    );
    assert.deepEqual(reports, ["signing-in", "sign-in-attempted"]);
    assert.deepEqual(attempts, ["read", "claim", "read", "pressed"]);
  } finally {
    w.close();
  }
});

test("Workday registration is filled and left for the person to press Create Account", async () => {
  const { w, value, attempts } = page(`<form>
    <input data-automation-id="email" id="email">
    <input type="password" data-automation-id="password" id="password">
    <input type="password" data-automation-id="verifyPassword" id="verify">
    <div data-automation-id="click_filter" role="button" aria-label="Create Account" id="go">Create Account</div><button type="button" data-automation-id="createAccountSubmitButton" aria-hidden="true" tabindex="-2">Create Account</button>
  </form>`);
  try {
    const reports = [];
    let presses = 0;
    w.document.getElementById("go").onclick = () => presses++;
    await w.workdayAccountStep(
      "create-account",
      "//*[@data-automation-id='createAccountSubmitButton']",
      account,
      { autoClickNextPage: true, autoSubmit: true },
      (phase) => reports.push(phase),
    );
    assert.equal(value("verify"), account.accountPassword);
    assert.equal(presses, 0);
    assert.deepEqual(reports, ["create-account"]);
    assert.deepEqual(attempts, ["read"]);
  } finally {
    w.close();
  }
});

test("the Intuit Apply link carries one application across the localized Avature pages", async () => {
  const posting =
    "https://jobs.intuit.com/job/city/engineer/123/987654?cid=board";
  const apply =
    "https://intuit.avature.net/externalCareers/JobApplication?pipelineId=456";
  const chooser = apply.replace("/externalCareers/", "/en_US/externalCareers/");
  const form = chooser.replace("/JobApplication?", "/Register?");
  const store = sessionStorage();
  initializeApplicationRuns();
  store.tabs.set(1, { url: JobsBrand.origin + "/jobs" });
  store.opened({ id: 2, openerTabId: 1 });
  await applicationRun(2, posting, "start");
  const started = await realApplicationRun(2, posting, "read");
  const other = form.replace("456", "789");
  assert.equal((await applicationRun(3, other, "start")).state, "queued");

  for (const wrong of [
    apply.replace("intuit.avature.net", "other.avature.net"),
    apply.replace("https://", "http://"),
    apply + "&pipelineId=789",
    form,
  ])
    await assert.rejects(realApplicationRun(2, posting, "enter", wrong));
  assert.deepEqual(await realApplicationRun(2, posting, "enter", apply), {
    ok: true,
  });
  assert.deepEqual(await realApplicationRun(2, chooser, "read"), started);
  assert.deepEqual(await realApplicationRun(2, form, "read"), started);
  assert.equal((await realApplicationRun(2, posting, "read")).entered, true);
  assert.equal(
    (await realApplicationRun(2, posting, "enter", apply)).ok,
    false,
  );
  assert.equal((await realApplicationRun(2, other, "read")).state, "");
  assert.equal((await applicationRun(3, other, "read")).state, "started");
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

test("Disney posting carries one run through Phenom's redirect for the selected requisition", async () => {
  sessionStorage();
  const posting = "https://www.disneycareers.com/en/job/city/role/391/123";
  const apply =
    "https://join.disneycareers.com/global/en/apply?jobSeqNo=ABC456";
  const wizard = apply.replace("/apply?", "/hvhapply?");
  await realApplicationRun(21, posting, "start");
  const first = await realApplicationRun(21, posting, "read");
  for (const bad of [
    apply.replace("join.", "other."),
    apply.replace("https:", "http:"),
    apply + "&jobSeqNo=ABC789",
    apply.replace("ABC456", ""),
    wizard,
  ])
    await assert.rejects(realApplicationRun(21, posting, "enter", bad));
  assert.deepEqual(await realApplicationRun(21, posting, "enter", apply), {
    ok: true,
  });
  assert.deepEqual(await realApplicationRun(21, apply, "read"), first);
  assert.deepEqual(await realApplicationRun(21, wizard, "read"), first);
  assert.equal(
    (await realApplicationRun(21, posting, "enter", apply)).ok,
    false,
  );
  assert.equal(
    (await realApplicationRun(21, wizard.replace("456", "789"), "read")).state,
    "",
  );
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

test("only explicit pause and resume renews the same posting entry once", async () => {
  for (const url of [
    "https://jobs.fixture.test/job/Role/123/",
    "https://tenant.avature.net/careers/JobDetail/123",
  ]) {
    const store = sessionStorage();
    store.tabs.set(3, { url });
    const run = (action) => realApplicationRun(3, url, action);
    await run("start");
    assert((await run("enter")).ok);
    await run("read");
    assert.equal((await run("enter")).ok, false);
    await run("pause");
    await run("resume");
    assert((await run("enter")).ok);
    assert.equal((await run("enter")).ok, false);
  }
});
