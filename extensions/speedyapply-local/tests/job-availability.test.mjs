import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
const content = await fixtureSource(
  ["availability-rules", "job-availability", "job-match"],
  { start: ["initializeJobAvailability"] },
);
const worker = await fixtureSource(
  ["panel-state", "sync", "job-match", "availability-redirect-background"],
  { start: ["initializeAvailabilityRedirects", "initializeSync"] },
);
const url =
  "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Test/Engineer_R123";
const quote = "The page you are looking for doesn't exist.";
const id = "ccohapahbamkcbgkpegidkpknoeikiko";
const tick = () => new Promise((resolve) => setImmediate(resolve));

function page(
  html,
  href = url,
  supported = () => false,
  respond = undefined,
  navigation = href,
) {
  const dom = new JSDOM(html, {
    url: href,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.HTMLElement.prototype.getClientRects = () => [{ width: 300, height: 40 }];
  const sent = [],
    views = [];
  let listener;
  w.performance.getEntriesByType = () => [{ name: navigation }];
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
  w.eval(content);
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

test("SuccessFactors reports the visible terminal notice in its posting table", async () => {
  const posting =
    "https://career-hcm20.ns2cloud.com/career?career_ns=job_listing&company=Example&career_job_req_id=12345";
  const sapPosting =
    "https://career41.sapsf.com/career?career_ns=job_listing&company=teradynein&career_job_req_id=13110";
  const notice =
    "This job cannot be viewed at this time. It has either been deleted or is no longer available for application. For more job opportunities, please click ";
  const noticeZh =
    "此职位当前无法查阅。它已被删除或不再可申请。要了解更多工作机会，请点击 ";
  for (const [href, attributes, message, link, expected] of [
    [posting, "", notice, "here", true],
    [posting, "hidden", notice, "here", false],
    [posting, "", "Example: " + notice, "here", false],
    [
      posting.replace("job_listing", "job_application"),
      "",
      notice,
      "here",
      false,
    ],
    [sapPosting, "", noticeZh, "此处", true],
    [sapPosting, "hidden", noticeZh, "此处", false],
    [
      sapPosting.replace("job_listing", "job_application"),
      "",
      noticeZh,
      "此处",
      false,
    ],
  ]) {
    const h = page(
      `<table><tr><td ${attributes}>${message}<a href="/portalcareer">${link}</a>.</td></tr></table>`,
      href,
      () => true,
    );
    try {
      await tick();
      assert.equal(h.w.JobsAvailability.unavailable(), expected, href);
      assert.deepEqual(
        JSON.parse(JSON.stringify(h.sent)),
        expected
          ? [
              {
                type: "jobs:availability-observe",
                url: href,
                code: "applications_closed",
                quote: message + link + ".",
              },
            ]
          : [],
      );
    } finally {
      h.dom.window.close();
    }
  }
});

test("IXL reports a late missing-job notice only on the identified posting", async () => {
  const posting = "https://www.ixl.com/company/careers?gh_jid=8862049002";
  const mount = '<div id="job-description-mount-point"></div>';
  const notice =
    '<div class="job-description-main"><p class="job-description-error-msg">Job not found.</p></div>';
  for (const [href, markup, reports] of [
    [posting, notice, true],
    [posting, `<div hidden>${notice}</div>`, false],
    [posting, "<p>Job not found.</p>", false],
    [posting + "&gh_jid=8862043002", notice, false],
    [posting.split("?")[0], notice, false],
    [posting.replace("www.ixl.com", "example.org"), notice, false],
  ]) {
    const h = page(mount, href);
    try {
      assert.equal(h.sent.length, 0);
      h.w.document.querySelector("#job-description-mount-point").innerHTML =
        markup;
      await tick();
      assert.deepEqual(
        JSON.parse(JSON.stringify(h.sent)),
        reports
          ? [
              {
                type: "jobs:availability-observe",
                code: "job_missing",
                quote: "Job not found.",
                url: href,
              },
            ]
          : [],
      );
    } finally {
      h.dom.window.close();
    }
  }
});

test("visible terminal page reports immediately and only once; hidden text, network and login errors do not", async () => {
  for (const html of [
    "<p>Sign in to apply</p>",
    "<p>Something went wrong</p>",
    "<p>No jobs match your search.</p>",
    `<p hidden>${quote}</p>`,
    `<div><p hidden>${quote}</p></div>`,
    `<div style="display:none"><p>${quote}</p></div>`,
    `<textarea>${quote}</textarea>`,
    `<p>Example: ${quote}</p>`,
  ]) {
    const h = page(html);
    assert.equal(h.w.JobsAvailability.detect(), null);
    await tick();
    assert.equal(h.sent.length, 0);
    h.dom.window.close();
  }
  const h = page(`<h2>${quote}</h2>`);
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
  assert.equal(h.sent.length, 1);
  h.dom.window.close();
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
    beforeRequest,
    beforeRedirect;
  const requests = [],
    lookups = [],
    announced = [],
    documentChecks = [],
    listeners = [];
  const chrome = {
    runtime: {
      id,
      getURL: (path) => "chrome-extension://" + id + "/" + path,
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
    },
    webRequest: {
      onBeforeRequest: { addListener: (fn) => (beforeRequest = fn) },
      onBeforeRedirect: { addListener: (fn) => (beforeRedirect = fn) },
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
  vm.runInContext(worker, context);
  const sender = {
    id,
    frameId: 0,
    url: pageUrl,
    tab: { id: 12 },
  };
  const message = (msg, from = sender) =>
    new Promise((resolve) => {
      for (const listener of listeners)
        if (listener({ url: sender.url, ...msg }, from, resolve) === true)
          return;
      resolve(undefined);
    });
  return {
    api: context.JobsSync,
    message,
    requests,
    lookups,
    announced,
    sender,
    beforeRequest,
    beforeRedirect,
    documentChecks,
    storage: () => structuredClone(storage),
  };
}

test("BambooHR reports the redirected requisition only from the observed list document", async (t) => {
  const board = "https://example.bamboohr.com/careers";
  const posting = board + "/506";
  const bg = background(undefined, undefined, board);
  const sender = {
    ...bg.sender,
    documentId: "redirected-document",
    tab: { ...bg.sender.tab, url: board },
  };
  const lookup = { type: "jobs:bamboohr-list-redirect" };
  const observe = {
    type: "jobs:availability-observe",
    url: board,
    code: "redirect_job_missing",
    quote: "The posting redirected to the employer's careers list.",
    postingUrl: posting,
  };
  assert.equal((await bg.message(lookup, sender)).postingUrl, "");
  assert.ok((await bg.message(observe, sender)).error);

  bg.beforeRedirect({
    tabId: sender.tab.id,
    requestId: "opening",
    method: "GET",
    statusCode: 302,
    url: posting + "?source=board",
    redirectUrl: board,
  });
  bg.beforeRequest({ tabId: sender.tab.id, requestId: "opening" });
  assert.equal((await bg.message(lookup, sender)).postingUrl, posting);
  assert.ok(
    (await bg.message({ ...observe, postingUrl: board + "/507" }, sender)).error,
  );
  assert.ok(
    (await bg.message(observe, { ...sender, documentId: "other" })).error,
  );

  const h = page("<p>Current openings</p>", board, undefined, (msg) =>
    bg.message(structuredClone(msg), sender),
  );
  t.after(() => h.w.close());
  assert.equal(h.sent.length, 0);
  await h.w.JobsAvailability.observeRedirect(
    (view) => h.views.push(view),
    observe,
  );
  await bg.api.flush();
  assert.equal(bg.requests.length, 1);
  assert.equal(bg.requests[0].job_url, posting);
  assert.equal(bg.requests[0].posting_url, undefined);
  assert.equal((await bg.api.availabilityStatus(board, sender)).postingUrl, posting);

  bg.beforeRequest({ tabId: sender.tab.id, requestId: "direct-visit" });
  const revisited = { ...sender, documentId: "new-document" };
  assert.equal((await bg.message(lookup, revisited)).postingUrl, "");
  assert.equal((await bg.api.availabilityStatus(board, revisited)).state, "ready");
});

test("a confirmed terminal redirect preserves an externally opened posting without a Jobs launch", async (t) => {
  const posting = "https://www.metacareers.com/jobs/123456789012345";
  const landing = "https://www.metacareers.com/jobs/position-not-available";
  const bg = background(undefined, undefined, landing);
  const sender = {
    ...bg.sender,
    documentId: "external-redirect",
    tab: { ...bg.sender.tab, url: landing },
  };
  bg.beforeRedirect({
    tabId: sender.tab.id,
    requestId: "external",
    method: "GET",
    statusCode: 302,
    url: posting,
    redirectUrl: landing + "?locale=en",
  });
  bg.beforeRedirect({
    tabId: sender.tab.id,
    requestId: "external",
    method: "GET",
    statusCode: 302,
    url: landing + "?locale=en",
    redirectUrl: landing,
  });
  const h = page(
    "<h1>This position is no longer available.</h1>",
    landing,
    undefined,
    (msg) => bg.message(structuredClone(msg), sender),
  );
  t.after(() => h.w.close());
  await tick();
  await bg.api.flush();
  assert.equal(bg.requests.length, 1, JSON.stringify(h.sent));
  assert.equal(bg.requests[0].job_url, posting);
  assert.equal(bg.requests[0].code, "job_missing");
  assert.equal(bg.requests[0].quote, "This position is no longer available.");
  assert.equal(bg.requests[0].website_job_id, undefined);
  assert.equal((await bg.api.availabilityStatus(landing, sender)).postingUrl, posting);

  bg.beforeRequest({ tabId: sender.tab.id, requestId: "direct" });
  const [observe] = h.sent;
  assert.equal(
    (await bg.message(observe, { ...sender, documentId: "direct" })).state,
    "unmatched",
  );
  assert.equal(bg.requests.length, 1);
});
const observe = {
  type: "jobs:availability-observe",
  code: "page_missing",
  quote,
};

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

test("Puck retains only the redirected job through URL cleanup and a disappearing toast", async (t) => {
  const board = "https://app.careerpuck.com/job-board/example";
  const posting = board + "/job/123?gh_jid=123";
  const html =
    "<div>This job is no longer available</div><a href='/job-board/example/job/456'>Learn more</a>";
  const plain = page(html, board);
  const h = page(
    "<body/>",
    board,
    undefined,
    undefined,
    board + "?notFound=123",
  );
  t.after(() => {
    plain.w.close();
    h.w.close();
  });
  assert.equal(plain.w.JobsAvailability.detect(), null);

  assert.equal(h.w.JobsAvailability.detect(), null);
  // CSS opacity changes do not produce MutationObserver records.
  const toast = h.w.document.createElement("section");
  toast.innerHTML = html;
  const computed = h.w.getComputedStyle.bind(h.w);
  let opacity = "0";
  h.w.getComputedStyle = (node) =>
    node === toast ? { opacity } : computed(node);
  h.w.document.body.append(toast);
  await tick();
  toast.dispatchEvent(new h.w.Event("animationend"));
  assert.equal(h.sent.length, 0);
  opacity = "1";
  toast.dispatchEvent(new h.w.Event("animationend"));
  await tick();
  assert.equal(h.sent.length, 1);
  h.w.document.querySelector("div").remove();
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].postingUrl, posting);
  const bg = background(undefined, undefined, board);
  const msg = structuredClone(h.sent[0]);
  assert.ok(
    (
      await bg.message({
        ...msg,
        postingUrl: posting.replace("example", "other"),
      })
    ).error,
  );
  assert.equal((await bg.message(msg)).state, "pending");
  await bg.api.flush();
  assert.equal(bg.requests.length, 1);
  assert.equal(bg.requests[0].job_url, posting);
  assert.equal(bg.requests[0].posting_url, undefined);
  assert.equal(bg.announced.at(-1).url, board);
  assert.equal(bg.announced.at(-1).postingUrl, posting);
});

test("an unmatched landing URL cannot suppress the listed posting or repeat its removal", async () => {
  const landing = "https://jobs.example.test/en/jobs/123456/";
  const original = "https://www.example.test/careers/123456";
  const first = background(
    undefined,
    (body) => ({
      ok: true,
      status: 200,
      json: async () => ({ event_id: body.event_id, state: "unmatched" }),
    }),
    landing,
  );
  await first.message(observe);
  await first.api.flush();
  const h = background(
    {
      ...first.storage(),
      "jobsApplicationRun:12": {
        fromJobs: true,
        state: "",
        at: Date.now(),
        launchUrl: original,
      },
    },
    undefined,
    landing,
  );
  const pending = await h.message(observe);
  assert.equal(pending.state, "pending");
  await h.api.flush();
  assert.equal(h.requests[0].job_url, original);
  assert.equal(h.announced.at(-1).url, landing);
  assert.equal((await h.message(observe)).event_id, pending.event_id);
  await h.api.flush();
  assert.equal(h.requests.length, 1);
});
