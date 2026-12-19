import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { memoryFixture } from "./helpers/account-memory.mjs";
import { readTestModule } from "./helpers/module-source.mjs";
import { canReadAccount } from "../source/account-access.js";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { signInAttempt } from "../src/custom/application-run.js";
import { setTimeout as delay } from "node:timers/promises";

async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) await delay(20);
  return check();
}

const account = {
  accountEmail: "applicant@example.test",
  accountPassword: "synthetic-only",
};
function accountButton(doc, label) {
  const host = doc.querySelector("evr-button");
  if (!host)
    return doc.querySelector(
      '[data-automation-id="click_filter"],button,input[type="submit"]',
    );
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<button type="submit">${label}</button>`;
  return shadow.querySelector("button");
}
const folderMethods =
  "https://jobs.siemens.com/en_US/externaljobs/ApplicationMethods?folderId=123";
const folderLogin = `<form id="submitForm" class="form form--login"><input id="username" autocomplete="username" required><input id="password" type="password" autocomplete="current-password" required><button id="login" type="submit" name="login">Log in</button></form>
<a href="Register?folderId=123" class="uploadResumeTriggerLater" id="methodButton--later">Self-complete</a>`;
const cases = [
  ["avature", folderMethods, folderLogin, 2, true],
  [
    "workday",
    "https://example.wd5.myworkdayjobs.com/en-US/careers/login",
    '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><div data-automation-id="click_filter" role="button" aria-label="Sign In">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true" tabindex="-2">Sign In</button></form>',
    2,
    true,
  ],
  [
    "tiktok",
    "https://lifeattiktok.com/login",
    '<form><input id="email"><input type="password" id="password"><button data-test="signInBtn">Sign In</button></form>',
    2,
    true,
  ],
  [
    "successfactors",
    "https://career5.successfactors.eu/career?company=Fixture",
    '<form><input id="username"><input type="password" id="password"><button>Sign In</button></form>',
    2,
    true,
  ],
  [
    "icims",
    "https://example.icims.com/jobs/123/engineer/login",
    '<div class="iCIMS_LoginPage"><form><input id="email" name="css_loginName"><input id="enterEmailSubmitButton" type="submit" value="Next"></form></div>',
    1,
    true,
  ],
  [
    "dayforce",
    "https://dfid.dayforcehcm.com/globalidentity/account/login",
    '<form id="loginForm"><input id="email" required><input type="password" id="password" required><input type="submit" hidden><evr-button type="submit"></evr-button><a href="/globalidentity/account/register">Create one now.</a></form>',
    2,
    true,
  ],
  [
    "ultipro",
    "https://example.ultipro.com/login",
    '<form class="auth-form"><div class="username"><input></div><div class="passphrase"><input type="password"></div><button>Sign In</button></form>',
    2,
    false,
  ],
  [
    "eightfold",
    "https://careers.example.test/careers/apply?pid=123",
    '<form><div id="candidate-auth-v2-modal"><div data-testid="auth-entry-container"><input id="auth-entry-email-input" type="email" name="email"><button class="password-login-button">Continue</button></div></div></form>',
    1,
    false,
  ],
];

for (const [site, url, html, count, automatic] of cases) {
  test(`${site}: remembered default fills locally; declared account steps advance`, async (t) => {
    const p = await adapterPage(t, { site, url, html });
    const controller = new p.w.AbortController();
    const ctx = {
      signal: controller.signal,
      get isInvalid() {
        return controller.signal.aborted;
      },
      onInvalidated: (fn) => controller.signal.addEventListener("abort", fn),
    };
    p.w.addEventListener("pagehide", () => controller.abort());
    p.w.jobsBindLifecycle(controller.signal);
    let clicks = 0;
    const attempts = [];
    let typed = [];
    const button = accountButton(p.doc, "Sign In");
    const pressed = [];
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      button.addEventListener(type, () => pressed.push(type));
    let focusedAtClick = null;
    // Like Workday's no-captcha timer, a press sooner than a person could
    // make one after the form appears is silently dropped.
    const shown = Date.now();
    let early = 0;
    button.onclick = (event) => {
      event.preventDefault();
      if (site !== "icims" && Date.now() - shown < 500) return void early++;
      clicks++;
      pressed.push("click");
      focusedAtClick = p.doc.activeElement;
      typed = Array.from(
        p.doc.querySelectorAll('input:not([type="submit"])'),
        (node) => node.value,
      );
      // Signed in: the site leaves the form for the application's address.
      p.doc.querySelector("form").remove();
      p.w.history.pushState({}, "", "/apply");
    };
    const backend = memoryFixture();
    backend.current.email = account.accountEmail;
    backend.sender.url = url;
    if (!["icims", "eightfold"].includes(site))
      await backend.act("submitted", { mode: "default" });
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert(!JSON.stringify(message).includes(account.accountPassword));
      attempts.push([message.action, message.kind]);
      if (site === "icims") {
        assert.equal(message.type, "jobs:sign-in-attempt");
        return {
          data: await signInAttempt(
            url,
            message.action,
            message.kind,
            backend.session,
            backend.current.applicationId,
          ),
        };
      }
      assert.equal(message.type, "jobs:sign-in-memory");
      return {
        data: await backend.api.act(backend.sender, message.action, message),
      };
    };
    await p.w[site + "RunApplication"]({
      ctx,
      accountSettings: account,
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () => assert.fail("sign-in must not fetch a Profile"),
    });
    assert(
      await until(() =>
        automatic ? clicks === 1 : p.phases.includes("ready-account"),
      ),
    );
    assert.equal(clicks, automatic ? 1 : 0);
    assert.equal(early, 0);
    if (automatic) {
      // A person's press: focused fields commit first; one click follows.
      assert.deepEqual(pressed, [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]);
      assert(!focusedAtClick?.matches?.("input,textarea"));
    }
    const values = automatic
      ? typed
      : Array.from(
          p.doc.querySelectorAll('input:not([type="submit"])'),
          (node) => node.value,
        );
    assert.deepEqual(
      values,
      count === 1
        ? [account.accountEmail]
        : [account.accountEmail, account.accountPassword],
    );
    assert(
      !attempts.some(([action]) =>
        ["registered", "submitted"].includes(action),
      ),
    );
    if (site === "icims") assert.deepEqual(attempts, [["begin", "identify"]]);
    else if (site === "eightfold") assert.deepEqual(attempts, []);
    else assert.equal((await backend.read()).flow.login, automatic);
  });
}

test("Dayforce's shadow sign-in button respects validation on its containing form", async (t) => {
  const [site, url, html] = cases.find(([id]) => id === "dayforce");
  const p = await adapterPage(t, { site, url, html });
  const button = accountButton(p.doc, "Sign In");
  button.onclick = () => assert.fail("invalid form cannot be submitted");
  p.doc.getElementById("email").pattern = "[0-9]+";
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.sender.url = url;
  await backend.act("submitted", { mode: "default" });
  p.w.chrome.runtime.sendMessage = async (message) => ({
    data: await backend.act(message.action, message),
  });
  const lifecycle = new p.w.AbortController();
  p.w.addEventListener("pagehide", () => lifecycle.abort());
  p.w.jobsBindLifecycle(lifecycle.signal);
  await p.w.dayforceRunApplication({
    ctx: { signal: lifecycle.signal },
    accountSettings: account,
    autofillSettings: { autoClickNextPage: true },
    setMessage: (phase) => p.phases.push(phase),
    getProfile: () => assert.fail("sign-in does not load a Profile"),
  });
  assert(await until(() => p.phases.includes("sign-in-yours")));
  assert.equal((await backend.read()).flow.login, false);
});

for (const [site, url, html, automatic = false] of [
  [
    "tiktok",
    "https://lifeattiktok.com/create-account",
    '<form><input id="email"><input id="password" type="password"><button>Create</button></form>',
  ],
  [
    "successfactors",
    "https://career5.successfactors.eu/register?company=Fixture",
    '<form><input id="fbclc_userName"><input id="fbclc_emailConf"><input type="password" id="fbclc_pwd"><input type="password" id="fbclc_pwdConf"><button id="fbclc_createAccountButton">Create Account</button></form>',
    true,
  ],
  [
    "dayforce",
    "https://dfid.dayforcehcm.com/globalidentity/account/register",
    '<form id="registrationForm"><input id="firstName"><input id="lastName"><input id="emailAddress"><input id="confirmEmailAddress"><input id="password" type="password"><input id="confirmPassword" type="password"><input id="terms" type="checkbox" required><input type="submit" hidden><evr-button type="submit"></evr-button></form>',
  ],
  [
    "ultipro",
    "https://example.ultipro.com/register",
    '<form id="register_form"><input id="FirstName"><input id="FamilyName"><input id="Email"><input id="Password" type="password"><input id="ConfirmPassword" type="password"><input id="PhoneNumber"><button>Create Account</button></form>',
  ],
]) {
  test(`${site}: registration advances only a declared creation control`, async (t) => {
    const p = await adapterPage(t, { site, url, html });
    const controller = new p.w.AbortController();
    p.w.addEventListener("pagehide", () => controller.abort());
    p.w.jobsBindLifecycle(controller.signal);
    const ctx = {
      signal: controller.signal,
      get isInvalid() {
        return controller.signal.aborted;
      },
      onInvalidated: (fn) => controller.signal.addEventListener("abort", fn),
    };
    let clicks = 0;
    const button = accountButton(p.doc, "Next");
    button.onclick = (event) => {
      event.preventDefault();
      clicks++;
    };
    const backend = memoryFixture();
    backend.current.email = account.accountEmail;
    backend.sender.url = url;
    let capturedClick;
    if (site === "dayforce") {
      p.w.JobsOperator.update({
        mode: "person",
        epoch: backend.current.actor.epoch,
      });
      const add = p.doc.addEventListener.bind(p.doc);
      p.doc.addEventListener = (type, listener, options) => {
        if (type === "click" && options === true) capturedClick = listener;
        add(type, listener, options);
      };
    }
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.type, "jobs:sign-in-memory");
      assert(!JSON.stringify(message).includes(account.accountPassword));
      return {
        data: await backend.api.act(backend.sender, message.action, message),
      };
    };
    // TikTok's fixture has no control its route declares for registration.
    const expected =
      site === "dayforce"
        ? "review-registration-terms"
        : automatic
          ? "registration-attempted"
          : site === "tiktok"
            ? "registration-incomplete"
            : "create-account";
    const at = [];
    await withFixtureClock(p.w, async () => {
      await p.w[site + "RunApplication"]({
        ctx,
        accountSettings: account,
        autofillSettings: {
          autoStart: true,
          autoClickNextPage: true,
          autoSubmit: true,
        },
        setMessage: (phase) => {
          p.phases.push(phase);
          at.push(p.w.Date.now());
        },
        getProfile: async () => profile,
      });
      while (!p.phases.includes(expected))
        await new Promise((resolve) => p.w.setTimeout(resolve, 100));
    });
    assert.equal(clicks, automatic ? 1 : 0);
    if (automatic) {
      // The page shows nothing after the press: the status stays "registering"
      // for the whole wait, and only then reports that nothing came back.
      assert.deepEqual(p.phases.slice(-2), [
        "registering",
        "registration-attempted",
      ]);
      assert(at.at(-1) - at.at(-2) >= 30000);
    } else assert(!p.phases.includes("registering"));
    assert.equal(
      (await backend.read()).mode,
      automatic ? "default" : "unknown",
    );
    assert.equal(
      p.doc.querySelector('input[type="password"]').value,
      account.accountPassword,
    );
    if (site === "dayforce") {
      const terms = p.doc.getElementById("terms");
      assert.equal(terms.checked, false);
      terms.checked = true;
      const host = p.doc.querySelector("evr-button");
      capturedClick({
        isTrusted: true,
        target: host,
        composedPath: () => [button, host, host.parentElement, p.doc],
      });
      const memory = await backend.read();
      assert.equal(memory.mode, "default");
      assert.equal(memory.flow.register, false);
    }
  });
}

test("UKG waits for the hosted login response, then opens and submits registration once", async (t) => {
  const url = "https://signin-us.ultipro.com/u/login";
  const p = await adapterPage(t, {
    site: "ultipro",
    url,
    waitCap: Infinity,
    html: `<form><input id="username" name="username" type="text" autocomplete="email" required>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <p id="error-element-password" hidden>电子邮件或密码无效</p>
      <button type="button">显示密码</button>
      <button name="action" type="submit">登录</button></form>
      <a id="register" href="/u/signup?state=fixture">注册</a>
      <form><button type="submit">使用 Google 继续</button></form>`,
  });
  const lifecycle = new p.w.AbortController();
  p.w.addEventListener("pagehide", () => lifecycle.abort());
  p.w.jobsBindLifecycle(lifecycle.signal);
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.current.accountSource =
    "https://recruiting2.ultipro.com/fixture/JobBoard/11111111-aaaa-bbbb-cccc-123456789abc/OpportunityDetail?opportunityId=22222222-aaaa-bbbb-cccc-123456789abc";
  backend.sender.url = url;
  p.w.JobsOperator.update({
    mode: "person",
    epoch: backend.current.actor.epoch,
  });
  const clicks = [];
  for (const control of p.doc.querySelectorAll("button,a"))
    control.onclick = (event) => {
      event.preventDefault();
      clicks.push(control.textContent);
    };
  const signup = p.doc.getElementById("register");
  const reject = () => {
    assert.deepEqual(clicks, ["登录"]);
    assert.equal(p.phases.at(-1), "signing-in");
    p.doc.getElementById("username").setAttribute("aria-invalid", "true");
    const password = p.doc.getElementById("password");
    password.setAttribute("aria-invalid", "true");
    password.setAttribute("aria-describedby", "error-element-password");
    p.doc.getElementById("error-element-password").hidden = false;
  };
  p.doc.querySelector('button[name="action"]').onclick = (event) => {
    event.preventDefault();
    clicks.push("登录");
    event.target.disabled = true;
    p.w.setTimeout(reject, 1000);
  };
  signup.onclick = (event) => {
    event.preventDefault();
    clicks.push("注册");
    p.w.history.pushState({}, "", signup.getAttribute("href"));
    p.doc.body.innerHTML = `<form><input id="email" name="email" type="text" autocomplete="email" required>
      <input id="password" name="password" type="password" autocomplete="new-password" required>
      <button name="action" type="submit">Continue</button></form>`;
    p.doc.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      clicks.push("Continue");
    };
  };
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.type, "jobs:sign-in-memory");
    assert(!JSON.stringify(message).includes(account.accountPassword));
    return { data: await backend.act(message.action, message) };
  };
  const run = (autoNext = true) =>
    p.w.ultiproRunApplication({
      ctx: { signal: lifecycle.signal },
      accountSettings: { ...account, canReadLocal: true },
      autofillSettings: { autoClickNextPage: autoNext },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () => assert.fail("Hosted login does not load a Profile"),
    });
  await run(false);
  assert.equal(p.value("#username"), account.accountEmail);
  assert.equal(p.value("#password"), account.accountPassword);
  assert.deepEqual(clicks, []);
  await backend.act("submitted", { mode: "default" });
  await withFixtureClock(p.w, () => run(false));
  assert.equal(p.phases.at(-1), "ready-sign-in");
  assert.deepEqual(clicks, []);
  await withFixtureClock(p.w, run);
  assert.deepEqual(clicks, ["登录", "注册"]);
  assert(!p.phases.includes("sign-in-attempted"));
  backend.sender.url = p.w.location.href;
  backend.sender.documentId = "signup";
  await withFixtureClock(p.w, run);
  await withFixtureClock(p.w, run);
  assert.deepEqual(clicks, ["登录", "注册", "Continue"]);
  assert.deepEqual(p.phases.slice(-2), [
    "registering",
    "registration-attempted",
  ]);
  const { flow, mode } = await backend.read();
  assert.equal(flow.login, true);
  assert.equal(flow.overridden, false);
  assert.equal(flow.register, true);
  assert.equal(mode, "default");
});

test("UKG hosted signup fills only a bound document and never replays registration", async (t) => {
  const url = "https://signin-us.ultipro.com/u/signup";
  const p = await adapterPage(t, {
    site: "ultipro",
    url,
    html: `<form><input id="email" name="email" type="text" autocomplete="email" required>
      <input id="password" name="password" type="password" autocomplete="new-password" required>
      <button name="action" type="submit">Continue</button></form>`,
  });
  const lifecycle = new p.w.AbortController();
  p.w.jobsBindLifecycle(lifecycle.signal);
  p.w.addEventListener("pagehide", () => lifecycle.abort());
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.current.accountSource =
    "https://recruiting2.ultipro.com/fixture/JobBoard/11111111-aaaa-bbbb-cccc-123456789abc/OpportunityDetail?opportunityId=22222222-aaaa-bbbb-cccc-123456789abc";
  backend.sender.url = url;
  let calls = 0;
  let clicks = 0;
  p.doc.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    clicks++;
  };
  p.w.chrome.runtime.sendMessage = async (message) => {
    calls++;
    assert.equal(message.type, "jobs:sign-in-memory");
    assert(!JSON.stringify(message).includes(account.accountPassword));
    return {
      data: await backend.api.act(backend.sender, message.action, message),
    };
  };
  const run = (canReadLocal) =>
    p.w.ultiproRunApplication({
      ctx: { signal: lifecycle.signal },
      accountSettings: { ...account, canReadLocal },
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () =>
        assert.fail("Hosted signup does not need personal fields"),
    });
  await run(false);
  assert.equal(calls, 0);
  assert.equal(p.doc.querySelector("#email").value, "");
  await withFixtureClock(p.w, () => run(true));
  assert.equal(p.doc.querySelector("#email").value, account.accountEmail);
  assert.equal(clicks, 1);
  assert.deepEqual(p.phases.slice(-2), [
    "registering",
    "registration-attempted",
  ]);
  // The reloaded page shows its own answer: the status follows it at once.
  backend.sender.documentId = "reloaded";
  p.doc.querySelector("#email").setAttribute("aria-invalid", "true");
  await run(true);
  assert.equal(clicks, 1);
  assert.equal(p.phases.at(-1), "complete-required");
  assert.equal((await backend.read()).flow.register, true);
});

test("a password reset never presses Continue, and pausing during account fill stops the next field", async (t) => {
  const p = await adapterPage(t, {
    site: "tiktok",
    url: "https://lifeattiktok.com/reset-password",
    html: '<form><input id="email"><input id="password" type="password"><button>Continue</button></form>',
  });
  let clicks = 0;
  p.doc.querySelector("button").onclick = () => clicks++;
  const initial = new p.w.AbortController();
  p.w.addEventListener("pagehide", () => initial.abort());
  p.w.jobsBindLifecycle(initial.signal);
  await p.w.tiktokRunApplication({
    accountSettings: account,
    autofillSettings: { autoClickNextPage: true },
    setMessage: (phase) => p.phases.push(phase),
    ctx: { isInvalid: false },
    getProfile: () => assert.fail("reset does not fetch a Profile"),
  });
  assert(await until(() => p.phases.includes("reset-account")));
  assert.equal(clicks, 0);
  const controller = new p.w.AbortController();
  p.w.jobsBindLifecycle(controller.signal);
  p.doc.querySelector("#email").value = "";
  p.doc.querySelector("#password").value = "";
  p.doc
    .querySelector("#email")
    .addEventListener("input", () => controller.abort(), { once: true });
  await p.w.tiktokFillAccount(account);
  assert.equal(p.doc.querySelector("#password").value, "");
});

for (const {
  label,
  signedIn = false,
  registering = false,
  autoNext = true,
  changed = false,
  last = false,
  phase = "awaiting-transition",
  button = false,
} of [
  { label: "Submit Profile", registering: true },
  { label: "Update Profile", signedIn: true },
  { label: "Update Profile", button: true },
  { label: "Submit Profile", signedIn: true },
  {
    label: "Submit Profile",
    registering: true,
    autoNext: false,
    phase: "ready-next",
  },
  {
    label: "Update Profile",
    signedIn: true,
    autoNext: false,
    phase: "ready-next",
  },
  {
    label: "Update Profile",
    signedIn: true,
    changed: true,
    phase: "review-icims-profile-update",
  },
  {
    label: "Update Profile",
    signedIn: true,
    changed: "during-fill",
    phase: "blocked",
  },
  {
    label: "Submit Profile",
    registering: true,
    changed: true,
    phase: "review-icims-profile-registration",
  },
  {
    label: "Update Profile",
    signedIn: true,
    last: true,
    phase: "review-icims-profile-update",
  },
  { label: "Next", signedIn: true, phase: "review-icims-profile-update" },
  {
    label: "Submit Application",
    signedIn: true,
    phase: "review-icims-profile-update",
  },
]) {
  test(`iCIMS candidate ${label} (${last ? "last step" : signedIn ? "signed in" : "no logout link"}) → ${phase}`, async (t) => {
    const login = registering ? "" : "existing@example.test";
    const saved = registering ? "" : "site-placeholder";
    const p = await adapterPage(t, {
      site: "icims",
      url: "https://example.icims.com/jobs/123/engineer/candidate?mode=apply&in_iframe=1",
      html: `
        ${signedIn ? '<a href="/jobs/logout?logout=1">Log Out</a>' : ""}
        <ol><li>Step 1 of ${last ? 1 : 4}. Candidate Profile(Current Step)</li></ol>
        <div class="iCIMS_CandidatePage"><form>
          <h2>Create a login</h2>
          <label>Login <input id="PersonProfileFields.Login" value="${login}" required></label>
          <label>Password <input id="PersonProfileFields.Password" type="password" value="${saved}" required></label>
          <label>Password (Re-enter) <input id="PersonProfileFields.Password_Confirm" type="password" value="${saved}" required></label>
          <label>First Name <input id="PersonProfileFields.FirstName" required></label>
          <input class="Primary" type="submit" value="Finish Later">
          ${button ? `<button type="submit">${label}</button>` : `<input class="Primary" type="submit" value="${label}">`}
        </form></div>`,
    });
    const form = p.doc.querySelector("form");
    const field = (name) => p.doc.getElementById("PersonProfileFields." + name);
    if (changed) {
      const change = () => {
        field("Password_Confirm").value = "already-present-in-form";
      };
      if (changed === "during-fill")
        field("FirstName").addEventListener("input", change, { once: true });
      else change();
    }
    const presses = [];
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      presses.push([
        event.submitter.value || event.submitter.textContent,
        field("FirstName").value,
      ]);
    });
    p.w.pageFacts = { ...p.w.pageFacts, root: () => form };
    const controller = new p.w.AbortController();
    p.w.addEventListener("pagehide", () => controller.abort());
    p.w.jobsBindLifecycle(controller.signal);
    await p.w.icimsRunApplication(
      p.w.JobsAutomatic.observe({
        accountSettings: account,
        autofillSettings: {
          autoClickNextPage: autoNext,
          autoSubmit: !autoNext,
        },
        ctx: { isInvalid: false },
        setMessage: (phase) => p.phases.push(phase),
        getProfile: async () => profile,
      }),
    );
    assert(
      await until(() =>
        p.notes.some(({ type }) => type === "auto_step_finished"),
      ),
      p.phases.join(", "),
    );
    if (changed === "during-fill")
      assert(!p.phases.includes("awaiting-transition"));
    else assert(p.phases.includes(phase), p.phases.join(", "));
    assert.equal(field("FirstName").value, profile.nameData.firstName);
    assert.equal(
      field("Login").value,
      registering ? account.accountEmail : login,
    );
    assert.equal(
      field("Password").value,
      registering ? account.accountPassword : saved,
    );
    assert.equal(
      field("Password_Confirm").value,
      changed ? "already-present-in-form" : field("Password").value,
    );
    assert.deepEqual(
      presses,
      phase === "awaiting-transition"
        ? [[label, profile.nameData.firstName]]
        : [],
    );
    assert.equal(p.requests.length, 0);
  });
}

test("re-rendering a login form cannot grant success or another automatic press", async (t) => {
  const form =
    '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><div data-automation-id="click_filter" role="button" aria-label="Sign In">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true" tabindex="-2">Sign In</button></form>';
  const p = await adapterPage(t, {
    site: "workday",
    url: "https://example.wd5.myworkdayjobs.com/en-US/careers/login",
    html: "<main>" + form + "</main>",
  });
  const controller = new p.w.AbortController();
  p.w.addEventListener("pagehide", () => controller.abort());
  p.w.jobsBindLifecycle(controller.signal);
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
    onInvalidated: (fn) => controller.signal.addEventListener("abort", fn),
  };
  let clicks = 0,
    attempted = false;
  const actions = [];
  // The site unmounts the form while it checks the password, then shows it
  // again (new nodes, same address) with its error.
  const press = (event) => {
    event.preventDefault();
    clicks++;
    p.doc.querySelector("form").remove();
    setTimeout(() => {
      p.doc.querySelector("main").innerHTML = form;
      p.doc.querySelector('[data-automation-id="click_filter"]').onclick =
        press;
    }, 50);
  };
  p.doc.querySelector('[data-automation-id="click_filter"]').onclick = press;
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.sender.url = p.w.location.href;
  await backend.act("submitted", { mode: "default" });
  p.w.chrome.runtime.sendMessage = async (message) => {
    actions.push(message.action);
    const data = await backend.api.act(backend.sender, message.action, message);
    attempted = (await backend.read()).flow.login;
    return { data };
  };
  await p.w.workdayRunApplication({
    ctx,
    accountSettings: account,
    autofillSettings: { autoClickNextPage: true },
    setMessage: (phase) => p.phases.push(phase),
    getProfile: () => assert.fail("sign-in must not fetch a Profile"),
  });
  assert(await until(() => clicks === 1));
  assert(await until(() => p.phases.includes("signing-in")));
  assert.equal(clicks, 1);
  assert.equal(actions.includes("succeeded"), false);
  assert.equal(attempted, true, "the unaccepted attempt stays recorded");
  // End the page session before the window closes.
  controller.abort();
  await delay(50);
});

test("a pressed login the page never answers stays signing in for the whole wait", async (t) => {
  const [site, url, html] = cases.find(([id]) => id === "workday");
  const p = await adapterPage(t, { site, url, html });
  const controller = new p.w.AbortController();
  p.w.addEventListener("pagehide", () => controller.abort());
  p.w.jobsBindLifecycle(controller.signal);
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
    onInvalidated: (fn) => controller.signal.addEventListener("abort", fn),
  };
  let clicks = 0;
  accountButton(p.doc, "Sign In").onclick = (event) => {
    event.preventDefault();
    clicks++;
  };
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.sender.url = url;
  await backend.act("submitted", { mode: "default" });
  p.w.chrome.runtime.sendMessage = async (message) => ({
    data: await backend.api.act(backend.sender, message.action, message),
  });
  const at = [];
  await withFixtureClock(p.w, async () => {
    await p.w.workdayRunApplication({
      ctx,
      accountSettings: account,
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => {
        p.phases.push(phase);
        at.push(p.w.Date.now());
      },
      getProfile: () => assert.fail("sign-in must not fetch a Profile"),
    });
    while (!p.phases.includes("sign-in-attempted"))
      await new Promise((resolve) => p.w.setTimeout(resolve, 100));
  });
  assert.equal(clicks, 1);
  assert.deepEqual(p.phases.slice(-2), ["signing-in", "sign-in-attempted"]);
  assert(at.at(-1) - at.at(-2) >= 30000);
  controller.abort();
});

test("Avature chooser crosses worker authorization and opens registration once without writing a login", async (t) => {
  const p = await adapterPage(t, {
    site: "avature",
    url: folderMethods,
    html:
      folderLogin.replace("folderId=123", "folderId=123&amp;ste_sid=fixture") +
      '<button id="methodButton--file">Upload file</button>',
  });
  const { w, doc } = p;
  const { local, session } = memoryFixture();
  const sender = {
    id: "jobs",
    tab: {
      id: 7,
      url: folderMethods.replace("ApplicationMethods?folderId=", "JobDetail/"),
    },
    url: folderMethods + "&ste_sid=fixture",
    origin: new URL(folderMethods).origin,
    frameId: 0,
    documentId: "document",
    documentLifecycle: "active",
  };
  let live = { url: folderMethods, active: true };
  const bound = { id: "fixture", profile };
  Object.assign(w, {
    canReadAccount,
    createSignInMemory,
    JobsTabProfiles: { ensure: async () => bound, selected: async () => bound },
    applicationRun: async () => ({ state: "started", id: "application" }),
    readOperator: async () => ({ mode: "person", epoch: "fixture" }),
  });
  w.chrome.storage = { local, session };
  w.chrome.tabs = {
    get: async (id) => ({ id, url: folderMethods }),
    sendMessage: async (id, message, target) => {
      assert.equal(id, 7);
      assert.equal(message.type, "jobs:document-check");
      assert.equal(target.documentId, sender.documentId);
      return live;
    },
  };
  Object.assign(w.chrome.runtime, {
    id: "jobs",
    onConnect: { addListener() {} },
    onMessage: { addListener() {} },
    sendMessage: async (message) => ({ data: await w.handle(message, sender) }),
  });
  w.eval(await readTestModule("source/sign-in-memory-background.js"));
  w.eval(await readTestModule("source/background-api.js"));
  const config = () => w.handle({ type: "getAutofillConfig" }, sender);
  const { accountSettings } = await config();
  assert.equal(accountSettings.canReadLocal, true);
  sender.tab.url = folderMethods;
  const clicked = [];
  doc.addEventListener("click", (event) => {
    event.preventDefault();
    clicked.push(event.target.id);
    if (event.target.href) w.history.pushState({}, "", event.target.href);
  });
  const run = () =>
    w.avatureRunApplication({
      accountSettings,
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () => assert.fail("no profile wizard yet"),
    });
  await run();
  assert.equal(w.location.pathname, "/en_US/externaljobs/Register");
  assert.equal(new URL(w.location.href).searchParams.get("ste_sid"), "fixture");
  w.history.replaceState({}, "", folderMethods);
  await run();
  assert.deepEqual(clicked, ["methodButton--later"]);
  assert([...doc.querySelectorAll("input")].every((node) => !node.value));
  live = { url: folderMethods.replace("123", "456"), active: true };
  await assert.rejects(run(), /document changed/);
  live = { url: folderMethods, active: false };
  await assert.rejects(run(), /document inactive/);
  assert.equal(clicked.length, 1);
});

test("Avature unknown account uses only the same folder's Self-complete option with automatic Next", async (t) => {
  for (const [next, folder, expected, personal] of [
    [false, "123", 0],
    [true, "456", 0],
    [true, "123", 1],
    [true, "123", 0, "prefilled"],
    [true, "123", 0, "own"],
    [true, "123", 0, "changed"],
  ]) {
    const p = await adapterPage(t, {
      site: "avature",
      url: folderMethods,
      html: folderLogin.replace("folderId=123", "folderId=" + folder),
    });
    const backend = memoryFixture();
    backend.current.email = account.accountEmail;
    backend.sender.url = folderMethods;
    const login = p.doc.querySelector("#username");
    if (personal === "prefilled") login.value = "personal@example.test";
    if (personal === "own") await backend.act("submitted", { mode: "own" });
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.type, "jobs:sign-in-memory");
      assert(!JSON.stringify(message).includes(account.accountPassword));
      if (personal === "changed" && message.action === "claim")
        login.value = "personal@example.test";
      return { data: await backend.act(message.action, message) };
    };
    let clicks = 0;
    p.doc.querySelector("button").onclick = () =>
      assert.fail("unknown account cannot log in");
    p.doc.querySelector("a").onclick = (e) => {
      e.preventDefault();
      clicks++;
      p.w.history.pushState({}, "", e.target.href);
    };
    await p.w.avatureRunApplication({
      accountSettings: account,
      autofillSettings: { autoClickNextPage: next },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () => assert.fail("chooser must not start the form"),
    });
    assert.equal(clicks, expected);
    if (personal === "prefilled" || personal === "changed")
      assert.equal(login.value, "personal@example.test");
    else if (next)
      assert([...p.doc.querySelectorAll("input")].every((node) => !node.value));
    assert.equal(
      (await backend.read()).flow.signup,
      !!expected || personal === "changed",
    );
  }
});

test("Avature registration fills both local passwords and leaves the mixed profile step for review", async (t) => {
  const url = folderMethods.replace("ApplicationMethods", "Register");
  const p = await adapterPage(t, {
    site: "avature",
    url,
    html: `<form class="tpt_wizard">
    <div class="fieldSpec"><label class="WizardFieldLabel">Email</label><input class="WizardFieldInput" type="email" autocomplete="email"></div>
    <input type="password" autocomplete="new-password"><input type="password" autocomplete="new-password">
    <input type="password" autocomplete="new-password" hidden>
    <button name="save" type="submit" class="saveButton">Continue &gt;</button></form>`,
  });
  const backend = memoryFixture();
  backend.current.email = account.accountEmail;
  backend.sender.url = url;
  const send = p.w.chrome.runtime.sendMessage;
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert(!JSON.stringify(message).includes(account.accountPassword));
    return message.type === "jobs:sign-in-memory"
      ? { data: await backend.act(message.action, message) }
      : send(message);
  };
  let clicks = 0;
  p.doc.querySelector("button").onclick = (e) => {
    e.preventDefault();
    clicks++;
  };
  await p.w.avatureRunApplication({
    accountSettings: account,
    autofillSettings: { autoClickNextPage: true, autoSubmit: true },
    setMessage: (phase) => p.phases.push(phase),
    getProfile: async () => profile,
  });
  assert.deepEqual(
    [...p.doc.querySelectorAll("input")].map((node) => node.value),
    [
      account.accountEmail,
      account.accountPassword,
      account.accountPassword,
      "",
    ],
  );
  assert.equal(clicks, 0);
  assert.equal((await backend.read()).mode, "unknown");
});
