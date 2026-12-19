import { readModule, readTestModule } from "./helpers/module-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
const read = (name) =>
  readModule(new URL("../src/custom/" + name + ".js", import.meta.url), "utf8");
const [rules, matchRules, match, content, panelState, sync] = await Promise.all(
  [
    "availability-rules",
    "job-match-rules",
    "job-match",
    "job-availability",
    "panel-state",
    "sync",
  ].map(read),
);
const url =
  "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Test/Engineer_R123";
const quote = "The page you are looking for doesn't exist.";
const id = "ccohapahbamkcbgkpegidkpknoeikiko";
const tick = () => new Promise((resolve) => setImmediate(resolve));

function page(html, href = url, supported = () => false, respond = undefined) {
  const dom = new JSDOM(html, {
    url: href,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.HTMLElement.prototype.getClientRects = () => [{ width: 300, height: 40 }];
  const sent = [],
    views = [];
  let now = 0,
    listener;
  const timers = new Map();
  let seq = 0;
  w.Date.now = () => now;
  w.setTimeout = (fn, ms) => {
    timers.set(++seq, { fn, at: now + ms });
    return seq;
  };
  w.clearTimeout = (id) => timers.delete(id);
  w.chrome = {
    runtime: {
      id,
      onMessage: { addListener: (fn) => (listener = fn) },
      sendMessage: async (msg) => {
        sent.push(msg);
        if (respond) return respond(msg);
        return { state: "pending", event_id: "test-event" };
      },
    },
  };
  for (const source of [rules, matchRules, match, content]) w.eval(source);
  w.JobsAvailability?.attach(
    (data) => views.push(data),
    () => supported(w),
  );
  return {
    dom,
    w,
    sent,
    views,
    reply: (data) =>
      listener({ type: "jobs:availability-result", url, data }, { id }),
    advance: async (ms) => {
      now += ms;
      for (const [id, t] of [...timers])
        if (t.at <= now) {
          timers.delete(id);
          await t.fn();
        }
      await tick();
    },
  };
}

test("client and service terminal-message contract covers posting references without matching prose", async () => {
  const cases = JSON.parse(
    await fs.readFile(
      new URL(
        "../../../services/jobs-radar/tests/fixtures/job-availability-messages.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const h = page("<body/>");
  try {
    for (const [text, expected] of cases)
      assert.equal(
        h.w.JobsAvailabilityRules.code(text) || null,
        expected,
        text,
      );
  } finally {
    h.dom.window.close();
  }
});

test("missing postings report the visible heading or requested-job statement once", async () => {
  const href = "https://jobs.ashbyhq.com/example/removed-posting";
  const heading = "Job not found";
  const statement = "The job you requested was not found.";
  for (const [html, expected] of [
    [`<h1>${heading}</h1><p>${statement}</p>`, heading],
    [`<p>${statement}</p>`, statement],
  ]) {
    const h = page(html, href);
    try {
      assert.equal(h.sent.length, 0);
      await h.advance(1600);
      assert.equal(h.sent.length, 1);
      assert.equal(h.sent[0].code, "job_missing");
      assert.equal(h.sent[0].quote, expected);
      assert.equal(h.sent[0].url, href);
      assert.match(h.views.at(-1).message, /岗位已失效/);
      await h.advance(1600);
      assert.equal(h.sent.length, 1);
    } finally {
      h.dom.window.close();
    }
  }
  for (const html of [
    `<h1 hidden>${heading}</h1><p aria-hidden="true">${statement}</p>`,
    `<div data-jobs-owner><h1>${heading}</h1><p>${statement}</p></div>`,
    `<h1>Example: ${heading}</h1><p>If ${statement.toLowerCase()}</p>`,
  ]) {
    const h = page(html, href);
    try {
      await h.advance(1600);
      assert.equal(h.sent.length, 0);
    } finally {
      h.dom.window.close();
    }
  }
});

test("a jobless redirect requires a visible terminal statement on the official route", async () => {
  const url = "https://metacareers.com/jobs/position-not-available/";
  const text = "Sorry, this job is no longer available";
  for (const [href, html] of [
    [url, "<p>Search Meta Careers</p>"],
    [url, `<p hidden>${text}</p>`],
    [url, `<p>${text} if you miss the deadline.</p>`],
    ["https://metacareers.com/jobsearch/", `<p>${text}</p>`],
    ["https://example.org/jobs/position-not-available/", `<p>${text}</p>`],
  ]) {
    const h = page(html, href);
    try {
      await h.advance(1600);
      assert.equal(h.sent.length, 0, href);
      assert.equal(h.views.length, 0);
    } finally {
      h.dom.window.close();
    }
  }
});

test("company-hosted terminal pages use a live adapter marker, not a generic job ID", async () => {
  const href = "https://careers.example.org/careers/us/en/job/123?gh_jid=123";
  const text =
    "We're Sorry… The Job You Are Trying To Apply For Has Been Filled.";
  const supported = (w) => !!w.document.querySelector("head[data-ph-id]");
  for (const [head, body, expected] of [
    ['<head data-ph-id="page">', `<h1>${text}</h1>`, true],
    ["<head>", `<h1>${text}</h1>`, false],
    [
      '<head data-ph-id="page">',
      `<h1 hidden="until-found">${text}</h1>`,
      false,
    ],
    [
      '<head data-ph-id="page">',
      `<div data-jobs-owner><h1>${text}</h1></div>`,
      false,
    ],
  ]) {
    const h = page(`${head}</head><body>${body}</body>`, href, supported);
    try {
      await h.advance(1600);
      assert.equal(h.sent.length, expected ? 1 : 0);
      if (expected) {
        assert.equal(h.sent[0].code, "job_missing");
        assert.equal(h.sent[0].quote, text);
        assert.match(h.views.at(-1).message, /岗位已失效/);
        h.w.document.head.removeAttribute("data-ph-id");
        assert.equal(h.w.JobsAvailability.detect(), null);
      }
    } finally {
      h.dom.window.close();
    }
  }
});

test("visible stable terminal page reports once; hidden text, network and login errors do not", async () => {
  for (const html of [
    "<p>Sign in to apply</p>",
    "<p>Something went wrong</p>",
    "<p>No jobs match your search.</p>",
    `<p hidden>${quote}</p>`,
    `<div style="display:none"><p>${quote}</p></div>`,
    `<textarea>${quote}</textarea>`,
    `<p>Example: ${quote}</p>`,
  ]) {
    const h = page(html);
    assert.equal(h.w.JobsAvailability.detect(), null);
    await h.advance(2000);
    assert.equal(h.sent.length, 0);
    h.dom.window.close();
  }
  const h = page(`<h2>${quote}</h2>`);
  assert.equal(h.sent.length, 0);
  await h.advance(1600);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].code, "page_missing");
  assert.equal(h.views.at(-1).canRestore, false);
  h.reply({
    state: "removed",
    event_id: "test-event",
    title: "Engineer",
    company: "Acme",
    expires_at: Date.now() / 1000 + 86400,
  });
  assert(h.views.at(-1).message === "岗位已失效");
  assert.equal(h.views.at(-1).canRestore, false);
  h.w.document.querySelector("h2").className = "changed";
  await tick();
  await h.advance(2000);
  assert.equal(h.sent.length, 1);
  h.dom.window.close();
});

test("a missed receipt push is recovered from saved status without another observation", async (t) => {
  let status = { state: "pending", event_id: "test-event" };
  const h = page(`<h2>${quote}</h2>`, url, undefined, () => status);
  t.after(() => h.dom.window.close());
  await h.advance(1600);
  status = { ...status, state: "removed", expires_at: 86400 };
  await h.advance(5000);
  assert.match(h.views.at(-1).message, /岗位已失效/);
  assert.equal(h.views.at(-1).canRestore, false);
  assert.deepEqual(
    h.sent.map((m) => m.type),
    ["jobs:availability-observe", "jobs:availability-status"],
  );
  await h.advance(30000);
  assert.equal(h.sent.length, 2, "final receipts stop status polling");
});

test("receipt readback retries a lost read and discards an old reply after navigation or a newer push", async (t) => {
  for (const change of ["navigation", "push", "dismiss"]) {
    let read = 0,
      resolve;
    const h = page(`<h2>${quote}</h2>`, url, undefined, (msg) => {
      if (msg.type === "jobs:availability-observe")
        return { state: "pending", event_id: "test-event" };
      if (++read === 1) throw Error("worker restarting");
      return new Promise((done) => {
        resolve = done;
      });
    });
    t.after(() => h.dom.window.close());
    await h.advance(1600);
    await h.advance(5000);
    assert.match(h.views.at(-1).message, /岗位已失效/);
    const waiting = h.advance(5000);
    await tick();
    assert.equal(typeof resolve, "function");
    if (change === "navigation")
      h.w.history.replaceState({}, "", "/another-job");
    else if (change === "push")
      h.reply({ state: "removed", event_id: "test-event", expires_at: 86400 });
    else h.views.at(-1).onDismiss();
    const count = h.views.length;
    resolve({
      state: change === "push" ? "restoring" : "removed",
      event_id: "test-event",
    });
    await waiting;
    assert.equal(h.views.length, count, "stale reads cannot republish");
  }
});

test("automatic reports offer no catalogue restore action on the employer page", async (t) => {
  const h = page(`<h2>${quote}</h2>`, url, undefined, () => ({
    state: "removed",
    event_id: "saved",
  }));
  t.after(() => h.dom.window.close());
  await h.advance(1600);
  assert.equal(h.views.at(-1).canRestore, false);
  assert.equal(h.views.at(-1).onRestore, undefined);
  assert.equal(h.views.at(-1).message, "岗位已失效");
});

test("transient error and non-ATS text never generate deletion", async () => {
  const h = page(`<p>${quote}</p>`);
  h.w.document.querySelector("p").textContent = "Job description";
  await tick();
  await h.advance(2000);
  assert.equal(h.sent.length, 0);
  h.dom.window.close();
  const other = page(`<p>${quote}</p>`, "https://example.org/article");
  await other.advance(2000);
  assert.equal(other.sent.length, 0);
  other.dom.window.close();
});

function background(
  initial,
  respond,
  pageUrl = url + "?token=private",
  live = {},
) {
  let storage = structuredClone(
      initial || {
        jobsSyncV1: { deviceId: "device", token: "a".repeat(64), outbox: [] },
      },
    ),
    listener;
  const requests = [],
    lookups = [],
    announced = [],
    documentChecks = [];
  const chrome = {
    runtime: {
      id,
      getURL: (path) => "chrome-extension://" + id + "/" + path,
      onMessage: { addListener: (fn) => (listener = fn) },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
    },
    storage: {
      local: {
        get: async () => structuredClone(storage),
        set: async (value) => Object.assign(storage, structuredClone(value)),
      },
      session: { get: async () => ({}), set: async () => {} },
    },
    tabs: {
      get: async (tabId) =>
        live.tab
          ? live.tab(tabId)
          : {
              id: tabId,
              url: pageUrl,
              active: true,
            },
      query: async () => [],
      sendMessage: async (tab, msg, options) => {
        if (msg.type === "jobs:document-check") {
          documentChecks.push({ tab, options });
          return live.document ? live.document() : { url: pageUrl };
        }
        announced.push(msg);
      },
      onCreated: { addListener() {} },
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  const context = vm.createContext({
    chrome,
    JobsRemovalBackground: {
      remove: async (url) => announced.push({ type: "stopped", url }),
    },
    URL,
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    AbortSignal,
    Date,
    console,
    fetch: async (path, options) => {
      const body = JSON.parse(options.body);
      if (path.endsWith("/resolve")) lookups.push(body.url);
      if (path.endsWith("/resolve") && !respond)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            state: "matched",
            removal: { allowed: true, removed: false },
          }),
        };
      if (body.proof) requests.push(body);
      return respond
        ? respond(body)
        : {
            ok: true,
            status: 200,
            json: async () => ({
              event_id: body.event_id,
              state: body.proof === "undo_unavailable" ? "restored" : "removed",
              expires_at: Date.now() / 1000 + 86400,
            }),
          };
    },
  });
  for (const source of [rules, matchRules, match, panelState, sync])
    vm.runInContext(source, context);
  const sender = {
    id,
    frameId: 0,
    url: pageUrl,
    tab: { id: 12 },
  };
  const message = (msg, from = sender) =>
    new Promise((resolve) => {
      if (listener({ url: sender.url, ...msg }, from, resolve) !== true)
        resolve(undefined);
    });
  return {
    api: context.JobsSync,
    message,
    requests,
    lookups,
    announced,
    sender,
    documentChecks,
    storage: () => structuredClone(storage),
  };
}
const observe = {
  type: "jobs:availability-observe",
  code: "page_missing",
  quote,
};

test("terminal sync accepts a changed URL only from the current exact document", async () => {
  const pageUrl =
    "https://careers-example.icims.com/jobs/search?ss=1&notFound=1&width=1100";
  const h = background(undefined, undefined, pageUrl);
  const sender = {
    ...h.sender,
    url: "https://careers-example.icims.com/jobs/search?ss=1&notFound=1",
    documentId: "original-document",
  };
  const pending = await h.message({ ...observe, url: pageUrl }, sender);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].job_url, pageUrl);
  assert(
    h.documentChecks.some(
      (check) =>
        check.tab === 12 && check.options.documentId === sender.documentId,
    ),
  );
  const restore = await h.message(
    {
      type: "jobs:availability-restore",
      url: pageUrl,
      eventId: pending.event_id,
    },
    sender,
  );
  assert.equal(restore.state, "restoring");
  await h.api.flush();
  assert.equal(h.requests.at(-1).proof, "undo_unavailable");
});

