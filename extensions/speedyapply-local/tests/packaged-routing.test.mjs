import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";
import { packagedScript } from "./helpers/native-package.mjs";
import { panelWorker } from "./helpers/panel-worker.mjs";

const install = await packagedScript("source/entries/content.js", {
  esm: true,
});
function fixture(
  t,
  {
    html = "",
    url,
    autoStart = true,
    fromJobs = true,
    initialRun = "",
    setup = () => {},
  } = {},
) {
  const dom = new JSDOM("<!doctype html><body>" + html, {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window,
    listeners = [],
    sent = [];
  let runState = initialRun,
    entered = false,
    continuedEntry = false;
  t.after(() => {
    w.dispatchEvent(new w.Event("pagehide"));
    w.close();
  });
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  w.chrome = {
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      id: "fixture-extension",
      getManifest: () => ({ version: "fixture" }),
      getURL: (path) => "https://fixture.invalid/" + path,
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const index = listeners.indexOf(fn);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
      sendMessage: async (message) => {
        sent.push(message);
        if (message.type === "getAutofillConfig")
          return {
            data: {
              enabled: true,
              autofillSettings: {
                autoStart,
                autoClickNextPage: false,
                autoSubmit: false,
                saveApplications: false,
                saveResponses: false,
              },
              accountSettings: {},
            },
          };
        if (message.type === "jobs:application-run") {
          if (message.action === "read")
            return { data: { state: runState, fromJobs, entered } };
          if (message.action === "enter") {
            const ok = !entered;
            entered = true;
            return { data: { ok } };
          }
          if (message.action === "continue-entry") {
            const ok = !continuedEntry;
            continuedEntry = true;
            return { data: { ok } };
          }
          runState = { start: "started", pause: "paused", resume: "started" }[
            message.action
          ];
          for (const listener of [...listeners])
            listener(
              { type: "jobs:application-run-changed", state: runState },
              { id: "fixture-extension" },
              () => {},
            );
          return { data: { state: runState } };
        }
        if (message.type === "jobs:application-status")
          return { data: { applied: false, confirmed: false } };
        if (message.type === "jobs:availability-observe")
          return { state: "pending" };
        if (message.type === "saveApplication") return { ok: true };
        if (message.type === "jobs:operator-read")
          return { state: { mode: "person", epoch: "fixture", since: 1 } };
        if (message.type === "jobs:removal-check")
          return { data: { removed: false } };
        return { data: {} };
      },
    },
  };
  setup(w, listeners);
  install(dom);
  const command = (action) =>
    new Promise((resolve) => {
      const id = sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.id;
      for (const listener of [...listeners])
        listener(
          { type: "jobs:status-command", id, action },
          { id: "fixture-extension" },
          resolve,
        );
    });
  return { w, sent, command };
}

async function closePosting(t, url, html, launchUrl = url) {
  const closed = [];
  const worker = panelWorker();
  worker.page.tab.url = url;
  worker.local["jobsApplicationRun:1"] = {
    state: "",
    fromJobs: true,
    launchUrl,
    at: Date.now(),
  };
  worker.chrome.tabs.remove = async (id) =>
    closed.push({ id, receipt: worker.local.jobsSyncV1?.outbox[0]?.payload });
  const h = fixture(t, {
    url,
    html,
    setup(w, listeners) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 100, height: 30 },
      ];
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.id = worker.page.id;
      // Chrome broadcasts status to both review and closing listeners.
      worker.chrome.tabs.sendMessage = (_, message) =>
        new Promise((resolve) => {
          for (const listen of [...listeners])
            listen(message, { id: worker.page.id }, resolve);
        });
      w.chrome.runtime.sendMessage = (message) =>
        [
          "jobs:panel-status",
          "jobs:availability-observe",
          "jobs:auto-close",
        ].includes(message.type)
          ? worker.call(message, { ...worker.page, url })
          : send(message);
    },
  });
  await t.waitFor(() => assert.equal(closed.length, 1), { timeout: 4000 });
  const [{ id, receipt }] = closed;
  assert.equal(id, worker.page.tab.id);
  return { receipt, sent: h.sent };
}

