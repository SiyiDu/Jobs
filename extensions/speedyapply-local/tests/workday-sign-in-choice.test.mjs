import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const chooser = `
  <button data-automation-id="GoogleSignInButton">Google 登录</button>
  <button data-automation-id="LinkedInSignInButton">LinkedIn 登录</button>
  <button data-automation-id="SignInWithEmailButton">邮箱登录</button>`;
const emailForm = `<form>
  <input data-automation-id="email">
  <input type="password" data-automation-id="password">
  <div data-automation-id="click_filter" role="button">登录</div>
  <button type="button" data-automation-id="signInSubmitButton" aria-hidden="true">登录</button>
</form>`;
const account = {
  accountEmail: "applicant@example.test",
  accountPassword: "synthetic-only",
};
const remembered = {
  data: { remembered: true, registered: false, ownCredentials: false },
};
async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await delay(20);
  }
  assert(check(), "account transition did not settle");
}
async function fixture(t, html = chooser, options = {}) {
  const p = await adapterPage(t, {
    site: "workday",
    url: "https://fixture.wd5.myworkdayjobs.com/en-US/careers/job/City/Role_R1/apply/applyManually",
    html: `<main id="account">${html}</main>`,
  });
  const controller = new p.w.AbortController();
  p.w.jobsBindLifecycle(controller.signal);
  p.w.addEventListener("pagehide", () => controller.abort());
  const messages = [];
  let attempted = false;
  p.w.chrome.runtime.sendMessage = async (message) => {
    messages.push(message);
    if (options.message) {
      const result = options.message(message);
      if (result !== undefined) return result;
    }
    if (message.action === "read") return remembered;
    if (message.action === "check") return { data: { attempted } };
    if (message.action === "begin") {
      assert.equal(attempted, false);
      attempted = true;
    }
    return { data: { ok: true } };
  };
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
  };
  const start = () =>
    p.w.workdayRunApplication({
      ctx,
      accountSettings: options.account ?? account,
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => p.phases.push(phase),
      getProfile:
        options.getProfile ?? (() => assert.fail("no Profile on login")),
    });
  const show = (html) => (p.doc.querySelector("#account").innerHTML = html);
  return { ...p, controller, messages, start, show };
}

for (const configured of [true, false]) {
  test(`provider choice waits without filling, choosing or learning (account configured: ${configured})`, async (t) => {
    const p = await fixture(t, chooser, { account: configured ? account : {} });
    let clicks = 0;
    p.doc.addEventListener("click", () => clicks++);
    await p.start();
    await until(() => p.phases.at(-1) === "choose-sign-in");
    p.doc.querySelector("main").append(p.doc.createElement("span"));
    await delay(30);
    assert.equal(clicks, 0);
    assert.deepEqual(p.messages, []);
    assert.deepEqual(p.phases, ["choose-sign-in"]);
  });
}

test("email selection reaches existing login once; returning allows another provider without remembered selection", async (t) => {
  const p = await fixture(t);
  let logins = 0;
  p.doc.addEventListener("click", (event) => {
    if (event.target.matches('[data-automation-id="click_filter"]')) logins++;
  });
  await p.start();
  p.doc.querySelector('[data-automation-id="SignInWithEmailButton"]').onclick =
    () => p.show(emailForm);
  p.doc.querySelector('[data-automation-id="SignInWithEmailButton"]').click();
  await until(() => p.phases.includes("sign-in-tried"));
  assert.equal(logins, 1);
  assert.equal(p.value('[data-automation-id="email"]'), account.accountEmail);
  p.show(chooser);
  await until(() => p.phases.at(-1) === "choose-sign-in");
  const count = p.messages.length;
  p.doc.querySelector('[data-automation-id="GoogleSignInButton"]').click();
  await delay(30);
  assert.equal(
    p.messages.length,
    count,
    "provider choice stores no preference",
  );
  p.show(emailForm);
  await until(() => p.phases.at(-1) === "sign-in-attempted");
  assert.equal(logins, 1, "returning cannot reset the automatic login quota");
});

test("returning to the chooser cancels a delayed account read, including a later reuse of the old form", async (t) => {
  let release;
  const p = await fixture(t, emailForm, {
    message: (message) =>
      message.action === "read" && !release
        ? new Promise((resolve) => (release = resolve))
        : undefined,
  });
  await p.start();
  await until(() => !!release);
  const oldForm = p.doc.querySelector("form");
  oldForm.hidden = true;
  p.doc.querySelector("main").insertAdjacentHTML("beforeend", chooser);
  await until(() => p.phases.at(-1) === "choose-sign-in");
  release(remembered);
  await delay(40);
  assert.equal(oldForm.querySelector("input").value, "");
  assert.equal(
    p.messages.some((m) => m.action === "begin"),
    false,
  );
  for (const node of p.doc.querySelectorAll("main > button")) node.remove();
  oldForm.hidden = false;
  await until(() => p.phases.at(-1) === "sign-in-tried");
  assert.equal(p.messages.filter((m) => m.action === "begin").length, 1);
});

test("a late login claim cannot click after returning to the provider choice", async (t) => {
  let release;
  const p = await fixture(t, emailForm, {
    message: (message) =>
      message.action === "begin"
        ? new Promise((resolve) => (release = resolve))
        : undefined,
  });
  let clicks = 0;
  p.doc.addEventListener("click", (event) => {
    if (event.target.matches('[data-automation-id="click_filter"]')) clicks++;
  });
  await p.start();
  await until(() => !!release);
  p.show(chooser);
  await until(() => p.phases.at(-1) === "choose-sign-in");
  release({ data: { ok: true } });
  await delay(40);
  assert.equal(clicks, 0);
  assert.equal(
    p.messages.some((m) => m.action === "registered"),
    false,
  );
  assert.equal(p.phases.at(-1), "choose-sign-in");
});

test("hidden provider buttons do not mask email login, and pausing ends the observer", async (t) => {
  const p = await fixture(t, `<div hidden>${chooser}</div>${emailForm}`);
  await p.start();
  await until(() => p.phases.at(-1) === "sign-in-tried");
  assert(!p.phases.includes("choose-sign-in"));
  p.controller.abort();
  const count = p.phases.length;
  p.show(chooser);
  await delay(40);
  assert.equal(p.phases.length, count);
});

test("the application form starts after leaving the choice without any provider automation", async (t) => {
  let profiles = 0,
    runs = 0;
  const p = await fixture(t, chooser, {
    getProfile: async () => {
      profiles++;
      return profile;
    },
  });
  p.w.JobsAutomatic = {
    ...p.w.JobsAutomatic,
    advance: async ({ root }) => {
      assert.equal(
        root.getAttribute("data-automation-id"),
        "applyFlowMyInfoPage",
      );
      runs++;
    },
  };
  await p.start();
  assert.equal(profiles, 0);
  p.show('<form data-automation-id="applyFlowMyInfoPage"></form>');
  await until(() => runs === 1);
  assert.equal(profiles, 1);
  assert.notEqual(p.phases.at(-1), "choose-sign-in");
  assert.deepEqual(p.messages, []);
});
