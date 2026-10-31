import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { functionBlock, readModule } from "./helpers/module-source.mjs";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { signInAttempt as runSignInAttempt } from "../src/custom/application-run.js";
const signInAttempt = (
  url,
  action,
  kind,
  storage,
  applicationId = "fixture-application",
) => runSignInAttempt(url, action, kind, storage, applicationId);
const step = functionBlock(
  await readModule(
    new URL("../source/content/adapters/workday.js", import.meta.url),
    "utf8",
  ),
  "workdayAccountStep",
);
const account = {
  accountEmail: "account@example.test",
  accountPassword: "synthetic-default-only",
};
const base = "https://example.wd5.myworkdayjobs.com/en-US/careers";
const registration =
  '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><input type="password" data-automation-id="verifyPassword"><div data-automation-id="click_filter" role="button" aria-label="Create Account">Create Account</div><button type="button" data-automation-id="createAccountSubmitButton" aria-hidden="true" tabindex="-2">Create Account</button><button type="button" data-automation-id="signInLink">Sign In</button></form>';
const login = registration
  .replaceAll("createAccountSubmitButton", "signInSubmitButton")
  .replace('<input type="password" data-automation-id="verifyPassword">', "");
const storage = () => {
  const values = {};
  return {
    values,
    get: async (key) => ({ [key]: values[key] }),
    set: async (v) => Object.assign(values, v),
    remove: async (keys) => {
      for (const k of [keys].flat()) delete values[k];
    },
    getKeys: async () => Object.keys(values),
  };
};
async function fixture(t, html = registration, url = base + "/login") {
  const p = await adapterPage(t, { site: "workday", url, html });
  p.w.eval(step);
  const local = storage(),
    session = storage();
  const controller = new p.w.AbortController();
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
  };
  const api = createSignInMemory({
    local,
    session,
    context: async () => ({
      profileId: "profile",
      email: account.accountEmail,
      active: !ctx.isInvalid,
      applicationId: "fixture-application",
    }),
  });
  const sender = () => ({
    tab: { id: 7 },
    documentId: "doc",
    url: p.w.location.href,
  });
  const listeners = new Map();
  const add = p.doc.addEventListener.bind(p.doc);
  p.doc.addEventListener = (type, handler, ...rest) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(handler);
    return add(type, handler, ...rest);
  };
  const fire = (type, target, isTrusted = true) => {
    for (const handler of listeners.get(type) || [])
      handler({ target, isTrusted });
  };
  const messages = [];
  p.w.chrome.runtime.sendMessage = async (message) => {
    messages.push(message);
    assert(!JSON.stringify(message).includes(account.accountPassword));
    if (message.type === "jobs:sign-in-memory")
      return {
        data: await api.act(
          { ...sender(), url: message.documentUrl },
          message.action,
          message,
        ),
      };
    if (message.type === "jobs:sign-in-attempt")
      return {
        data: await signInAttempt(
          message.documentUrl,
          message.action,
          message.kind,
          session,
        ),
      };
    return {};
  };
  const run = (kind = "create-account") =>
    p.w.workdayAccountStep(
      kind,
      "unused",
      account,
      { autoClickNextPage: true },
      (phase, meta) => {
        p.phases.push(phase);
        p.lastMeta = meta;
      },
      ctx,
    );
  const read = () => api.act(sender(), "read");
  return {
    ...p,
    get lastMeta() {
      return p.lastMeta;
    },
    local,
    session,
    api,
    ctx,
    controller,
    fire,
    messages,
    run,
    read,
    sender,
  };
}
test("Salesforce path: registered, application, logout, Sign In, Candidate Home, next Apply still switches", async (t) => {
  const p = await fixture(t);
  await p.run();
  assert.equal((await p.read()).registered, false);
  p.fire("click", p.doc.querySelector('[data-automation-id="click_filter"]'));
  assert.equal((await p.read()).registered, true);
  p.w.history.pushState({}, "", base + "/job/Role_123/apply");
  p.doc.body.innerHTML =
    '<main data-automation-id="applyFlowPage">Application</main>';
  assert.equal((await p.read()).registered, true);
  // A fresh document on the next Apply switches once, even if the link re-renders.
  const next = await adapterPage(t, {
    site: "workday",
    url: base + "/job/Other_456/apply/applyManually",
    html: registration,
  });
  next.w.eval(step);
  next.w.chrome.runtime.sendMessage = p.w.chrome.runtime.sendMessage;
  let switches = 0;
  next.doc.querySelector('[data-automation-id="signInLink"]').onclick = () =>
    switches++;
  const nextStep = (kind) =>
    next.w.workdayAccountStep(
      kind,
      "unused",
      account,
      { autoClickNextPage: true },
      (phase) => next.phases.push(phase),
      {},
    );
  await nextStep("create-account");
  assert.equal(switches, 1);
  next.doc.body.innerHTML = login;
  let presses = 0;
  next.doc.querySelector('[data-automation-id="click_filter"]').onclick =
    () => {
      presses++;
    };
  await nextStep("sign-in");
  assert.equal(presses, 1);
  next.w.history.pushState({}, "", base + "/userHome");
  next.doc.body.innerHTML = "<main>Candidate Home</main>";
  assert.equal((await p.read()).registered, true);
  const third = await adapterPage(t, {
    site: "workday",
    url: base + "/job/Third_789/apply/applyManually",
    html: registration,
  });
  third.w.eval(step);
  third.w.chrome.runtime.sendMessage = p.w.chrome.runtime.sendMessage;
  let thirdSwitch = 0;
  third.doc.querySelector('[data-automation-id="signInLink"]').onclick = () =>
    thirdSwitch++;
  await third.w.workdayAccountStep(
    "create-account",
    "unused",
    account,
    { autoClickNextPage: true },
    () => {},
    {},
  );
  assert.equal(thirdSwitch, 1);
  assert(!p.messages.some((m) => m.action === "credit"));
});
for (const field of ["email", "password"])
  test(`trusted ${field} edits disable later fill and clicks; reset retains registration and restores a session attempt`, async (t) => {
    const p = await fixture(t, login);
    await p.run("sign-in");
    const input = p.doc.querySelector(`[data-automation-id="${field}"]`);
    p.fire("input", input, false);
    assert.equal((await p.read()).ownCredentials, false);
    p.fire("input", input);
    assert.equal((await p.read()).ownCredentials, true);
    assert.equal(p.phases.at(-1), "own-credentials");
    assert.equal(p.lastMeta.ownCredentials, true);
    p.doc.body.innerHTML = login;
    await p.run("sign-in");
    assert.equal(p.doc.querySelector("input").value, "");
    assert.equal((await p.read()).registered, true);
    await p.api.act(p.sender(), "reset");
    await p.run("sign-in");
    assert.equal(p.doc.querySelector("input").value, account.accountEmail);
    assert.equal(p.phases.at(-1), "sign-in-tried");
  });
