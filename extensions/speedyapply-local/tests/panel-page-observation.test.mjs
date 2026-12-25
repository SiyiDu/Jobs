import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { queueGroup } from "../src/custom/console-model.js";
import { panelWorker } from "./helpers/panel-worker.mjs";

test("side panel reports observed entry and site states without writing application status", async () => {
  let html;
  const h = panelWorker({
    async inject({ target, func, args }) {
      assert.deepEqual([...target.frameIds], [0]);
      const { window } = new JSDOM(html, {
        url: h.page.tab.url,
        runScripts: "outside-only",
      });
      try {
        window.HTMLElement.prototype.getClientRects = () => [{ width: 100 }];
        Object.defineProperty(window.HTMLElement.prototype, "innerText", {
          get() {
            return this.textContent;
          },
        });
        const observe = window.eval(`(${func.toString()})`);
        return [{ result: observe(...args) }];
      } finally {
        window.close();
      }
    },
  });
  const read = () => h.call({ type: "jobs:panel-read", tabId: 1 });
  const twoSigma = "https://careers.twosigma.com/careers/";
  const posting = twoSigma + "JobDetail/Software-Engineering/14014";
  const cta = `<a href="${twoSigma}Login?jobId=14014">Apply</a>`;
  const qualcomm =
    "https://careers.qualcomm.com/careers/apply?pid=446721162271";
  const modal = '<div id="candidate-auth-v2-modal" role="dialog">登录</div>';
  for (const [url, markup, phase] of [
    [
      "https://careers.garmin.com/",
      "<h1>Temporarily Unavailable</h1>",
      "site-temporary-unavailable",
    ],
    [
      twoSigma + "Error",
      "<main><h2>An error has occurred</h2>\n<p>Page not found</p></main>",
      "application-page-missing",
    ],
    [
      posting,
      `<main><div id="main-panel">${cta}</div></main>`,
      "application-entry-sign-in",
    ],
    [
      posting,
      `<main><div id="main-panel">${cta.replace("14014", "14015")}</div></main>`,
      "application-entry-unrecognized",
    ],
    [
      twoSigma + "Login?jobId=14014",
      '<main><input type="password"></main>',
      "application-sign-in",
    ],
    [
      "https://www.ycombinator.com/companies/corgi/jobs/MrPadBh-full-stack-engineer-new-product-line",
      '<div id="WaasShowJobPage-react-component-fixture"><a href="https://account.ycombinator.com/authenticate?continue=fixture">Apply to role</a></div>',
      "application-entry-sign-in",
    ],
    [qualcomm, modal, "application-sign-in"],
    [qualcomm, modal.replace("role=", "hidden role="), undefined],
  ]) {
    h.page.tab.url = url;
    html = markup;
    const result = await read();
    assert.equal(result.observation?.phase, phase, url);
    assert.equal(result.status, null);
    assert.deepEqual(Object.keys(h.storage), []);
  }

  await h.call(
    {
      type: "jobs:panel-status",
      id: "login",
      text: "在网页点继续",
      phase: "ready-account",
    },
    h.page,
  );
  html = modal;
  const result = await read();
  assert.equal(result.status.phase, "ready-account");
  assert.equal(result.observation, null);
});

test("a failed top-level navigation is temporary and never changes the application", async () => {
  const h = panelWorker();
  const read = () => h.call({ type: "jobs:panel-read", tabId: 1 });
  const rows = async () =>
    (await h.call({ type: "jobs:console-read" })).data.tabs;
  const url = "https://jobs.example.test/jobs/214624?icims=1";
  h.page.tab.url = url;
  h.storage.job_1 = { title: "Software Intern", url };
  h.local["jobsOperator:1"] = { mode: "person", epoch: "fixture", since: 0 };
  let frame = { url, errorOccurred: true };
  h.chrome.webNavigation = {
    async getFrame(request) {
      assert.equal(request.tabId, 1);
      assert.equal(request.frameId, 0);
      return frame;
    },
  };

  const before = structuredClone(h.storage);
  const beforeLocal = structuredClone(h.local);
  const failed = await read();
  assert.equal(failed.observation.phase, "site-temporary-unavailable");
  assert.equal(failed.status, null);
  assert.equal(failed.review, null);
  const [row] = await rows();
  assert.equal(queueGroup(row), "check");
  assert.deepEqual(h.storage, before);
  assert.deepEqual(h.local, beforeLocal);
  assert.deepEqual(h.updates, []);

  frame = { url: "https://another.example.test/", errorOccurred: true };
  assert.equal((await read()).observation, null);
  assert.equal((await rows()).length, 0);

  frame = { url, errorOccurred: false };
  assert.equal((await read()).observation, null);
  assert.equal((await rows()).length, 0);
  await h.call(
    {
      type: "jobs:panel-status",
      id: "ready",
      text: "点「开始」",
      phase: "ready-to-start",
    },
    h.page,
  );
  assert.equal((await read()).status.phase, "ready-to-start");
  assert.equal(queueGroup((await rows())[0]), "idle");

  // A stale same-URL form report cannot hide a new browser error.
  frame = { url, errorOccurred: true };
  assert.equal((await read()).status, null);
  assert.equal(queueGroup((await rows())[0]), "check");
});

test("the side panel recovers a saved Breezy receipt after losing tab progress", async () => {
  const posting = "https://fixture.breezy.hr/p/abc123-engineer";
  const url = posting + "/apply/submitted";
  let receipt = { url, quote: "" },
    confirmed = false,
    afterLookup = () => {};
  const h = panelWorker({
    async send(tabId, message, target) {
      assert.equal(tabId, 1);
      assert.equal(target.frameId, 0);
      if (message.type === "jobs:submitted-notice-check") return receipt;
      assert.equal(message.type, "jobs:status-refresh");
    },
    async fetch(endpoint, options) {
      assert.equal(new URL(endpoint).pathname, "/api/extension/resolve");
      assert.deepEqual(JSON.parse(options.body), { url: posting });
      afterLookup();
      return Response.json({
        state: "matched",
        application: { submitted: true, confirmed },
      });
    },
  });
  h.local.jobsSyncV1 = { token: "fixture", outbox: [] };
  Object.assign(h.page.tab, { url, status: "complete" });
  const read = () => h.call({ type: "jobs:panel-read", tabId: 1 });
  assert.equal((await read()).observation, null, "an attempt is insufficient");

  confirmed = true;
  const row = await read();
  assert.equal(row.observation?.phase, "previously-confirmed");
  assert.equal(row.status, null);
  assert.deepEqual(Object.keys(h.storage), []);
  assert.deepEqual(h.local.jobsSyncV1.outbox, []);
  assert.deepEqual(h.updates, []);

  afterLookup = () => {
    receipt = null;
  };
  assert.equal((await read()).observation, null, "the marker disappeared");
  receipt = { url, quote: "" };
  afterLookup = () => {
    h.page.tab.url = posting + "/apply";
  };
  assert.equal((await read()).observation, null, "the tab changed location");
});