test("a changed URL never authorizes another frame, expired document or a navigated tab", async () => {
  const pageUrl = "https://careers-example.icims.com/jobs/search?notFound=1";
  for (const scenario of [
    { sender: { frameId: 1 } },
    { sender: { id: "another-extension" } },
    { sender: { documentId: undefined } },
    { document: () => ({ url: pageUrl + "&changed=1" }) },
    {
      document: () => {
        throw Error("Document no longer exists");
      },
    },
    { tab: () => ({ id: 12, url: pageUrl + "&changed=1" }) },
    {
      document: () => {
        scenario.tab = () => ({ id: 12, url: pageUrl + "&changed=1" });
        return { url: pageUrl };
      },
    },
  ]) {
    const h = background(undefined, undefined, pageUrl, scenario);
    const sender = {
      ...h.sender,
      url: "https://careers-example.icims.com/jobs/search",
      documentId: "original-document",
      ...scenario.sender,
    };
    assert((await h.message({ ...observe, url: pageUrl }, sender)).error);
    await h.api.flush();
    assert.equal(h.requests.length, 0);
    assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
  }
});

test("redirected iCIMS evidence follows shared outbox, receipt, restart and undo with its retained posting", async () => {
  const pageUrl =
    "https://careers-example.icims.com/jobs/search?ss=1&notFound=1";
  const h = background(
    {
      jobsSyncV1: { deviceId: "device", token: "a".repeat(64), outbox: [] },
      "jobsApplicationRun:12": {
        state: "started",
        host: "careers-example.icims.com",
        job: JSON.stringify(["careers-example.icims.com", "icims", "123"]),
      },
    },
    undefined,
    pageUrl,
  );
  const message = {
    type: "jobs:availability-observe",
    code: "job_missing",
    quote: "Error: The requested job could not be found.",
  };
  const pending = await h.message(message);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].proof, "ats_unavailable");
  assert.equal(h.requests[0].job_url, pageUrl);
  assert.equal(
    h.requests[0].posting_url,
    "https://careers-example.icims.com/jobs/123/job",
  );
  assert.equal(h.announced.at(-1).data.state, "removed");
  const reloaded = background(h.storage(), undefined, pageUrl);
  assert.equal((await reloaded.message(message)).state, "removed");
  assert.equal(
    (
      await reloaded.message({
        type: "jobs:availability-restore",
        eventId: pending.event_id,
      })
    ).state,
    "restoring",
  );
  await reloaded.api.flush();
  assert.equal(reloaded.requests[0].proof, "undo_unavailable");
  assert.equal(reloaded.announced.at(-1).data.state, "restored");
});

