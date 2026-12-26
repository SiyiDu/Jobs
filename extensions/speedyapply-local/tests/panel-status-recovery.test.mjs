import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";

import { JobsJobMatch } from "../src/custom/job-match.js";
import { pageGroup } from "../src/custom/console-model.js";

const shell = await formSource(
  ["source/content/shell.js", "submission-guard"],
  {
    start: ["initializeSubmissionGuard"],
    doubles: {
      "sign-in-credit": ["isSignInPage"],
      "page-state": ["pageFacts"],
      "control-content": ["JobsPageSession"],
      "control-fields": ["JobsControlFields"],
    },
  },
);
const url =
  "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/123/apply/email";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await tick();
  }
  assert(await check(), "status recovery did not complete");
}
function fixture(t, initialUrl = url, fetch = undefined) {
  const w = new JSDOM("<body/>", {
    url: initialUrl,
    runScripts: "outside-only",
  }).window;
  const listeners = [],
    invalidated = [],
    requests = [];
  const h = panelWorker({
    fetch,
    send: async (_tabId, message, target) => {
      requests.push({ message, target });
      if (message.type === "jobs:availability-result")
        throw Error("Recruiting page did not receive the push");
      if (target.documentId && target.documentId !== "top-doc")
        throw Error("Receiving end does not exist");
      if (message.type === "jobs:document-check")
        return { active: true, url: w.location.href };
      return dispatch(listeners, message, { id: "jobs" });
    },
  });
  Object.assign(h.tabs.get(1), { url: initialUrl, status: "complete" });
  w.JobsJobMatch = JobsJobMatch;
  w.JobsPageSession = {};
  w.chrome = {
    storage: { onChanged: event() },
    runtime: {
      id: "jobs",
      sendMessage: (message) =>
        h.call(message, {
          ...h.page,
          // Chrome retains the document's original URL across pushState.
          url: initialUrl,
          tab: { ...h.tabs.get(1) },
        }),
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const index = listeners.indexOf(fn);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
    },
  };
  h.local["jobsOperator:1"] = { mode: "person", epoch: "fixture" };
  w.eval(shell);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  const present = w.statusPresenter({
    onInvalidated: (fn) => invalidated.push(fn),
  });
  t.after(() => {
    invalidated.forEach((fn) => fn());
    w.close();
  });
  const read = () => h.call({ type: "jobs:panel-read", tabId: 1 });
  return { ...h, w, present, requests, read };
}

test("the panel restores section progress without collecting answers or employer names", async (t) => {
  const h = fixture(t);
  const step = { name: "employment", state: "running", done: 1, total: 2 };
  await h.present("in-progress", {
    reason: "employment",
    sections: [
      { ...step, company: "Example" },
      { name: "unknown", state: "running" },
    ],
  });
  for (const replay of [false, true]) {
    if (replay) delete h.storage["jobsPanel:1:status"];
    const { status } = await h.read();
    assert.equal(status.text, "正在核对工作经历");
    assert.deepEqual(JSON.parse(JSON.stringify(status.sections)), [step]);
  }
  await h.present("preparing");
  assert.equal((await h.read()).status.sections, undefined);
});

test("inline confirmation and panel recovery share the close decision even after a failed save", async (t) => {
  const posting = "https://apply.workable.com/fixture/j/123456/";
  const h = fixture(t, posting + "apply/");
  h.local["jobsApplicationRun:1"] = {
    state: "started",
    fromJobs: true,
    id: "fixture",
    host: new URL(posting).host,
    job: JobsJobMatch.key(posting),
  };
  const result = posting + "apply/?success";
  h.w.history.pushState({}, "", result);
  h.page.tab.url = result;
  await h.present("confirmed", { receiptSaved: false });
  const pending = (await h.read()).status;
  assert.equal(pending.phase, "receipt-recording");
  assert.equal(pending.closeReason, "");
  assert.equal(h.local["jobsApplicationRun:1"].state, "started");

  await h.present("receipt-unsaved");
  for (const replay of [false, true]) {
    if (replay) delete h.storage["jobsPanel:1:status"];
    const { status } = await h.read();
    assert.equal(status.closeReason, "submitted");
    assert.equal(status.applicationId, "fixture");
    assert.match(status.text, /未确认保存/);
  }
});

test("login retry requires a own-credential login, and disappears after another tab clears it", async (t) => {
  const h = fixture(t);
  let login = true,
    ownCredentials = true;
  h.w.isSignInPage = () => login;
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "jobs:sign-in-memory"
      ? Promise.resolve({ data: { ownCredentials } })
      : send(message);
  h.present.run("started", async () => {});
  await h.present("sign-in-attempted");
  assert.equal(
    (await h.read()).status.canRetrySignIn,
    false,
    "fallback attempt has no persistent record",
  );
  await h.present("own-credentials", { ownCredentials: true });
  assert.equal((await h.read()).status.canRetrySignIn, true);
  ownCredentials = false;
  h.w.chrome.storage.onChanged.emit(
    { "jobsSignInMemory:fixture": {} },
    "local",
  );
  await until(async () => !(await h.read()).status.canRetrySignIn);
  await tick();
  assert.equal((await h.read()).status.canRetrySignIn, false);
  login = false;
  await h.present("own-credentials", { ownCredentials: true });
  assert.equal((await h.read()).status.canRetrySignIn, false);
  login = true;
  h.present.run("paused", async () => {});
  await h.present("own-credentials", { ownCredentials: true });
  assert.equal((await h.read()).status.canRetrySignIn, false);
});

