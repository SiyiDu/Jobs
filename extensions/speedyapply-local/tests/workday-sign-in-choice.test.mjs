import { account } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  accountPage,
  chooser,
  login,
  registration,
  until,
} from "./helpers/account-flow.mjs";
import { profile } from "./helpers/adapter-run.mjs";

const loginOnly = login.replace(
  '<button data-automation-id="createAccountLink">Create Account</button>',
  "",
);
const socialOnly = chooser.replace(
  /<button data-automation-id="SignInWithEmailButton">.*?<\/button>/,
  "",
);

for (const configured of [true, false])
  test(`chooser waits without automation or default credentials (${configured})`, async (t) => {
    const p = await accountPage(t, {
      html: chooser,
      account: configured ? account : {},
      autoNext: !configured,
    });
    let clicks = 0;
    p.doc.addEventListener("click", (e) => {
      if (e.target.matches("button")) clicks++;
    });
    await p.start();
    await until(() => p.phases.at(-1) === "choose-sign-in");
    assert.equal(clicks, 0);
    p.select("SignInWithEmailButton").onclick = () => p.show(loginOnly);
    p.humanClick("SignInWithEmailButton");
    await until(() => p.phases.at(-1) === "unknown-account");
    const s = await p.read();
    assert.equal(s.provider, "email");
    assert.equal(s.mode, "unknown");
    assert.equal(s.flow.overridden, false);
    assert.equal(clicks, 1);
  });
test("remembered email opens once per application and a return/alternate choice never loops", async (t) => {
  const p = await accountPage(t, { html: chooser });
  await p.backend.act("provider", { provider: "email" });
  let entries = 0;
  p.select("SignInWithEmailButton").onclick = () => {
    entries++;
    p.show(loginOnly);
  };
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  assert.equal(entries, 1);
  p.show(chooser);
  await until(() => p.phases.at(-1) === "choose-sign-in");
  p.humanClick("GoogleSignInButton");
  assert.equal((await p.read()).provider, "google");
  assert.equal((await p.read()).flow.overridden, true);
  p.humanClick("SignInWithEmailButton");
  assert.equal((await p.read()).provider, "email");
  p.show(loginOnly);
  await until(() => p.phases.at(-1) === "unknown-account");
  assert.equal(entries, 1);
  const refreshed = await accountPage(t, { html: chooser, backend: p.backend });
  let refreshClicks = 0;
  refreshed.select("SignInWithEmailButton").onclick = () => refreshClicks++;
  await refreshed.start();
  await until(() => refreshed.phases.at(-1) === "choose-sign-in");
  assert.equal(refreshClicks, 0);
  const next = await accountPage(t, {
    html: chooser,
    backend: p.backend,
    applicationId: "next",
  });
  let nextClicks = 0;
  next.select("SignInWithEmailButton").onclick = () => {
    nextClicks++;
    next.show(loginOnly);
  };
  await next.start();
  await until(() => next.phases.at(-1) === "unknown-account");
  assert.equal(nextClicks, 1);
});
for (const provider of ["google", "linkedin"])
  test(`${provider} is remembered as a hint only; cancellation then email becomes the next preference`, async (t) => {
    const p = await accountPage(t, { html: chooser, autoNext: false });
    await p.start();
    await until(() => p.phases.at(-1) === "choose-sign-in");
    p.humanClick(
      provider === "google" ? "GoogleSignInButton" : "LinkedInSignInButton",
    );
    assert.equal((await p.read()).provider, provider);
    const next = await accountPage(t, {
      html: chooser,
      backend: p.backend,
      applicationId: "next",
    });
    let clicks = 0;
    next.doc.addEventListener("click", () => clicks++);
    await next.start();
    await until(() => next.phases.at(-1) === "choose-" + provider);
    assert.equal(clicks, 0);
    next.humanClick("SignInWithEmailButton");
    assert.equal((await next.read()).provider, "email");
    assert.equal((await next.read()).flow.overridden, false);
  });