test("an external redirected URL still reaches resolution and displays the server's unmatched result", async () => {
  const pageUrl = "https://careers-example.icims.com/jobs/search?notFound=1";
  const h = background(
    undefined,
    (body) => ({
      ok: true,
      status: 200,
      json: async () => ({ event_id: body.event_id, state: "unmatched" }),
    }),
    pageUrl,
  );
  const pending = await h.message({
    type: "jobs:availability-observe",
    code: "job_missing",
    quote: "Error: The requested job could not be found.",
  });
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].posting_url, undefined);
  assert.equal(h.announced.at(-1).data.state, "unmatched");
});

test("a posting recovered from the iCIMS frame replaces an unmatched page receipt and remains available for undo", async () => {
  const pageUrl = "https://careers-example.icims.com/jobs/search?notFound=1";
  const postingUrl = "https://careers-example.icims.com/jobs/123/job";
  const h = background(
    undefined,
    (body) => ({
      ok: true,
      status: 200,
      json: async () => ({
        event_id: body.event_id,
        state: body.removal_event
          ? "restored"
          : body.posting_url
            ? "removed"
            : "unmatched",
      }),
    }),
    pageUrl,
  );
  const sender = { ...h.sender, documentId: "matching-document" };
  const message = {
    type: "jobs:availability-observe",
    code: "job_missing",
    quote: "Error: The requested job could not be found.",
  };
  await h.message(message, sender);
  await h.api.flush();
  assert.equal(h.announced.at(-1).data.state, "unmatched");
  const pending = await h.message({ ...message, postingUrl }, sender);
  await h.api.flush();
  assert.equal(h.requests[1].posting_url, postingUrl);
  assert.equal(h.announced.at(-1).postingUrl, postingUrl);
  assert.equal(
    (await h.api.availabilityStatus(pageUrl, sender)).state,
    "removed",
  );
  assert.equal(
    (
      await h.api.availabilityStatus(pageUrl, {
        ...sender,
        documentId: "other",
      })
    ).state,
    "unmatched",
  );
  const restore = await h.message(
    {
      type: "jobs:availability-restore",
      postingUrl,
      code: message.code,
      eventId: pending.event_id,
    },
    sender,
  );
  assert.equal(restore.state, "restoring");
  await h.api.flush();
  assert.equal(h.announced.at(-1).data.state, "restored");
});