test("a URL change cannot let an old or removed document replace current progress", async (t) => {
  const h = fixture(t);
  await h.present("preparing");
  const before = structuredClone(h.storage["jobsPanel:1:status"]);
  const next = url.replace("/email", "/section/1");
  h.tabs.get(1).url = next;
  const report = {
    type: "jobs:panel-status",
    id: "stale",
    text: "正在准备回答",
    phase: "ai-thinking",
    documentUrl: next,
  };
  const sender = { ...h.page, url };
  assert.match((await h.call(report, sender)).error, /location changed/);
  assert.match(
    (await h.call(report, { ...sender, documentId: "removed-doc" })).error,
    /Receiving end does not exist/,
  );
  assert.match(
    (await h.call({ ...report, documentUrl: url }, sender)).error,
    /location changed/,
  );
  assert.deepEqual(h.storage["jobsPanel:1:status"], before);
});

test("a late Greenhouse email challenge replaces pending submission and routes only the panel's explicit code", async (t) => {
  const h = fixture(t, "https://job-boards.greenhouse.io/fixture/jobs/123");
  h.w.JobsControlFields = {
    writeText: async (node, value) => {
      node.value = value;
      return node;
    },
  };
  h.present.run("started", async () => {});
  await h.present("submitting");
  assert.equal((await h.read()).status.phase, "submitting");
  const challenge = `<fieldset id="email-verification"><legend>Security code</legend>${Array.from(
    { length: 8 },
    (_, index) =>
      `<input id="security-input-${index}" type="text" maxlength="1">`,
  ).join("")}</fieldset>`;
  h.w.document.body.innerHTML = `<form id="application-form">${challenge}</form>`;
  await until(
    async () => (await h.read()).status.phase === "email-verification",
  );
  delete h.storage["jobsPanel:1:status"];
  const row = await h.read();
  assert.equal(row.status.phase, "email-verification");
  assert.equal(row.status.verification.length, 8);
  assert.equal(row.status.canFill, false);
  assert.equal(pageGroup(row), "attention");
  const code = "aB2dE5g8";
  const command = {
    type: "jobs:panel-status-action",
    action: "fill-verification",
    tabId: 1,
    id: row.status.id,
    verificationId: row.status.verification.id,
    code,
  };
  assert(
    (
      await h.call(command, {
        ...h.page,
        url: h.chrome.runtime.getURL("console.html"),
      })
    ).error,
  );
  assert((await h.call({ ...command, code: "oops" })).error);
  const form = h.w.document.querySelector("form");
  let submits = 0;
  form.addEventListener("submit", () => submits++);
  const result = await h.call(command);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result), ["ok"]);
  assert.equal(
    [...form.querySelectorAll("input")].map((node) => node.value).join(""),
    code,
  );
  assert.equal(submits, 0);
  assert(!JSON.stringify(h.storage).includes(code));

  form.innerHTML = challenge;
  assert(
    (await h.call(command)).error,
    "a stale command may never write to a replacement challenge",
  );
  assert([...form.querySelectorAll("input")].every((node) => !node.value));
  form.replaceChildren();
  await until(async () => (await h.read()).status.phase === "submitting");
});