test("a redirected missing posting is queued for removal at the listed URL before closing", async (t) => {
  const listed = "https://www.example.test/global/en/careers/list/123456";
  const { receipt } = await closePosting(
    t,
    "https://jobs.example.test/en/jobs/123456/",
    '<section aria-hidden="true"><h1>Not found</h1><p>The page you are looking for does not exist.</p></section><div role="dialog">We use cookies.</div>',
    listed,
  );
  assert.equal(receipt.proof, "ats_unavailable");
  assert.equal(receipt.code, "page_missing");
  assert.equal(receipt.job_url, listed);
});

test("a closed posting reaches the durable outbox and closes its Jobs tab without a server response", async (t) => {
  const url = "https://tenant.eightfold.ai/careers/job/123";
  const quote = "您正在寻找的工作可能已经关闭。";
  const { receipt, sent } = await closePosting(
    t,
    url,
    `<div id="EFSmartApplyContainer"><div class="heading">${quote}</div></div>`,
  );
  assert.equal(receipt.proof, "ats_unavailable");
  assert.equal(receipt.code, "job_missing");
  assert.equal(receipt.job_url, url);
  assert.equal(receipt.quote, quote);
  assert(
    !sent.some((m) => m.action === "enter" || m.type === "jobs:tab-profile"),
  );
});

test("Qualcomm standalone Eightfold authentication fills only the email after the application starts", async (t) => {
  const { w, sent, command } = fixture(t, {
    url: "https://careers.qualcomm.com/careers/apply?pid=446721162271",
    autoStart: false,
    html: `<div id="candidate-auth-v2-modal" role="dialog">
      <label for="auth-entry-email-input">电子邮件</label>
      <input id="auth-entry-email-input" type="email">
      <button type="button">继续</button>
    </div>`,
    setup(w) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 100, height: 30 },
      ];
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (message) => {
        const result = await send(message);
        if (message.type === "getAutofillConfig")
          result.data.accountSettings = {
            accountEmail: "candidate@example.test",
          };
        return result;
      };
    },
  });
  const input = w.document.querySelector("input");
  const modal = input.parentElement;
  let clicks = 0;
  modal.querySelector("button").onclick = () => clicks++;
  const status = () =>
    sent.findLast((message) => message.type === "jobs:panel-status");
  await t.waitFor(() => assert.equal(status()?.run, "ready"));
  assert.equal(input.value, "");
  assert.equal((await command("start")).ok, true);
  await t.waitFor(() => assert.equal(status()?.phase, "ready-account"));
  assert.equal(input.value, "candidate@example.test");
  assert.equal(status().canFill, false);
  assert.equal(clicks, 0);

  modal.innerHTML = '<input type="password" id="password">';
  await t.waitFor(() => assert.equal(status()?.phase, "application-sign-in"));
  assert.equal(modal.querySelector("input").value, "");
  assert(!sent.some((message) => message.type === "jobs:availability-observe"));
});