test("content can read a durable receipt after worker restart without sending another server event", async () => {
  const h = background();
  await h.message(observe);
  await h.api.flush();
  const reloaded = background(h.storage());
  const status = await reloaded.message({ type: "jobs:availability-status" });
  assert.equal(status?.state, "removed");
  assert.equal(reloaded.requests.length, 0);
  assert.equal(reloaded.storage().jobsSyncV1.outbox.length, 0);
  const untouched = background();
  assert.equal(
    (await untouched.message({ type: "jobs:availability-status" }))?.state,
    "ready",
  );
  assert.equal(untouched.requests.length, 0);
  assert.equal(untouched.storage().jobsSyncV1.availability, undefined);
});

test("verified Greenhouse identity uses the same removal transaction and rejects a different requested job", async () => {
  const pageUrl = "https://example.org/careers/job/?gh_jid=123";
  const h = background(undefined, undefined, pageUrl);
  const message = {
    type: "jobs:availability-observe",
    code: "greenhouse_job_missing",
    quote:
      "Greenhouse job endpoint returned HTTP 404; its board endpoint returned HTTP 200.",
    postingUrl: "https://job-boards.greenhouse.io/example/jobs/123",
  };
  assert(
    (
      await h.message({
        ...message,
        postingUrl: message.postingUrl.replace("123", "456"),
      })
    ).error,
  );
  assert.equal(h.requests.length, 0);
  assert.equal((await h.message(message)).state, "pending");
  await h.api.flush();
  assert.equal(h.requests[0].posting_url, message.postingUrl);
  assert.equal(h.announced.at(-1).data.state, "removed");
});

