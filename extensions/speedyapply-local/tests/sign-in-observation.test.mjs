import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { functionBlock, readModule } from "./helpers/module-source.mjs";
const workdayStep = functionBlock(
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
const url = "https://example.wd5.myworkdayjobs.com/en-US/careers/login";
const registration =
  '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><input type="password" data-automation-id="verifyPassword"><div data-automation-id="click_filter" role="button" aria-label="Create Account">Create Account</div><button type="button" data-automation-id="createAccountSubmitButton" aria-hidden="true" tabindex="-2">Create Account</button><button type="button" data-automation-id="signInLink">Sign In</button></form>';

for (const cancelled of ["edited", "paused"]) {
  test(`Workday does not click if ${cancelled} while the worker claims an attempt`, async (t) => {
    const p = await adapterPage(t, {
      site: "workday",
      url,
      html: registration.replaceAll(
        "createAccountSubmitButton",
        "signInSubmitButton",
      ),
    });
    p.w.eval(workdayStep);
    let clicks = 0;
    const ctx = { isInvalid: false };
    const listeners = new Map();
    const add = p.doc.addEventListener.bind(p.doc);
    p.doc.addEventListener = (type, handler, ...rest) => {
      listeners.set(type, handler);
      return add(type, handler, ...rest);
    };
    p.doc.querySelector('[data-automation-id="click_filter"]').onclick = () =>
      clicks++;
    p.w.chrome.runtime.sendMessage = async ({ action }) => {
      if (action === "read")
        return { data: { remembered: true, state: "unknown" } };
      if (action === "begin") {
        if (cancelled === "edited")
          listeners.get("input")({
            isTrusted: true,
            target: p.doc.querySelector('input[type="password"]'),
          });
        else ctx.isInvalid = true;
      }
      return { data: { ok: true } };
    };
    await p.w.workdayAccountStep(
      "sign-in",
      "unused",
      account,
      { autoClickNextPage: true },
      (phase) => p.phases.push(phase),
      ctx,
    );
    assert.equal(clicks, 0);
  });
}

test("Workday retry recognizes the visible overlay, excludes registration and respects hidden forms", async (t) => {
  const p = await adapterPage(t, { url, html: registration });
  assert.equal(p.w.isSignInPage(), false);
  const button = p.doc.querySelector(
    '[data-automation-id="createAccountSubmitButton"]',
  );
  button.dataset.automationId = "signInSubmitButton";
  assert.equal(p.w.isSignInPage(), true);
  p.doc.querySelector("form").hidden = true;
  assert.equal(p.w.isSignInPage(), false);
});

test("only starting an actual declared application step emits credit, alongside auto_step_started", async (t) => {
  const p = await adapterPage(t, {
    url,
    html: '<div data-automation-id="applyFlowPage"><form data-automation-id="contactInformationPage"></form></div>',
  });
  const send = p.w.chrome.runtime.sendMessage;
  let credits = 0;
  p.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:sign-in-memory") {
      assert.equal(message.action, "credit");
      credits++;
      return { data: { ok: true } };
    }
    return send(message);
  };
  assert.equal(credits, 0, "merely appearing on a form is not success");
  await p.fill(() => {});
  assert.equal(credits, 1);
  assert.equal(p.notes.filter((n) => n.type === "auto_step_started").length, 1);
  await p.fill(() => {});
  assert.equal(
    credits,
    1,
    "reusing a finished step does not create a new success signal",
  );
});

for (const state of ["allowed", "unknown", "blocked"]) {
  test(`Workday switches a remembered account from registration once: ${state}`, async (t) => {
    const p = await adapterPage(t, {
      site: "workday",
      url,
      html: registration,
    });
    p.w.eval(workdayStep);
    let clicks = 0;
    const button = p.doc.querySelector('[data-automation-id="signInLink"]');
    button.onclick = () => clicks++;
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.action, "read");
      assert(!JSON.stringify(message).includes(account.accountPassword));
      return { data: { remembered: true, state } };
    };
    const run = () =>
      p.w.workdayAccountStep(
        "create-account",
        '[data-automation-id="createAccountSubmitButton"]',
        account,
        { autoClickNextPage: true },
        (phase) => p.phases.push(phase),
        { isInvalid: false },
      );
    await run();
    assert.equal(clicks, state === "allowed" ? 1 : 0);
    if (state !== "allowed") {
      assert.equal(
        p.doc.querySelector("input[type=password]").value,
        account.accountPassword,
      );
      assert(p.phases.includes("create-account"));
    } else {
      assert.equal(p.doc.querySelector("input[type=password]").value, "");
      button.replaceWith(button.cloneNode(true));
      p.doc.querySelector('[data-automation-id="signInLink"]').onclick = () =>
        clicks++;
      await run();
      assert.equal(
        clicks,
        1,
        "a replacement control does not grant a second switch",
      );
    }
  });
}

test("blocked login can be retried using untouched plugin-filled fields, and never leaks the password", async (t) => {
  const p = await adapterPage(t, {
    site: "workday",
    url,
    html: '<form><input data-automation-id="email"><input data-automation-id="password" type="password"><div data-automation-id="click_filter" role="button" aria-label="Sign In">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true" tabindex="-2">Sign In</button></form>',
  });
  p.w.eval(workdayStep);
  let state = "blocked",
    clicks = 0;
  const messages = [];
  p.doc.querySelector('[data-automation-id="click_filter"]').onclick = () =>
    clicks++;
  p.w.chrome.runtime.sendMessage = async (message) => {
    messages.push(message);
    if (message.action === "read") return { data: { remembered: true, state } };
    if (message.action === "begin") {
      state = "blocked";
      return { data: { ok: true } };
    }
    assert.fail("no success heuristic");
  };
  const run = () =>
    p.w.workdayAccountStep(
      "sign-in",
      '[data-automation-id="signInSubmitButton"]',
      account,
      { autoClickNextPage: true },
      (phase) => p.phases.push(phase),
      { isInvalid: false },
    );
  await run();
  assert.equal(clicks, 0);
  assert(p.phases.includes("sign-in-blocked"));
  state = "unknown"; // The side panel resets the record, then restarts the step.
  await run();
  assert.equal(clicks, 1);
  assert(
    !JSON.stringify({
      messages,
      notes: p.notes,
      traces: p.traces,
      requests: p.requests,
    }).includes(account.accountPassword),
  );
});

