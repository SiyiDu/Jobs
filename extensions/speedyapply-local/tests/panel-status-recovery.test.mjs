import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { pageGroup, consoleSummary } from "../src/custom/console-model.js";
import { createPanelController } from "../src/custom/panel-controller.js";

initializeJobMatchRules();
initializeJobMatch();
const shell = await readModule(
  new URL("../source/content/shell.js", import.meta.url),
  "utf8",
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
  w.eval(shell);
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

test("a saved removal refreshes the sidebar and console without a recruiting-page reply", async (t) => {
  const pageUrl =
    "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Test/Engineer_R123";
  const quote = "The page you are looking for doesn't exist.";
  let acknowledge;
  const h = fixture(t, pageUrl, async (_url, { body }) => {
    const event = JSON.parse(body);
    await new Promise((resolve) => {
      acknowledge = resolve;
    });
    return {
      status: 200,
      ok: true,
      json: async () => ({
        state: "removed",
        event_id: event.event_id,
        expires_at: Date.now() / 1000 + 86400,
      }),
    };
  });
  h.local.jobsSyncV1 = { deviceId: "test-device", token: "test", outbox: [] };
  const page = { ...h.page, url: pageUrl };
  const pending = {
    url: pageUrl,
    message: "岗位已失效",
    state: "pending",
  };
  await h.present.availability(pending);
  const panelMessages = event();
  const notify = h.chrome.runtime.sendMessage;
  h.chrome.runtime.sendMessage = async (message) => {
    await notify(message);
    panelMessages.emit(message, { id: "jobs" });
  };
  let panel;
  const sidebar = createPanelController(
    {
      runtime: {
        id: "jobs",
        onMessage: panelMessages,
        sendMessage: (message) => h.call(message),
      },
      tabs: {
        query: async () => [h.tabs.get(1)],
        onActivated: event(),
        onUpdated: event(),
      },
    },
    (view) => {
      panel = view;
    },
  );
  t.after(() => sidebar.dispose());
  await sidebar.start();
  await h.call(
    {
      type: "jobs:availability-observe",
      url: pageUrl,
      code: "page_missing",
      quote,
    },
    page,
  );
  await until(() => acknowledge);
  assert.match(panel.text, /岗位已失效/);
  const notifications = h.notifications.length;
  acknowledge();

  await until(
    () =>
      h.notifications.length > notifications &&
      !h.local.jobsSyncV1.outbox.length,
  );
  assert.equal(h.notifications.length, notifications + 1);
  assert.deepEqual(
    { ...h.notifications.at(-1) },
    { type: "jobs:panel-changed", tabId: 1 },
  );
  assert.equal(
    h.local.jobsSyncV1.outbox.length,
    0,
    "notification follows the durable receipt",
  );
  assert(
    h.requests.some(
      ({ message }) => message.type === "jobs:availability-result",
    ),
  );
  const status = panel.status;
  assert.equal(status.text, "岗位已失效");
  assert.equal(status.canRestore, false);
  const console = await h.call({ type: "jobs:console-read" });
  assert.equal(console.data.tabs[0].status.text, status.text);
  assert.equal(
    h.storage["jobsPanel:1:status"].closeReason,
    "unavailable",
    "the worker checks the durable receipt before closing",
  );

  // A late pending publication and a worker restart both leave the saved outcome visible.
  await h.present.availability(pending);
  h.restart();
  assert.equal((await h.read()).status.text, status.text);

  assert.equal((await h.read()).status.canRestore, false);
});

test("login choice is attention in the console and sidebar without an answer card or fill action", async (t) => {
  const h = fixture(t);
  h.present.run("started", async () => {});
  await h.present("choose-sign-in");
  const row = await h.read();
  assert.equal(row.status.text, "在网页选登录方式");
  assert.equal(row.status.canFill, false);
  assert.equal(row.status.canRetrySignIn, false);
  assert.equal(row.review, null);
  assert.equal(pageGroup(row), "attention");
  assert.equal(consoleSummary([row]).questions, 0);
  const reply = await h.call({
    type: "jobs:panel-status-action",
    tabId: 1,
    id: row.status.id,
    action: "draft",
  });
  assert.match(reply.error, /当前操作不可用/);
  await h.present("in-progress");
  assert.equal((await h.read()).status.canFill, true);
});

test("account notices ask for action without offering form answers or a code input", async (t) => {
  const h = fixture(t);
  h.present.run("started", async () => {});
  for (const [phase, text] of [
    ["account-verification", "去邮箱验证账号，再登录"],
    ["sign-in-denied", "登录失败，检查邮箱、密码或账号是否被锁"],
  ]) {
    await h.present(phase);
    const row = await h.read();
    assert.equal(row.status.text, text);
    assert.equal(pageGroup(row), "attention");
    assert.equal(row.status.canFill, false);
    assert.equal(row.status.canRetrySignIn, false);
    assert(!row.status.verification);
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

test("AI progress remains visible after a same-document move from posting to application", async (t) => {
  const posting = "https://jobs.ashbyhq.com/fixture/role";
  const h = fixture(t, posting);
  await h.present("preparing");
  h.w.history.pushState({}, "", posting + "/application");
  h.tabs.get(1).url = h.w.location.href;
  await h.present("ai-thinking");
  const waiting = await h.read();
  assert.equal(waiting.review, null, "no AI answers have arrived yet");
  assert.equal(waiting.status?.phase, "ai-thinking");
  assert.equal(waiting.status?.text, "AI 正在生成回答");
  assert.equal(waiting.status?.url, h.w.location.href);
  delete h.storage["jobsPanel:1:status"];
  assert.equal((await h.read()).status?.phase, "ai-thinking");
  await h.present("ai-filling");
  assert.equal((await h.read()).status?.phase, "ai-filling");
  assert(
    h.requests.some(
      ({ message, target }) =>
        message.type === "jobs:document-check" &&
        target.documentId === "top-doc",
    ),
  );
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

test("an embedded document can report a changed location without confusing it with its host URL", async () => {
  const documentUrl = "https://embedded.test/application";
  const requests = [];
  const h = panelWorker({
    send: async (_id, message, target) => {
      requests.push({ message, target });
      if (message.type === "jobs:document-check")
        return { active: false, url: documentUrl };
    },
  });
  const result = await h.call(
    {
      type: "jobs:panel-status",
      id: "embedded",
      text: "正在准备本页",
      phase: "preparing",
      documentUrl,
    },
    {
      ...h.page,
      frameId: 3,
      documentId: "frame-doc",
      url: "https://embedded.test/posting",
    },
  );
  assert.equal(result.ok, true);
  assert.equal(h.storage["jobsPanel:1:status"].url, h.tabs.get(1).url);
  assert.equal(h.storage["jobsPanel:1:status"].documentId, "frame-doc");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].target)), {
    documentId: "frame-doc",
  });
});

test("a missing side-panel status is restored from the current document without starting a fill", async (t) => {
  const h = fixture(t);
  await h.present("awaiting-transition");
  delete h.storage["jobsPanel:1:status"];
  const { status } = await h.read();
  assert.equal(status.text, "已点下一步，等待新页面");
  assert.equal(status.phase, "awaiting-transition");
  assert.equal(status.url, url);
  assert(
    h.requests.every(({ message }) =>
      ["jobs:page-status", "jobs:status-refresh"].includes(message.type),
    ),
  );
  const requests = h.requests.length;
  await h.read();
  assert.equal(
    h.requests.length,
    requests,
    "a valid record needs no extra page request",
  );
});

test("a delayed loading clear cannot erase the AI status restored on load completion", async (t) => {
  const h = fixture(t);
  await h.present("ai-thinking");
  const remove = h.chrome.storage.session.remove;
  let release,
    cleared = false;
  h.chrome.storage.session.remove = async (keys) => {
    await new Promise((resolve) => (release = resolve));
    await remove(keys);
    cleared = true;
  };
  h.tabs.get(1).status = "loading";
  h.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  await until(() => !!release);
  h.tabs.get(1).status = "complete";
  h.chrome.tabs.onUpdated.emit(1, { status: "complete" });
  await tick();
  await tick();
  release();
  await until(() => cleared);
  await tick();
  await tick();
  assert.equal(h.storage["jobsPanel:1:status"]?.phase, "ai-thinking");
});

test("sidebar status carries named completion blockers without copying answers and clears them after completion", async (t) => {
  const h = fixture(t);
  let blockers = [
    {
      fieldId: "field-1",
      question: "Required choice",
      reason: "required-empty",
      value: "never transport this",
    },
  ];
  h.w.JobsPageSession.blockers = () => blockers;
  await h.present("complete-required");
  const { status } = await h.read();
  assert.deepEqual(status.blockers, [
    {
      fieldId: "field-1",
      question: "Required choice",
      reason: "required-empty",
    },
  ]);
  assert.equal(JSON.stringify(status).includes("never transport this"), false);
  const located = [];
  h.w.JobsPageSession.locate = (fieldId) => {
    located.push(fieldId);
    return { ok: true };
  };
  const locate = (fieldId) =>
    h.call({
      type: "jobs:panel-status-action",
      tabId: 1,
      id: status.id,
      action: "locate",
      fieldId,
    });
  assert.equal((await locate("field-1")).ok, true);
  assert.deepEqual(located, ["field-1"]);
  assert.ok(
    (await locate("other-field")).error,
    "only the displayed blockers are accepted",
  );
  assert.deepEqual(located, ["field-1"]);
  blockers = [];
  await h.present("page-complete");
  assert.deepEqual((await h.read()).status.blockers, []);
  assert.ok(
    (await locate("field-1")).error,
    "resolved blockers cannot dispatch stale actions",
  );
});

test("status refresh replies only after the republished record has reached storage", async (t) => {
  const h = fixture(t);
  await h.present("preparing");
  delete h.storage["jobsPanel:1:status"];
  const save = h.chrome.storage.session.set;
  let release,
    settled = false;
  h.chrome.storage.session.set = async (data) => {
    await new Promise((resolve) => (release = resolve));
    await save(data);
  };
  const reading = h.read().then((result) => {
    settled = true;
    return result;
  });
  await until(() => !!release);
  await tick();
  assert.equal(settled, false);
  release();
  assert.equal((await reading).status.phase, "preparing");
});

test("the sidebar recovers after a login route report races the browser URL and loading clear", async (t) => {
  const h = fixture(t);
  await h.present("awaiting-transition");
  h.w.history.replaceState({}, "", url.replace("/email", "/section/1"));
  // The page sees its new URL before Chrome's tab snapshot. Its first report
  // is correctly rejected; the old-URL status must not appear on the new page.
  h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  await tick();
  assert.equal(h.storage["jobsPanel:1:status"].url, url);
  Object.assign(h.tabs.get(1), { url: h.w.location.href, status: "loading" });
  h.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  await until(() => !h.storage["jobsPanel:1:status"]);
  const requests = h.requests.length;
  assert.equal((await h.read()).status, null);
  assert.equal(
    h.requests.length,
    requests,
    "loading never resurrects the outgoing document",
  );
  h.tabs.get(1).status = "complete";
  h.chrome.tabs.onUpdated.emit(1, { status: "complete" });
  await until(() => h.storage["jobsPanel:1:status"]?.url === h.w.location.href);
  assert.equal((await h.read()).status.text, "已点下一步，等待新页面");
});

test("a stale document route falls back to the new top document's current progress", async (t) => {
  const h = fixture(t);
  await h.present("preparing");
  h.storage["jobsPanel:1:status"].documentId = "removed-doc";
  h.storage["jobsPanel:1:status"].url = "https://example.test/old";
  const { status } = await h.read();
  assert.equal(status.documentId, "top-doc");
  assert.equal(status.phase, "preparing");
  assert.deepEqual(
    h.requests
      .filter(({ message }) => message.type === "jobs:status-refresh")
      .map(({ target }) => JSON.parse(JSON.stringify(target))),
    [{ documentId: "removed-doc" }, { frameId: 0 }],
  );
});

test("SmartRecruiters confirmation survives success-route status recovery without leaking to another posting", async (t) => {
  const posting =
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/11111111-1111-4111-8111-111111111111";
  const h = fixture(t, posting);
  await h.present("confirmed");
  h.w.history.replaceState({}, "", posting + "/success?dcr_ci=Fixture");
  h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  await tick();
  Object.assign(h.tabs.get(1), { url: h.w.location.href, status: "loading" });
  h.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  await until(() => !h.storage["jobsPanel:1:status"]);
  assert.equal((await h.read()).status, null);
  h.tabs.get(1).status = "complete";
  h.chrome.tabs.onUpdated.emit(1, { status: "complete" });
  await until(() => h.storage["jobsPanel:1:status"]?.url === h.w.location.href);
  const { status } = await h.read();
  assert.equal(status.phase, "confirmed");
  assert.equal(status.text, "投递成功");
  assert.equal(status.canFill, false);

  h.w.history.replaceState({}, "", posting.replace("11111111", "22222222"));
  Object.assign(h.tabs.get(1), { url: h.w.location.href });
  h.chrome.tabs.onUpdated.emit(1, { url: h.w.location.href });
  await until(() => h.storage["jobsPanel:1:status"]?.url === h.w.location.href);
  assert.equal((await h.read()).status.phase, "preparing");
});

test("human verification progress survives panel recovery and offers no fill action", async (t) => {
  const h = fixture(t);
  const blockers = [
    { fieldId: "fee", question: "Service fee", reason: "invalid" },
    { fieldId: "attachment", question: "Resume", reason: "required-empty" },
  ];
  h.w.JobsPageSession.blockers = () => blockers;
  await h.present("human-verification");
  delete h.storage["jobsPanel:1:status"];
  const { status } = await h.read();
  assert.equal(status.phase, "human-verification");
  assert.match(status.text, /完成人机验证/);
  assert.deepEqual(status.blockers, blockers);
  assert.equal(status.canFill, false);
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

test("Oracle's inline challenge replaces the answer controls and accepts six digits", async (t) => {
  const h = fixture(t);
  h.w.JobsControlFields = {
    writeText: async (node, value) => {
      node.value = value;
      return node;
    },
  };
  h.present.run("started", async () => {});
  await h.present("unsupported-fields");
  const main = h.w.document.createElement("main");
  main.id = "main";
  h.w.document.body.append(main);
  main.innerHTML = `<form><h2>Confirm Your Identity</h2><div>
    ${Array.from({ length: 6 }, (_, index) => `<input aria-label="Enter verification code digit ${index + 1} of six.">`).join("")}
    </div><button type="submit">Verify</button></form>`;
  await until(
    async () => (await h.read()).status.phase === "email-verification",
  );
  const { status } = await h.read();
  assert.equal(status.canFill, false);
  assert.equal(status.verification.length, 6);
  assert.equal(status.verification.numeric, true);
  const fill = (code) =>
    h.call({
      type: "jobs:panel-status-action",
      action: "fill-verification",
      tabId: 1,
      id: status.id,
      verificationId: status.verification.id,
      code,
    });
  const inputs = [...main.querySelectorAll("input")];
  assert((await fill("ABC123")).error);
  assert(inputs.every((input) => !input.value));
  assert.equal((await fill("012345")).ok, true);
  assert.equal(inputs.map((input) => input.value).join(""), "012345");
  assert(!JSON.stringify(h.storage).includes("012345"));
});

test("the panel carries the application's run state and sends start, pause and continue to its page", async (t) => {
  const h = fixture(t);
  const actions = [];
  h.present.run("ready", async (action) => {
    actions.push(action);
  });
  await h.present("ready-to-start");
  const { status } = await h.read();
  assert.equal(status.run, "ready");
  assert.equal(status.canFill, false);
  const act = (action) =>
    h.call({
      type: "jobs:panel-status-action",
      tabId: 1,
      id: status.id,
      action,
    });
  for (const action of ["start", "pause", "resume"])
    assert.equal((await act(action)).ok, true, action);
  assert.deepEqual(actions, ["start", "pause", "resume"]);
  assert.ok((await act("submit")).error, "only known actions reach the page");
  assert.deepEqual(actions, ["start", "pause", "resume"]);
  h.present.run("bogus", null);
  await h.present("idle");
  assert.equal((await h.read()).status.run, "");
});

test("a lost acknowledgement retries only the saved status and retains its finished identity", async (t) => {
  const h = fixture(t);
  h.local["jobsApplicationRun:1"] = { state: "", fromJobs: true };
  const send = h.w.chrome.runtime.sendMessage;
  const ids = [];
  h.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.type, "jobs:panel-status");
    const reply = await send(message);
    ids.push(h.storage["jobsPanel:1:status"].applicationId);
    if (ids.length === 1) {
      h.restart();
      throw Error("worker disconnected after publication");
    }
    return reply;
  };
  await h.present("confirmed", { receiptSaved: true, jobUrl: url });
  assert.ok(ids[0]);
  assert.deepEqual(ids, [ids[0], ids[0]]);
  assert.equal(h.storage["jobsPanel:1:status"].closeReason, "submitted");
});