const popupSender = { id, url: "chrome-extension://" + id + "/popup.html" };
const jobAction = (action) => ({
  type: "jobs:job-action",
  action,
  tabId: 12,
  ...(action === "delete" ? { detail: "岗位方向不匹配" } : {}),
});
const workdayLogin = (
  posting,
  redirect = new URL(posting).pathname + "/apply/applyManually",
) =>
  posting.split("/job/")[0] + "/login?redirect=" + encodeURIComponent(redirect);

test("Workday login resolves, deletes and undoes the original posting without saving account URLs", async () => {
  const posting = url.replace(
    "Test/Engineer_R123",
    "Test%2C-CA/Researcher_REQ_0000012345-1",
  );
  const login =
    workdayLogin(
      posting,
      new URL(posting).pathname + "/apply/applyManually?token=private",
    ) + "&state=private";
  const h = background(
    {
      jobsSyncV1: { deviceId: "device", token: "a".repeat(64), outbox: [] },
      "jobsApplicationRun:12": {
        state: "started",
        host: new URL(posting).host,
        job: JSON.stringify([new URL(posting).host, "workday", "0000012345-1"]),
      },
    },
    undefined,
    login,
  );
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "ready",
  );
  assert.deepEqual(h.lookups, [posting]);
  assert.equal(h.requests.length, 0);
  const pending = await h.message(jobAction("delete"), popupSender);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].proof, "manual_remove");
  assert.equal(h.requests[0].job_url, posting);
  assert.doesNotMatch(JSON.stringify(h.storage()), /private|redirect|\/login/);
  const original = background(h.storage(), undefined, posting);
  assert.equal(
    (await original.message(jobAction("status"), popupSender)).state,
    "removed",
  );
  const restart = background(h.storage(), undefined, login);
  assert.equal(
    (
      await restart.message(
        { ...jobAction("restore"), eventId: pending.event_id },
        popupSender,
      )
    ).state,
    "restoring",
  );
  await restart.api.flush();
  assert.equal(restart.requests[0].removal_event, pending.event_id);
  assert.equal(
    (await restart.message(jobAction("status"), popupSender)).state,
    "restored",
  );
});