for (const scenario of [
  "greenhouse",
  "manual-submit",
  "changed",
  "captcha",
  "other-code",
  "disabled",
  "delayed",
  "ambiguous",
]) {
  test("automatic email confirmation: " + scenario, async (t) => {
    const gh = [
      "greenhouse",
      "manual-submit",
      "captcha",
      "other-code",
    ].includes(scenario);
    const h = fixture(
      t,
      gh ? "https://job-boards.greenhouse.io/acme/jobs/123" : url,
    );
    const { w, present } = h;

    const calls = [];
    const send = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = async (message) => {
      if (!message.type.startsWith("jobs:submission-")) return send(message);
      calls.push(message.type);
      return { data: { id: "guard" } };
    };
    present.run("started", async () => {});
    const doc = w.document;
    doc.body.innerHTML = gh
      ? '<form id="application-form"><div class="application--submit"><button type="submit">Submit application</button></div></form>'
      : '<main id="main"><form><button type="button">VERIFY</button><button type="button">Send New Code</button></form></main>';
    const form = doc.querySelector("form"),
      button = form.querySelector("button");
    let clicks = 0;
    form.addEventListener("click", (e) => {
      e.preventDefault();
      assert.equal(e.target, button);
      clicks++;
    });
    if (gh) {
      await w.JobsSubmissionGuard.beforeNavigate("submit", form, button);
      assert(w.JobsSubmissionGuard.clickNavigate("submit", button));
      await present("submitting");
    }
    const code = gh ? "ABC01234" : "012345";
    const fields = Array.from(code, (_, i) =>
      gh
        ? `<input id="security-input-${i}" type="text" maxlength="1" autocomplete="one-time-code">`
        : `<input aria-label="Enter verification code digit ${i + 1} of six.">`,
    ).join("");
    form.insertAdjacentHTML(
      "beforeend",
      gh
        ? '<fieldset id="email-verification">' + fields + "</fieldset>"
        : "<div>" + fields + "</div>",
    );
    await present("idle");
    const { status } = await h.read();
    const command = (extra) =>
      h.chrome.tabs.sendMessage(
        1,
        {
          type: "jobs:status-command",
          id: status.id,
          documentUrl: w.location.href,
          mailSince: status.mailSince,
          ...extra,
        },
        { documentId: "top-doc" },
      );
    assert(
      (await command({ action: "mail-progress", stage: "mail-filling" })).ok,
    );
    assert(
      (
        await command({
          action: "fill-verification",
          verificationId: status.verification.id,
          code,
        })
      ).ok,
    );
    if (scenario === "changed") form.querySelector("input").value = "9";
    if (scenario === "captcha")
      form.insertAdjacentHTML(
        "beforeend",
        '<iframe title="Security Challenge"></iframe>',
      );
    if (scenario === "other-code")
      form.insertAdjacentHTML(
        "beforeend",
        '<input autocomplete="one-time-code">',
      );
    if (scenario === "disabled") button.disabled = true;
    if (scenario === "delayed") {
      button.disabled = true;
      w.setTimeout(() => {
        button.disabled = false;
      }, 80);
    }
    if (scenario === "ambiguous") button.after(button.cloneNode(true));
    const finish = () =>
      command({
        action: "mail-progress",
        stage: "mail-filled",
        advance: scenario !== "manual-submit",
      });
    await Promise.all([finish(), finish()]);
    const confirm = ["greenhouse", "oracle", "delayed"].includes(scenario);
    assert.equal(clicks, Number(gh) + Number(confirm));
    assert.equal(
      (await h.read()).status.phase,
      confirm ? "mail-pressed" : "mail-filled",
    );
    if (confirm) {
      form.querySelector("input").setAttribute("aria-invalid", "true");
      await until(async () => (await h.read()).status.phase === "mail-check");
      assert.equal(clicks, Number(gh) + 1);
    }
    assert.deepEqual(
      calls,
      gh ? ["jobs:submission-prepare", "jobs:submission-attempted"] : [],
    );
    if (gh)
      assert.equal(
        w.JobsSubmissionGuard.clickNavigate("submit", button),
        false,
      );
    assert(!JSON.stringify(h.storage).includes(code));
  });
}

test("Workday opening is distinct from verification and does not navigate or replace the source page", async (t) => {
  const page = "https://alpha.wd5.myworkdayjobs.com/Careers/login";
  const h = fixture(t, page);
  h.present.run("started", async () => {});
  const noticed = Date.now();
  await h.present("account-verification");
  const { status } = await h.read();
  assert(status.mailSince >= noticed && status.mailSince <= Date.now());
  assert.equal(status.mailResentAt, 0);
  let checks = 0;
  h.present.mailOpened(() => checks++);
  const opened = (stage = "mail-opened") =>
    h.chrome.tabs.sendMessage(
      1,
      {
        type: "jobs:status-command",
        id: status.id,
        mailSince: status.mailSince,
        documentUrl: page,
        action: "mail-progress",
        stage,
        advance: true,
      },
      { documentId: "top-doc" },
    );
  assert((await opened("mail-opening")).ok);
  assert((await opened()).ok);
  assert((await opened()).ok);
  assert.equal(checks, 1);
  assert.equal((await h.read()).status.phase, "mail-opened");
  assert.equal(h.w.location.href, page);
  await h.present("signing-in");
  assert((await opened()).error);
  assert.equal((await h.read()).status.phase, "signing-in");
});

test("panel routes only offered login methods to the current chooser", async (t) => {
  const h = fixture(
    t,
    "https://fixture.wd1.myworkdayjobs.com/en-US/jobs/login",
  );
  const clicks = [];
  h.present.run("started", async () => {});
  await h.present("choose-sign-in", {
    signInChoice: {
      methods: ["email", "apple"],
      select: (method) => !!clicks.push(method),
    },
  });
  const { status } = await h.read();
  assert.deepEqual([...status.signInMethods], ["email", "apple"]);
  const choose = (method) =>
    h.call({
      type: "jobs:panel-status-action",
      tabId: 1,
      id: status.id,
      action: "sign-in:" + method,
    });
  assert.ok((await choose("google")).error);
  assert.ok((await choose("email")).ok);
  await h.present("signing-in");
  assert.ok((await choose("email")).error);
  assert.deepEqual(clicks, ["email"]);
});
