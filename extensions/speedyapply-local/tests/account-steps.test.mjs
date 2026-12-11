import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { memoryFixture } from "./helpers/account-flow.mjs";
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
const cases = [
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

for (const { label, loggedIn, registering } of [
  { label: "Submit Profile", registering: true },
  { label: "Update Profile", loggedIn: true },
  { label: "Update Profile" },
  { label: "Next", loggedIn: true },
]) {
  test(`iCIMS candidate ${registering ? "registration" : "update"} keeps ${label} manual${loggedIn ? " when signed in" : ""}`, async (t) => {
    const p = await adapterPage(t, {
      site: "icims",
      url: "https://example.icims.com/jobs/123/engineer/candidate",
      html: `
        ${loggedIn ? '<a href="/jobs/logout?logout=1">Log Out</a>' : ""}
        <div class="iCIMS_CandidatePage"><form>
          <h2>Create a login</h2>
          <label>Login <input id="PersonProfileFields.Login" required></label>
          <label>Password <input id="PersonProfileFields.Password" type="password"></label>
          <label>Password (Re-enter) <input id="PersonProfileFields.Password_Confirm" type="password"></label>
          <label>First Name <input id="PersonProfileFields.FirstName" required></label>
          <input class="Primary" type="submit" value="${label}">
        </form></div>`,
    });
    const form = p.doc.querySelector("form");
    let presses = 0;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      presses++;
    });
    p.w.JobsPageSession = { root: () => form };
    const controller = new p.w.AbortController();
    p.w.addEventListener("pagehide", () => controller.abort());
    p.w.jobsBindLifecycle(controller.signal);
    const field = (name) => p.doc.getElementById("PersonProfileFields." + name);
    if (loggedIn) field("Login").value = "existing@example.test";
    if (loggedIn && label === "Update Profile")
      field("Password_Confirm").value = "already-present-in-form";
    await p.w.icimsRunApplication(
      p.w.JobsAutomatic.observe({
        accountSettings: account,
        autofillSettings: { autoClickNextPage: true, autoSubmit: true },
        ctx: { isInvalid: false },
        setMessage: (phase) => p.phases.push(phase),
        getProfile: async () => profile,
      }),
    );
    const phase = registering
      ? "review-icims-profile-registration"
      : "review-icims-profile-update";
    assert(await until(() => p.phases.includes(phase)), p.phases.join(", "));
    assert.equal(field("FirstName").value, profile.nameData.firstName);
    assert.equal(
      field("Login").value,
      registering
        ? account.accountEmail
        : loggedIn
          ? "existing@example.test"
          : "",
    );
    assert.equal(
      field("Password").value,
      registering ? account.accountPassword : "",
    );
    assert.equal(
      field("Password_Confirm").value,
      registering
        ? account.accountPassword
        : loggedIn && label === "Update Profile"
          ? "already-present-in-form"
          : "",
    );
    assert.equal(presses, 0);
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