test("Workday shared login keeps the recruiting tenant across locale changes and checks the live tab", async () => {
  const posting =
    "https://wd5.myworkdaysite.com/recruiting/acme/External/job/Engineer_R123";
  const login = workdayLogin(posting, posting).replace(
    "/recruiting/",
    "/en-US/recruiting/",
  );
  const h = background(undefined, undefined, login);
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "ready",
  );
  assert.deepEqual(h.lookups, [posting]);
  assert.ok(
    (
      await h.message(
        { ...jobAction("delete"), url: login.replace("R123", "R456") },
        popupSender,
      )
    ).error,
  );
  assert.equal(h.requests.length, 0);
  const other = background(
    undefined,
    undefined,
    workdayLogin(posting, posting.replace("acme", "other")),
  );
  assert.ok((await other.message(jobAction("delete"), popupSender)).error);
  assert.equal(other.requests.length, 0);
});

test("Workday login rejects ambiguous, unrelated and conflicting posting targets", async () => {
  const login = workdayLogin(url);
  for (const page of [
    login.split("?")[0],
    login + "&redirect=" + encodeURIComponent(url),
    workdayLogin(
      url,
      "https://other.wd5.myworkdayjobs.com" + new URL(url).pathname,
    ),
    workdayLogin(url, "/en-US/Other/job/Test/Engineer_R123"),
    workdayLogin(url, "/en-US/Careers/userHome"),
    workdayLogin(url.replace("R123", "R456")),
  ]) {
    const h = background(
      {
        jobsSyncV1: { deviceId: "device", token: "a".repeat(64), outbox: [] },
        "jobsApplicationRun:12": {
          state: "started",
          host: new URL(url).host,
          job: JSON.stringify([new URL(url).host, "workday", "R123"]),
        },
      },
      undefined,
      page,
    );
    for (const action of ["status", "delete"])
      assert.ok((await h.message(jobAction(action), popupSender)).error, page);
    assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
    assert.equal(h.requests.length, 0);
  }
});

