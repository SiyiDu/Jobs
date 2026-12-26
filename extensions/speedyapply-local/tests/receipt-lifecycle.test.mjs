import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { fixtureSource } from "./helpers/fixture.mjs";
import { dispatch, event, panelWorker } from "./helpers/panel-worker.mjs";

const entry = await fixtureSource(["source/entries/content.js"]);
const worker = await fixtureSource(
  ["source/background-api.js", "sync", "application-run"],
  {
    start: ["initializeSync"],
    doubles: { "tab-profiles": ["JobsTabProfiles"] },
  },
);

test("a reused frame cannot borrow the new posting's run, or start it from a stale page", async () => {
  const { chrome, page } = panelWorker();
  chrome.runtime.onConnect = event();
  const api = vm.runInNewContext(worker, {
    chrome,
    URL,
    crypto,
    Date,
    AbortSignal,
    JobsTabProfiles: {},
  });
  const top = "https://careers.fixture.org/role?gh_jid=123";
  const frame =
    "https://job-boards.greenhouse.io/embed/job_app?for=fixture&token=123";
  const read = (url) =>
    api.handle(
      { type: "jobs:application-run", action: "read", documentUrl: url },
      { ...page, url, frameId: 1, documentId: "frame" },
    );
  page.tab.url = top;
  await api.applicationRun(1, top, "start");
  assert.equal((await read(frame)).state, "started");
  page.tab.url = top.replace("123", "456");
  await api.applicationRun(1, page.tab.url, "read");
  await assert.rejects(
    api.handle(
      { type: "jobs:application-run", action: "start", documentUrl: top },
      { ...page, url: top },
    ),
    /页面已改变/,
  );
  await api.applicationRun(1, page.tab.url, "start");
  await assert.rejects(read(frame), /岗位/);
  assert.equal((await read(frame.replace("123", "456"))).state, "started");
});

// Exercise both sides of the extension messages. Only the Chrome boundaries
// are simulated. The observer, attribution, outbox, run and close checks run.
async function resultPage(
  t,
  { posting, url, html, legacy, restored, failWrites = 0, failCache = false },
) {
  const listeners = [],
    removed = [],
    requests = [],
    writes = [];
  const h = panelWorker({
    send: async (_id, message) => dispatch(listeners, message, { id: "jobs" }),
  });
  const { chrome, local, page } = h;
  chrome.runtime.onConnect = event();
  chrome.tabs.remove = async (id) => removed.push(id);
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async (value) => {
    if (failCache && value["jobsTabSubmit:1"]?.confirmed)
      throw Error("Tab cache unavailable");
    if (value.jobsSyncV1?.outbox?.length) {
      writes.push(value.jobsSyncV1.outbox[0].payload.event_id);
      if (writes.length <= failWrites) throw Error("Storage unavailable");
    }
    return set(value);
  };
  const fetch = async (_endpoint, options) => {
    assert.equal(JSON.parse(options.body).url, posting);
    return Response.json({
      state: "matched",
      application: { confirmed: true },
    });
  };
  const api = vm.runInNewContext(worker, {
    chrome,
    URL,
    crypto,
    Date,
    fetch,
    AbortSignal,
    JobsTabProfiles: {},
  });
  chrome.tabs.create = async (details) => Object.assign(page.tab, details);
  await api.openJobsTab(5, posting);
  await api.applicationRun(1, posting, "start");
  Object.assign(page.tab, { url, status: "complete" });
  if (restored) local.jobsSyncV1 = { token: "fixture", outbox: [] };
  else
    local["jobsTabSubmit:1"] = {
      jobUrl: posting,
      id: "attempt",
      at: Date.now(),
    };

  const w = new JSDOM(html, { url, runScripts: "outside-only" }).window;
  t.after(() => {
    w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
    w.close();
  });
  w.HTMLElement.prototype.getClientRects = () => [{}];
  w.chrome = {
    storage: { onChanged: event() },
    runtime: {
      id: "jobs",
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener() {},
      },
      sendMessage: async (message) => {
        requests.push(message.type);
        if (message.type === "jobs:gmail-helper") return { helper: false };
        if (legacy && message.type === "jobs:applied-status-observed")
          return {
            error: "Applied status requires the current posting document",
          };
        return h.call(message, { ...page, url });
      },
    },
  };
  w.eval(entry);
  for (let i = 0; i < 100 && !removed.length; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    removed,
    [1],
    JSON.stringify({ requests, status: h.storage["jobsPanel:1:status"] }),
  );
  assert.equal(local["jobsApplicationRun:1"].state, "finished");
  assert.equal(h.storage["jobsPanel:1:status"].closeReason, "submitted");
  return {
    writes,
    requests,
    outbox: local.jobsSyncV1?.outbox || [],
    phase: h.storage["jobsPanel:1:status"].phase,
  };
}

const tenant = "https://fixture.wd1.myworkdayjobs.com/en-US/external";
const workday = {
  posting: tenant + "/job/City/Engineer_R123",
  url: tenant + "/jobTasks/completed/application",
  html: '<div role="dialog" aria-modal="true"><h2>Application Submitted</h2></div>',
};
test("a terminal redirect records once and closes after transient storage failure", async (t) => {
  const { writes, outbox } = await resultPage(t, { ...workday, failWrites: 1 });
  assert.deepEqual(writes, ["attempt-receipt", "attempt-receipt"]);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].payload.proof, "ats_confirmation");
  assert.equal(outbox[0].payload.job_url, workday.posting);
});
test("a verified result still closes after persistent storage failure", async (t) => {
  const { writes, outbox, phase } = await resultPage(t, {
    ...workday,
    failWrites: Infinity,
  });
  assert.equal(writes.length, 2);
  assert.equal(outbox.length, 0);
  assert.equal(phase, "receipt-unsaved");
});
test("a failed tab-cache update cannot discard the durable acknowledgement", async (t) => {
  const { outbox, phase } = await resultPage(t, {
    ...workday,
    failCache: true,
  });
  assert.equal(phase, "confirmed");
  assert.equal(outbox.length, 1);
});
test("a newer page can use the previous worker's same-tab receipt protocol", async (t) => {
  const posting = "https://apply.workable.com/fixture/j/123456/";
  const { requests, outbox } = await resultPage(t, {
    posting,
    url: posting + "apply/?success",
    legacy: true,
    html: '<div data-ui="successful-submit">Thank you!</div>',
  });
  assert.ok(requests.includes("jobs:applied-status-observed"));
  assert.ok(requests.includes("jobs:submitted-notice-observed"));
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].payload.proof, "ats_confirmation");
  assert.equal(outbox[0].payload.job_url, posting);
});
test("a public result restores a server-confirmed posting without a new event", async (t) => {
  const posting = "https://fixture.breezy.hr/p/abc123-engineer";
  const { outbox } = await resultPage(t, {
    posting,
    url: posting + "/apply/submitted",
    restored: true,
    html: '<div class="application-confirmed"><i class="fa fa-check"></i></div>',
  });
  assert.equal(outbox.length, 0);
});