test("manual submit uses only ownership and trusted events, and password editing revokes pending credit", async (t) => {
  const p = await adapterPage(t, { url, html: registration });
  const listeners = new Map();
  const listen = p.doc.addEventListener.bind(p.doc);
  p.doc.addEventListener = (type, fn, ...options) => {
    listeners.set(type, fn);
    return listen(type, fn, ...options);
  };
  const email = p.doc.querySelector('[data-automation-id="email"]');
  const password = p.doc.querySelector('[data-automation-id="password"]');
  p.w.accountFieldWritten(email);
  p.w.accountFieldWritten(password);
  Object.defineProperty(password, "value", {
    get() {
      assert.fail("success attribution must never read the password");
    },
  });
  let pressed = 0,
    edited = 0,
    live = true;
  const stop = p.w.observeDefaultAccount([email, password], {
    live: () => live,
    target: () =>
      p.w.jobsStepControl(
        p.w.JobsPlatformConfig.structure.workday.createAccountControl,
      ),
    pressed: () => pressed++,
    edited: () => edited++,
  });
  listeners.get("click")({
    isTrusted: false,
    target: p.doc.querySelector('[data-automation-id="click_filter"]'),
  });
  assert.equal(pressed, 0);
  listeners.get("click")({
    isTrusted: true,
    target: p.doc.querySelector('[data-automation-id="click_filter"]'),
  });
  assert.equal(pressed, 1, "the observed Workday overlay is the manual target");
  listeners.get("submit")({
    isTrusted: true,
    target: p.doc.querySelector("form"),
  });
  assert.equal(pressed, 2);
  listeners.get("input")({ isTrusted: true, target: password });
  assert.equal(edited, 1);
  listeners.get("submit")({
    isTrusted: true,
    target: p.doc.querySelector("form"),
  });
  assert.equal(pressed, 2, "editing revokes default-password ownership");
  live = false;
  listeners.get("submit")({
    isTrusted: true,
    target: p.doc.querySelector("form"),
  });
  assert.equal(pressed, 2, "paused sessions cannot register a manual attempt");
  stop();
});

const forms = [
  [
    "workday",
    url,
    '<div data-automation-id="applyFlowPage"><div id="root" data-automation-id="contactInformationPage"><input></div></div>',
    true,
  ],
  [
    "workday",
    url,
    '<div id="root" data-automation-id="applyFlowPage"><input type="password"></div>',
    false,
  ],
  [
    "workday",
    url,
    '<div id="root" data-automation-id="applyFlowPage"><input><button data-automation-id="resetPasswordButton">Reset</button></div>',
    false,
  ],
  [
    "tiktok",
    "https://lifeattiktok.com/resume/1/apply",
    '<div class="resumeFormPage"><form id="root"><input></form></div>',
    true,
  ],
  [
    "tiktok",
    "https://lifeattiktok.com/create-account",
    '<form id="root"><input type="password"></form>',
    false,
  ],
  [
    "successfactors",
    "https://career5.successfactors.eu/career?company=One",
    '<form id="root"><input></form>',
    true,
  ],
  [
    "successfactors",
    "https://career5.successfactors.eu/career?company=One",
    '<form id="root"><input id="username"><input id="password" type="password"></form>',
    false,
  ],
  [
    "successfactors",
    "https://career5.successfactors.eu/career?company=One",
    '<form id="root"><input id="username"></form>',
    false,
  ],
  [
    "dayforce",
    "https://jobs.dayforcehcm.com/en-US/One/candidateportal/jobs/1/apply",
    '<div id="root" test-id="manual-application-dayforce-jobs"><input></div>',
    true,
  ],
  [
    "dayforce",
    "https://dfid.dayforcehcm.com/globalidentity/account/register",
    '<form id="root"><input type="password"></form>',
    false,
  ],
  [
    "ultipro",
    "https://recruiting.ultipro.com/One/apply",
    '<div id="root" class="form" ><input type="password"></div>',
    false,
  ],
  [
    "icims",
    "https://example.icims.com/jobs/1/candidate",
    '<form id="root"><div class="iCIMS_CandidatePage"><input></div></form>',
    false,
  ],
];
for (const [platform, url, html, accepted] of forms) {
  test(`${platform}: only a declared application root grants success (${accepted}, ${html.slice(0, 50)})`, async (t) => {
    const p = await adapterPage(t, { url, html });
    const messages = [];
    p.w.chrome.runtime.sendMessage = async (message) => {
      messages.push(message);
      return { data: { ok: true } };
    };
    const root = p.doc.querySelector("#root");
    p.w.creditSignInStep(root, () => false);
    assert.equal(messages.length, 0);
    p.w.creditSignInStep(root, () => true);
    assert.equal(messages.length, accepted ? 1 : 0);
    if (accepted)
      assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
        { type: "jobs:sign-in-memory", action: "credit", documentUrl: url },
      ]);
  });
}