test("popup deletes current URL without page injection and shares durable undo with passive removals", async () => {
  const h = background();
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "ready",
  );
  const pending = await h.message(jobAction("delete"), popupSender);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].proof, "manual_remove");
  assert.equal(h.requests[0].job_url, url);
  assert.equal(h.requests[0].detail, "岗位方向不匹配");
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).removal_detail,
    "岗位方向不匹配",
  );
  assert.equal(
    h.announced.filter((m) => m.type !== "stopped").length,
    0,
    "manual action must not open the page toast",
  );
  assert.equal(
    (await h.message(jobAction("delete"), popupSender)).state,
    "removed",
  );
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(
    (
      await h.message(
        { ...jobAction("restore"), eventId: pending.event_id },
        popupSender,
      )
    ).state,
    "restoring",
  );
  await h.api.flush();
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "restored",
  );
  await h.message(jobAction("delete"), popupSender);
  await h.api.flush();
  assert.equal(h.requests.length, 3);
  assert.notEqual(h.requests[2].event_id, pending.event_id);
});

test("popup refuses stale or forged targets; manual deletion survives offline restart", async () => {
  const h = background(undefined, () => {
    throw Error("offline");
  });
  for (const detail of [undefined, "   ", "x".repeat(501)])
    assert(
      (await h.message({ ...jobAction("delete"), detail }, popupSender)).error,
    );
  for (const [msg, sender] of [
    [{ ...jobAction("delete"), url: url.replace("R123", "R999") }, popupSender],
    [
      jobAction("delete"),
      { ...popupSender, url: "chrome-extension://" + id + "/options.html" },
    ],
    [
      jobAction("delete"),
      { id, url: url + "?token=private", tab: { id: 12 }, frameId: 0 },
    ],
  ])
    assert((await h.message(msg, sender)).error);
  assert.equal(h.requests.length, 0);
  const pending = await h.message(jobAction("delete"), popupSender);
  await h.api.flush();
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "pending",
  );
  const saved = h.storage();
  saved.jobsSyncV1.outbox[0].next = 0;
  const restarted = background(saved);
  await restarted.api.flush();
  assert.equal(restarted.requests[0].event_id, pending.event_id);
  assert.equal(restarted.requests[0].detail, "岗位方向不匹配");
  assert.equal(
    (await restarted.message(jobAction("status"), popupSender)).state,
    "removed",
  );
});

test("same receipt channel persists removal, returns actual ack and undoes once without leaking query data", async () => {
  const h = background();
  const pending = await h.message(observe);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].proof, "ats_unavailable");
  assert.equal(h.requests[0].job_url, url);
  const removed = await h.message(observe);
  assert.equal(removed.state, "removed");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.announced.at(-1).data.state, "removed");
  const restoring = await h.message({
    type: "jobs:availability-restore",
    eventId: pending.event_id,
  });
  assert.equal(restoring.state, "restoring");
  await h.api.flush();
  assert.equal(h.requests[1].proof, "undo_unavailable");
  assert.equal(h.requests[1].removal_event, pending.event_id);
  assert.equal((await h.message(observe)).state, "restored");
  await h.api.flush();
  assert.equal(h.requests.length, 2);
  assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
});

test("offline receipt survives worker restart with unchanged ID and never announces removal early", async () => {
  const h = background(undefined, () => {
    throw Error("offline");
  });
  await h.message(observe);
  await h.api.flush();
  const state = h.storage();
  assert.equal(state.jobsSyncV1.outbox.length, 1);
  assert.equal(h.announced.length, 0);
  assert.equal((await h.message(observe)).state, "pending");
  const event = state.jobsSyncV1.outbox[0].payload.event_id;
  state.jobsSyncV1.outbox[0].next = 0;
  const restarted = background(state);
  await restarted.api.flush();
  assert.equal(restarted.requests[0].event_id, event);
  assert.equal(restarted.storage().jobsSyncV1.outbox.length, 0);
});

test("foreign senders, subframes, stale page URLs and arbitrary errors cannot enqueue removals", async () => {
  const h = background();
  for (const sender of [
    { id: "foreign", frameId: 0, url, tab: { id: 12 } },
    { id, frameId: 1, url, tab: { id: 12 } },
    { id, frameId: 0, url: "https://other.test", tab: { id: 12 } },
  ])
    assert((await h.message({ ...observe, url }, sender)).error);
  assert((await h.message({ ...observe, quote: "Network error" })).error);
  assert.equal(h.requests.length, 0);
});

