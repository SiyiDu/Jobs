import { account } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import {
  accountPage,
  chooser,
  login,
  registration,
  until,
} from "./helpers/account-flow.mjs";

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
  await until(() => p.phases.at(-1) === "idle");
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

test("choosing Email after the automatic entry stalls still allows one default login", async (t) => {
  const p = await accountPage(t, { html: chooser });
  await p.backend.act("submitted", { mode: "default" });
  await p.backend.act("provider", { provider: "email" });
  await p.start();
  await until(() => p.phases.includes("opening-email-login"));
  p.select("SignInWithEmailButton").onclick = () => p.show(login);
  p.humanClick("SignInWithEmailButton");
  await until(() =>
    p.phases.some((phase) => ["manual-account", "signing-in"].includes(phase)),
  );
  assert.equal(p.phases.at(-1), "signing-in");
  assert.equal((await p.read()).flow.entry, true);
  assert.equal(
    p.messages.filter((m) => m.action === "pressed" && m.automatic === "login")
      .length,
    1,
  );
});

test("Workday panel offers only current controls and remembers only explicit choices", async (t) => {
  let choice;
  const html =
    chooser + '<button data-automation-id="AppleSignInButton">Apple</button>';
  const p = await accountPage(t, { html, onChoice: (next) => (choice = next) });
  const clicks = [];
  p.doc.addEventListener("click", (event) =>
    clicks.push(event.target.textContent),
  );
  await p.start();
  await until(() => !!choice);
  assert.deepEqual(clicks, []);
  assert.deepEqual([...choice.methods].sort(), [
    "apple",
    "email",
    "google",
    "linkedin",
  ]);
  assert.equal(choice.select("unknown"), false);
  assert.equal(choice.select("email"), true);
  assert.equal((await p.read()).provider, "email");
  assert.equal(choice.select("google"), true);
  assert.equal((await p.read()).provider, "google");
  const google = await accountPage(t, {
    html,
    backend: p.backend,
    applicationId: "google",
  });
  await google.start();
  await until(() => google.phases.includes("choose-google"));
  assert.equal((await google.read()).flow.entry, false);
  const stale = choice;
  p.humanClick("AppleSignInButton");
  assert.equal((await p.read()).provider, "apple");
  assert.deepEqual(clicks, ["Email", "Google", "Apple"]);
  p.show(login);
  assert.equal(stale.select("google"), false);
  const next = await accountPage(t, {
    html,
    backend: p.backend,
    applicationId: "second",
  });
  await next.start();
  await until(() => next.phases.includes("choose-apple"));
  assert.equal((await next.read()).flow.entry, false);
});