test("own credentials still allow Workday registration-to-login switch, unknown registrations never press", async (t) => {
  const p = await fixture(t);
  let switches = 0,
    creates = 0;
  p.doc.querySelector('[data-automation-id="signInLink"]').onclick = () =>
    switches++;
  p.doc.querySelector('[data-automation-id="click_filter"]').onclick = () =>
    creates++;
  await p.run();
  assert.equal(switches, 0);
  assert.equal(creates, 0);
  await p.api.act(p.sender(), "registered");
  await p.api.act(p.sender(), "own");
  await p.run();
  assert.equal(switches, 1);
  await p.run();
  assert.equal(switches, 1);
  assert.equal(p.phases.at(-1), "own-credentials");
});
for (const mode of ["overlay", "submit"])
  test(`trusted ${mode} remembers an account regardless of who filled fields`, async (t) => {
    const p = await fixture(t);
    p.doc.querySelector('input[type="password"]').value =
      "person-entered-value";
    await p.run();
    const target =
      mode === "submit"
        ? p.doc.querySelector("form")
        : p.doc.querySelector('[data-automation-id="click_filter"]');
    const type = mode === "submit" ? "submit" : "click";
    p.fire(type, target, false);
    assert.equal((await p.read()).registered, false);
    p.fire(type, target);
    assert.equal((await p.read()).registered, true);
    assert(!JSON.stringify(p.messages).includes("person-entered-value"));
  });
for (const cancelled of ["edited", "paused"])
  test(`claim race: ${cancelled} before click writes no registration`, async (t) => {
    const p = await fixture(t, login);
    const send = p.w.chrome.runtime.sendMessage;
    let clicks = 0;
    p.doc.querySelector('[data-automation-id="click_filter"]').onclick = () =>
      clicks++;
    p.w.chrome.runtime.sendMessage = async (m) => {
      const reply = await send(m);
      if (m.type === "jobs:sign-in-attempt" && m.action === "begin") {
        if (cancelled === "paused") p.controller.abort();
        else p.fire("input", p.doc.querySelector('input[type="password"]'));
      }
      return reply;
    };
    await p.run("sign-in");
    assert.equal(clicks, 0);
    assert.equal((await p.read()).registered, false);
  });
test("paused observers do not record presses or edits", async (t) => {
  const p = await fixture(t);
  await p.run();
  p.controller.abort();
  p.fire("input", p.doc.querySelector("input"));
  p.fire("click", p.doc.querySelector('[data-automation-id="click_filter"]'));
  assert.equal((await p.read()).registered, false);
  assert.equal((await p.read()).ownCredentials, false);
});
test("only visible login pages offer retry; registration and hidden login forms do not", async (t) => {
  const p = await fixture(t);
  assert.equal(p.w.isSignInPage(), false);
  p.doc.body.innerHTML = login;
  assert.equal(p.w.isSignInPage(), true);
  p.doc.querySelector("form").hidden = true;
  assert.equal(p.w.isSignInPage(), false);
});