test("status permits dismissal and rejects catalogue management from the employer page", async () => {
  const shell = await readTestModule("source/content/shell.js");
  const w = new JSDOM("<body/>", { url, runScripts: "outside-only" }).window;
  let listener,
    restored = 0,
    dismissed = 0;
  const sent = [];
  w.chrome = {
    runtime: {
      id: "fixture",
      sendMessage: async (message) => {
        sent.push(message);
      },
      onMessage: {
        addListener: (fn) => {
          listener = fn;
        },
        removeListener() {},
      },
    },
  };
  w.eval(shell);
  const presenter = w.statusPresenter({ onInvalidated() {} });
  presenter.availability({
    message: "岗位已失效 <script>private</script>",
    canRestore: true,
    onRestore: () => {
      restored++;
    },
    onDismiss: () => {
      dismissed++;
    },
  });
  await tick();
  assert.equal(sent[0].text, "岗位已失效 <script>private</script>");
  assert.equal(sent[0].canRestore, false);
  assert(!w.document.querySelector("[data-jobs-ui]"));
  const act = (action, source = { id: "fixture" }, id = sent[0].id) =>
    new Promise((resolve) =>
      listener({ type: "jobs:status-command", id, action }, source, resolve),
    );
  assert((await act("restore", { id: "other" })).error);
  assert((await act("restore", { id: "fixture" }, "stale")).error);
  assert((await act("restore")).error);
  await act("dismiss");
  assert.equal(restored, 0);
  assert.equal(dismissed, 1);
  w.close();
});

test("catalogue deletion and undo survive worker restart without stopping a form", async () => {
  const h = background(undefined, () => {
    throw Error("offline");
  });
  await h.message(jobAction("delete"), popupSender);
  assert(!h.announced.some((message) => message.type === "stopped"));
  const saved = h.storage();
  saved.jobsSyncV1.outbox[0].next = 0;
  const next = background(saved);
  await next.api.flush();
  const removed = await next.message(jobAction("status"), popupSender);
  await next.message(
    { ...jobAction("restore"), eventId: removed.event_id },
    popupSender,
  );
  await next.api.flush();
  assert.equal(
    (await next.message(jobAction("status"), popupSender)).state,
    "restored",
  );
});

test("old protected deletion becomes actionable only when fresh service eligibility permits it", async () => {
  const h = background(undefined, (body) => ({
    ok: true,
    status: 200,
    json: async () =>
      body.proof
        ? { event_id: body.event_id, state: "protected" }
        : { removal: { allowed: true, removed: false } },
  }));
  await h.message(jobAction("delete"), popupSender);
  await h.api.flush();
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "ready",
  );
  assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
});

test("the popup offers no catalogue deletion for a fresh unmatched external job", async () => {
  const h = background(undefined, () => ({
    ok: true,
    status: 200,
    json: async () => ({ state: "unmatched" }),
  }));
  assert.equal(
    (await h.message(jobAction("status"), popupSender)).state,
    "unmatched",
  );
  assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
});

test("a link-only report is acknowledged once and can be superseded by a posting closure", async () => {
  const h = background(undefined, (body) => ({
    ok: true,
    status: 200,
    json: async () => ({
      event_id: body.event_id,
      state: body.code === "page_missing" ? "reported" : "removed",
    }),
  }));
  const page = h.sender.url;
  const initial = await h.message({ ...observe, url: page });
  await h.api.flush();
  assert.equal(h.storage().jobsSyncV1.outbox.length, 0);
  const repeated = await h.message({ ...observe, url: page });
  assert.equal(repeated.state, "reported");
  const closure = await h.message({
    ...observe,
    url: page,
    code: "applications_closed",
    quote: "This position is no longer accepting applications.",
  });
  assert.notEqual(closure.event_id, initial.event_id);
  await h.api.flush();
  assert.equal(
    (await h.message({ type: "jobs:availability-status", url: page })).state,
    "removed",
  );
  assert.deepEqual(
    h.requests.map((r) => r.code),
    ["page_missing", "applications_closed"],
  );
});
