import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { fixtureSource } from "./helpers/fixture.mjs";
import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";
import { JobsJobMatch } from "../src/custom/job-match.js";
import {
  receiptNotice,
  decisionMatches,
} from "../src/custom/receipt-decision.js";

const jobUrl =
  "https://jobs.lever.co/fixture/11111111-2222-3333-4444-555555555555/apply";
const url =
  "https://fixture.com/confirmation?LeverAppId=00000000-1111-2222-3333-444444444444";
const live = {
  url,
  navigationType: "navigate",
  referrerOrigin: new URL(jobUrl).origin,
};
test("an employer redirect requires direct provenance and a fresh matching attempt", () => {
  const attempt = { jobUrl, at: Date.now(), id: "one" };
  assert(decisionMatches(attempt, live));
  assert(decisionMatches(attempt, { url: jobUrl }));
  for (const change of [
    { url: jobUrl.replace("11111111", "22222222") },
    { url: url.replace("fixture", "other") },
    { url: url.split("?")[0] },
    { navigationType: "reload" },
    { referrerOrigin: "" },
  ])
    assert(!decisionMatches(attempt, { ...live, ...change }));
  assert(!decisionMatches({ ...attempt, at: Date.now() - 91000 }, live));
  for (const html of [
    "<h1 hidden>Received</h1>",
    "<h1>Received</h1><form><textarea></textarea></form>",
    "<h1>private@example.org</h1>",
  ])
    assert.equal(receiptNotice(new JSDOM(html, { url }).window.document), "");
});

const worker = await fixtureSource(["source/background-api.js", "sync"], {
  start: ["initializeSync"],
});
const content = await fixtureSource(
  ["applied-status", "source/content/shell.js"],
  {
    start: ["initializeAppliedStatus"],
    doubles: {
      "control-content": ["JobsPageSession"],
      diagnostics: ["JobsDiagnostics"],
      "source/content/routing.js": ["jobsAdapterRoutes", "jobsRunAdapter"],
    },
  },
);
for (const variant of ["received", "changed", "uncertain", "validation_error"])
  test("redirect with Decision response: " + variant, async (t) => {
    const listeners = [],
      bodies = [];
    const h = panelWorker({
      send: async (_tab, m, target) => dispatch(listeners, m, { id: "jobs" }),
    });
    h.chrome.runtime.onConnect = event();
    h.tabs.get(1).url = url;
    const attempt = { jobUrl, at: Date.now(), id: "one" };
    h.local["jobsTabSubmit:1"] = attempt;
    h.local["jobsApplicationRun:1"] = {
      id: "run",
      state: "started",
      fromJobs: true,
      host: new URL(jobUrl).host,
      job: JobsJobMatch.key(jobUrl),
    };
    h.local.jobsSubmissionGuardsV1 = {
      [JobsJobMatch.key(jobUrl)]: { id: "one", state: "attempted", tabId: 1 },
    };
    h.local.jobsSyncV1 = { token: "fixture", outbox: [], connected: false };
    const w = new JSDOM(
      '<h1>Application Received!</h1><footer><form><button type="submit">Subscribe</button></form></footer>',
      { url, referrer: jobUrl, runScripts: "outside-only" },
    ).window;
    t.after(() => {
      w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
      w.close();
    });
    vm.runInNewContext(worker, {
      chrome: h.chrome,
      URL,
      crypto: webcrypto,
      AbortSignal,
      fetch: async (path, opts) => {
        if (!path.endsWith("/receipt-decision")) throw Error("offline");
        bodies.push(JSON.parse(opts.body));
        if (variant === "changed")
          w.document.querySelector("h1").innerText = "Different";
        if (variant === "validation_error")
          h.local.jobsSubmissionGuardsV1[JobsJobMatch.key(jobUrl)].state =
            "validation_error";
        return {
          ok: true,
          status: 200,
          json: async () => ({ confirmed: variant !== "uncertain" }),
        };
      },
    });
    w.performance.getEntriesByType = () => [{ type: "navigate" }];
    w.jobsAdapterRoutes = [];
    w.JobsDiagnostics = { note() {} };
    w.JobsPageSession = { confirmed: () => () => {} };
    const sender = { ...h.page, url };
    w.chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => h.call(m, sender),
      },
      storage: { onChanged: event() },
    };
    let decision;
    w.setTimeout = (fn, delay) => {
      if (delay === 850) {
        decision = fn;
        return 1;
      }
      return setTimeout(fn, delay);
    };
    w.eval(content);
    await w.startPage(w.lifecycle());
    await new Promise(setImmediate);
    assert(decision);
    await decision();
    await new Promise(setImmediate);
    assert.deepEqual(bodies, [{ notice: "Application Received!" }]);
    const outbox = h.local.jobsSyncV1.outbox;
    assert.equal(outbox.length, variant === "received" ? 1 : 0);
    if (outbox.length) {
      assert.equal(outbox[0].payload.proof, "ats_confirmation");
      assert(JobsJobMatch.same(outbox[0].payload.job_url, jobUrl));
      assert(h.local["jobsTabSubmit:1"].confirmed);
      assert.equal(h.local["jobsApplicationRun:1"].state, "finished");
      assert.equal(
        (await h.call({ type: "jobs:panel-read", tabId: 1 })).status.phase,
        "confirmed",
      );
    }
  });
