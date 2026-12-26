import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { memoryFixture } from "./helpers/account-memory.mjs";

import { withFixtureClock } from "./helpers/fixture-clock.mjs";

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

const folderMethods =
  "https://jobs.siemens.com/en_US/externaljobs/ApplicationMethods?folderId=123";
const folderLogin = `<form id="submitForm" class="form form--login"><input id="username" autocomplete="username" required><input id="password" type="password" autocomplete="current-password" required><button id="login" type="submit" name="login">Log in</button></form>
<a href="Register?folderId=123" class="uploadResumeTriggerLater" id="methodButton--later">Self-complete</a>`;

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
    jobsAdapterId: "tiktok",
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
  changed = false,
  phase = "awaiting-transition",
} of [
  { label: "Submit Profile", registering: true },
  {
    label: "Update Profile",
    signedIn: true,
    changed: true,
    phase: "blocked",
  },
  {
    label: "Submit Application",
    signedIn: true,
    phase: "review-icims-profile-update",
  },
]) {
  test(`iCIMS ${label} checks the action and protects existing account details`, async (t) => {
    const login = registering ? "" : "existing@example.test";
    const saved = registering ? "" : "site-placeholder";
    const p = await adapterPage(t, {
      site: "icims",
      url: "https://example.icims.com/jobs/123/engineer/candidate?mode=apply&in_iframe=1",
      html: `
        ${signedIn ? '<a href="/jobs/logout?logout=1">Log Out</a>' : ""}
        <ol><li>Step 1 of 4. Candidate Profile(Current Step)</li></ol>
        <div class="iCIMS_CandidatePage"><form>
          <h2>Create a login</h2>
          <label>Login <input id="PersonProfileFields.Login" value="${login}" required></label>
          <label>Password <input id="PersonProfileFields.Password" type="password" value="${saved}" required></label>
          <label>Password (Re-enter) <input id="PersonProfileFields.Password_Confirm" type="password" value="${saved}" required></label>
          <label>First Name <input id="PersonProfileFields.FirstName" required></label>
          <input class="Primary" type="submit" value="Finish Later">
          <input class="Primary" type="submit" value="${label}">
        </form></div>`,
    });
    const form = p.doc.querySelector("form");
    const field = (name) => p.doc.getElementById("PersonProfileFields." + name);
    if (changed) {
      const change = () => {
        field("Password_Confirm").value = "already-present-in-form";
      };
      field("FirstName").addEventListener("input", change, { once: true });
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
          autoClickNextPage: true,
          autoSubmit: false,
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
    if (changed) assert(!p.phases.includes("awaiting-transition"));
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

const workdayLogin = {
  site: "workday",
  url: "https://example.wd5.myworkdayjobs.com/en-US/careers/login",
  html: '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><div data-automation-id="click_filter" role="button" aria-label="Sign In">Sign In</div><button type="button" data-automation-id="signInSubmitButton" aria-hidden="true" tabindex="-2">Sign In</button></form>',
};
test("re-rendering a login form cannot grant success or another automatic press", async (t) => {
  const form = workdayLogin.html;
  const p = await adapterPage(t, {
    ...workdayLogin,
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

test("UltiPro waits for a visible application and reacquires it after Profile lookup", async (t) => {
  const p = await adapterPage(t, {
    site: "ultipro",
    url: "https://recruiting2.ultipro.com/fixture/JobBoard/123/OpportunityApply?opportunityId=456",
    html: '<div id="OpportunityApply" hidden><input id="City"></div>',
  });
  const lifecycle = new p.w.AbortController();
  let reads = 0;
  const original = p.doc.querySelector("div");
  await p.w.ultiproRunApplication({
    ctx: { signal: lifecycle.signal },
    accountSettings: account,
    autofillSettings: {},
    setMessage: (phase) => p.phases.push(phase),
    getProfile: async () => {
      reads++;
      original.outerHTML =
        '<div id="OpportunityApply" hidden><label for="City">城市</label><input id="City"></div>';
      return profile;
    },
  });
  await delay(20);
  assert.equal(reads, 0);
  original.hidden = false;
  assert(await until(() => reads));
  assert.equal(p.value("#City"), "");
  p.doc.querySelector("#OpportunityApply").hidden = false;
  assert(
    await until(() => p.value("#City") === profile.addressData.city),
    p.phases.join(),
  );
  assert.equal(reads, 1);
  lifecycle.abort();
});

test("UltiPro registration details use Profile and the visible consent, never application submit", async (t) => {
  const question = "勾选此框即表示我已阅读并同意 同意和隐私政策";
  const p = await adapterPage(t, {
    site: "ultipro",
    url: "https://recruiting2.ultipro.ca/fixture/AuthCode/Register",
    replies: [{ question, response: "Yes" }],
    html: `<input name="firstName"><form id="registrationDetailsForm">
      <ukg-field><ukg-label>名字</ukg-label><ukg-input><input required name="firstName"></ukg-input></ukg-field>
      <input required name="lastName"><input required type="tel" name="phoneNumber">
      <div><ukg-checkbox role="checkbox" aria-checked="false" data-automation="registrationDetails-privacy-checkbox"></ukg-checkbox>
      <div><span data-automation="quick-apply-terms-conditions">勾选此框即表示我已阅读并同意</span>
      <ukg-link data-automation="privacy-policy-link">同意和隐私政策*</ukg-link>
      <div data-automation="consent-modal">Policy body</div></div></div>
      <button type="submit">Create Account</button></form>`,
  });
  const box = p.doc.querySelector("ukg-checkbox");
  box.onclick = () => box.setAttribute("aria-checked", "true");
  let clicks = 0;
  p.doc.querySelector("button").onclick = () => clicks++;
  await p.w.ultiproRunApplication({
    ctx: { signal: new p.w.AbortController().signal },
    autofillSettings: { autoSubmit: true, autoClickNextPage: true },
    getProfile: async () => profile,
    setMessage: (phase) => p.phases.push(phase),
  });
  assert(
    await until(() => p.phases.includes("ready-register")),
    p.phases.join(),
  );
  const root = p.w.JobsPlatformConfig.root(p.doc, "ultipro");
  const rows = p.w.JobsControlFields.create(p.doc, () => root).scan();
  assert.equal(rows.length, 4);
  const consent = rows.find((row) => row.node === box).public;
  assert.equal(consent.required, true);
  assert.equal(consent.question.replace(/\s*\*$/, ""), question);
  assert.equal(p.value("body > input"), "");
  assert.equal(
    p.value('form input[name="firstName"]'),
    profile.nameData.firstName,
  );
  assert.equal(p.value('input[name="lastName"]'), profile.nameData.lastName);
  assert.equal(
    p.value('input[name="phoneNumber"]'),
    profile.contactData.phoneNumber,
  );
  assert.equal(box.getAttribute("aria-checked"), "true");
  assert.equal(clicks, 0);
});

test("SuccessFactors waits for a Profile and opens registration once after binding", async (t) => {
  const url = "https://career5.successfactors.eu/careers?company=Example";
  const href =
    "/career?company=Example&career_job_req_id=123&career_ns=job%5fapplication&login_ns=register";
  const p = await adapterPage(t, {
    site: "successfactors",
    url,
    html: `<form><input id="username"><input type="password" id="password">
      <button>Sign In</button></form><a href="${href}">Create an account</a>`,
  });
  const backend = memoryFixture();
  backend.sender.url = url;
  backend.current.email = account.accountEmail;
  backend.current.profileId = "";
  p.w.chrome.runtime.sendMessage = async (message) => ({
    data: await backend.act(message.action, message),
  });
  p.w.jobsWaitForXPathNodes = (path) =>
    path.includes("'username'")
      ? Promise.resolve([p.doc.querySelector("#username")])
      : new Promise(() => {});
  let clicks = 0;
  p.doc.querySelector("a").onclick = (event) => {
    event.preventDefault();
    clicks++;
    p.w.history.pushState({}, "", event.currentTarget.href);
  };
  const start = () =>
    p.w.successfactorsRunApplication({
      accountSettings: account,
      autofillSettings: { autoClickNextPage: true },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: () => assert.fail("navigation needs no personal fields"),
    });
  await start();
  await until(() => p.phases.length);
  assert.equal(p.phases.at(-1), "profile-unavailable");
  assert.equal(clicks, 0);
  assert.equal((await backend.read()).flow.signup, false);
  backend.current.profileId = "intern";
  p.phases.length = 0;
  await start();
  await until(() => clicks || p.phases.length);
  assert.equal(clicks, 1, p.phases.join(","));
  assert.equal(p.w.location.href, new URL(href, url).href);
  assert([...p.doc.querySelectorAll("input")].every((node) => !node.value));
  assert.equal((await backend.read()).flow.signup, true);
  assert.equal((await backend.claim("signup")).ok, false);
});