test("packaged Workday activation and redirected helpers never start an application or report a URL", async (t) => {
  const base = "https://fixture.wd5.myworkdayjobs.com/Careers/";
  const activation = fixture(t, {
    url: base + "activate/synthetic-example/",
  });
  const redirected = fixture(t, {
    url: base + "login",
    setup(w) {
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (message) =>
        message.type === "jobs:gmail-helper" ? { helper: true } : send(message);
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(activation.sent, []);
  assert.deepEqual(redirected.sent, []);
});

for (const [fromJobs, autoStart, automatic] of [
  [false, true, false],
  [true, true, true],
  [true, false, false],
]) {
  test(`packaged entry respects Jobs opener=${fromJobs} and autoStart=${autoStart}`, async (t) => {
    let clicks = 0;
    const h = fixture(t, {
      url: "https://jobs.lever.co/fixture/123",
      fromJobs,
      autoStart,
      html: '<a data-qa="show-page-apply" href="/fixture/123/apply">Apply</a>',
      setup: (w) =>
        (w.document.querySelector("a").onclick = (event) => {
          event.preventDefault();
          clicks++;
        }),
    });
    const waitForPhase = (phase) =>
      t.waitFor(
        () =>
          assert.equal(
            h.sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.phase,
            phase,
          ),
        { timeout: 3000 },
      );
    await waitForPhase(automatic ? "opening-application" : "ready-to-start");
    assert.equal(clicks, automatic ? 1 : 0);
    assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
    if (!automatic) {
      assert.equal((await h.command("start")).ok, true);
      await t.waitFor(() => assert.equal(clicks, 1), { timeout: 3000 });
    }
    assert.equal((await h.command("pause")).ok, true);
    await waitForPhase("paused");
    assert.equal((await h.command("resume")).ok, true);
    await waitForPhase("entry-claimed");
    assert.equal(clicks, 1, "resume cannot repeat Apply");
  });
}

test("Avature waits for a delayed wizard on a URL that can also show a receipt", async (t) => {
  const { w, sent } = fixture(t, {
    url: "https://careers.mantech.com/en_US/careers/JobApplication?jobId=123",
    initialRun: "started",
    fromJobs: false,
  });
  await new Promise((resolve) => w.setTimeout(resolve, 80));
  const reads = () => sent.filter((m) => m.type === "jobs:tab-profile");
  assert.equal(reads().length, 0);
  w.document.body.innerHTML =
    '<form class="tpt_wizard"><input class="WizardFieldInput" type="email"></form>';
  await t.waitFor(() => assert.equal(reads().length, 1), { timeout: 1500 });
});

for (const instantBack of [false, true]) {
  test(`a posting switch cancels delayed steps until Start (${instantBack ? "immediate Back" : "new form"})`, async (t) => {
    const url = "https://www.tesla.com/careers/search/job/apply/123";
    let started = false;
    let changed = false;
    const { w, sent, command } = fixture(t, {
      url,
      initialRun: "started",
      fromJobs: false,
      setup(w) {
        if (instantBack)
          Object.defineProperty(w, "navigation", {
            value: new w.EventTarget(),
          });
        const send = w.chrome.runtime.sendMessage;
        w.chrome.runtime.sendMessage = async (message) => {
          if (message.type === "jobs:application-run" && changed) {
            if (message.action === "read" && !started)
              return { data: { state: "", fromJobs: false } };
            if (message.action === "start") started = true;
          }
          return send(message);
        };
      },
    });
    const seen = (type) => sent.some((m) => m.type === type);
    await t.waitFor(() => assert(seen("jobs:control-register")));
    changed = true;
    w.history.replaceState({}, "", url.replace("123", "456"));
    if (instantBack) {
      // Both URL changes precede the DOM observer's first notification.
      w.navigation.dispatchEvent(new w.Event("currententrychange"));
      w.history.replaceState({}, "", url);
      w.navigation.dispatchEvent(new w.Event("currententrychange"));
    }
    w.document.body.innerHTML =
      '<form><section id="step--personal"><input name="personal.email" type="email"></section></form>';
    await t.waitFor(() =>
      assert(sent.some((m) => m.phase === "ready-to-start")),
    );
    assert(!seen("jobs:tab-profile"));
    assert.equal((await command("start")).ok, true);
    await t.waitFor(() => assert(seen("jobs:tab-profile")));
  });
}

test("queued account page reads no password and writes no credential fields", async (t) => {
  const h = fixture(t, {
    url: "https://example.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R1/apply/applyManually",
    initialRun: "queued",
    html: '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><button data-automation-id="signInSubmitButton">Sign In</button></form>',
    setup: (w) => {
      w.chrome.storage.local = {
        get: () => assert.fail("queued page read account password"),
      };
    },
  });
  await t.waitFor(
    () => assert(h.sent.some((m) => m.phase === "company-queued")),
    { timeout: 3000 },
  );
  assert(
    [...h.w.document.querySelectorAll("input")].every(
      (node) => node.value === "",
    ),
  );
  assert(
    !h.sent.some(
      (m) =>
        m.type === "jobs:sign-in-memory" ||
        m.type === "jobs:sign-in-attempt" ||
        m.type === "jobs:tab-profile",
    ),
  );
});