test("remembered missing email button waits without consuming a quota or substituting Google", async (t) => {
  const p = await accountPage(t, {
    html: socialOnly,
  });
  await p.backend.act("provider", { provider: "email" });
  let clicks = 0;
  p.doc.addEventListener("click", () => clicks++);
  await p.start();
  await until(() => p.phases.at(-1) === "choose-sign-in");
  assert.equal(clicks, 0);
  assert.equal((await p.read()).flow.entry, false);
});
test("known default about to sign in: explicit registration choice wins through subsequent renders", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "default" });
  let release;
  p.w.chrome.runtime.sendMessage = async (m) => {
    const response = await p.send(m);
    if (m.action === "read" && m.kind === "sign-in")
      return new Promise((resolve) => (release = () => resolve(response)));
    return response;
  };
  await p.start();
  await until(() => !!release);
  p.select("createAccountLink").onclick = (e) => {
    e.preventDefault();
    p.show(registration);
  };
  p.humanClick("createAccountLink");
  release();
  await until(() => p.phases.at(-1) === "create-account");
  assert.equal((await p.read()).flow.overridden, true);
  assert.equal((await p.read()).flow.login, false);
  assert.equal((await p.read()).flow.switched, false);
  p.show(registration);
  await until(
    () => p.select("verifyPassword").value === account.accountPassword,
  );
  assert.equal((await p.read()).flow.switched, false);
});
test("known default switches from registration once, then a password edit wins before the pending login", async (t) => {
  const p = await accountPage(t, { html: registration });
  await p.backend.act("submitted", { mode: "default" });
  let switches = 0,
    release;
  p.select("signInLink").onclick = (e) => {
    e.preventDefault();
    switches++;
    p.show(login);
  };
  p.w.chrome.runtime.sendMessage = async (m) => {
    const r = await p.send(m);
    if (m.action === "claim" && m.automatic === "login")
      return new Promise((resolve) => (release = () => resolve(r)));
    return r;
  };
  await p.start();
  await until(() => !!release);
  assert.equal(switches, 1);
  p.select("password").value = "different-password";
  p.fire("input", p.select("password"));
  release();
  p.humanClick("click_filter");
  assert.equal((await p.read()).mode, "own");
  assert.equal((await p.read()).flow.overridden, true);
  const next = await accountPage(t, {
    html: registration,
    backend: p.backend,
    applicationId: "next",
  });
  next.select("signInLink").onclick = (e) => {
    e.preventDefault();
    next.show(login);
  };
  await next.start();
  await until(() => next.phases.at(-1) === "own-credentials");
  assert.equal(next.select("email").value, "");
  assert.equal(next.select("password").value, "");
});
test("automatic login remaining on its form, refresh and later expiry never regrant a login", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "default" });
  let clicks = 0;
  p.select("click_filter").onclick = () => clicks++;
  await p.start();
  await until(() => p.phases.at(-1) === "signing-in");
  assert.equal(clicks, 1);
  p.show("<main>Candidate Home</main>");
  await delay(20);
  p.show(login);
  await until(() => p.select("password").value === account.accountPassword);
  assert.equal((await p.read()).flow.login, true);
  const refreshed = await accountPage(t, { backend: p.backend });
  refreshed.select("click_filter").onclick = () => clicks++;
  await refreshed.start();
  await until(() => refreshed.phases.at(-1) === "signing-in");
  assert.equal(clicks, 1);
  assert(
    !p.messages.some((m) =>
      ["registered", "credit", "succeeded"].includes(m.action),
    ),
  );
});
for (const delayed of ["read", "claim"])
  test(`returning to chooser retires a delayed ${delayed}; pause stops the chooser watcher`, async (t) => {
    const p = await accountPage(t);
    await p.backend.act("submitted", { mode: "default" });
    let release,
      clicks = 0;
    p.w.chrome.runtime.sendMessage = async (m) => {
      const r = await p.send(m);
      if (m.action === delayed && m.kind !== "choose-sign-in" && !release)
        return new Promise((resolve) => (release = () => resolve(r)));
      return r;
    };
    p.doc.addEventListener("click", (e) => {
      if (e.target.matches('[data-automation-id="click_filter"]')) clicks++;
    });
    await p.start();
    await until(() => !!release);
    p.show(socialOnly);
    await until(() => p.phases.at(-1) === "choose-sign-in");
    release();
    await delay(30);
    assert.equal(clicks, 0);
    p.controller.abort();
    const count = p.messages.length;
    p.show(login);
    await delay(30);
    assert.equal(p.messages.length, count);
  });
test("hidden provider buttons do not mask email login; application filling resumes after chooser", async (t) => {
  const p = await accountPage(t, {
    html: `<div hidden>${chooser}</div>${loginOnly}`,
  });
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  assert(!p.phases.includes("choose-sign-in"));
  let profiles = 0,
    runs = 0;
  const next = await accountPage(t, {
    html: chooser,
    autoNext: false,
    getProfile: async () => {
      profiles++;
      return profile;
    },
  });
  next.w.JobsAutomatic = {
    ...next.w.JobsAutomatic,
    advance: async () => runs++,
  };
  await next.start();
  await until(() => next.phases.at(-1) === "choose-sign-in");
  next.show('<form data-automation-id="applyFlowMyInfoPage"></form>');
  await until(() => runs === 1);
  assert.equal(profiles, 1);
});

for (const [mode, autoNext] of [
  ["default", false],
  ["own", false],
  ["own", true],
])
  test(`manual registration wins for remembered ${mode} with auto-next ${autoNext}`, async (t) => {
    const p = await accountPage(t, { autoNext });
    await p.backend.act("submitted", { mode });
    let bounces = 0;
    p.doc.addEventListener("click", (event) => {
      if (event.target === p.select("signInLink")) {
        event.preventDefault();
        bounces++;
        p.show(chooser);
      }
    });
    await p.start();
    await until(
      () =>
        p.phases.at(-1) ===
        (mode === "own" ? "own-credentials" : "ready-sign-in"),
    );
    p.select("createAccountLink").onclick = (event) => {
      event.preventDefault();
      p.show(registration);
    };
    p.humanClick("createAccountLink");
    await until(() =>
      ["create-account", "choose-sign-in"].includes(p.phases.at(-1)),
    );
    assert.equal(
      bounces,
      0,
      "manual Create Account must not be sent back to the provider chooser",
    );
    const state = await p.read();
    assert.equal(
      state.mode,
      mode,
      "switching forms does not teach an account mode",
    );
    assert.equal(state.flow.overridden, true);
    assert.equal(state.flow.switched, false);
    assert.equal(state.flow.login, false);
    p.show(registration);
    await until(
      () => p.select("verifyPassword")?.value === account.accountPassword,
    );
    assert.equal(bounces, 0, "re-rendering must preserve the person's choice");
    const refreshed = await accountPage(t, {
      html: registration,
      backend: p.backend,
      autoNext,
    });
    refreshed.select("signInLink").onclick = () => bounces++;
    await refreshed.start();
    await until(() => refreshed.phases.at(-1) === "create-account");
    assert.equal(bounces, 0, "refresh must preserve the person's choice");
  });
