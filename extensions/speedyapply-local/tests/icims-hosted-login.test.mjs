import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { account, memoryFixture } from "./helpers/account-memory.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { readTestModule } from "./helpers/module-source.mjs";

const login = "https://login.icims.com/u/login/password";
const enrollment = "https://login.icims.com/u/mfa-webauthn-platform-enrollment";
const routing = await readTestModule("source/content/routing.js");

async function passwordPage(
  t,
  {
    username = account.accountEmail,
    password = "",
    mode,
    changeAfterClaim,
  } = {},
) {
  const p = await adapterPage(t, {
    site: "icims",
    url: login + "?state=fixture",
    html: `<main class="_widget login"><form>
      <span class="ulp-authenticator-selector-text"></span>
      <input name="username" type="text" readonly hidden>
      <input name="password" id="password" type="password" required>
      <button type="button">Show password</button>
      <button type="submit" name="action" value="default" data-action-button-primary="true">登录</button>
    </form></main>`,
  });
  p.doc.querySelector("[readonly]").value = username;
  p.doc.querySelector(".ulp-authenticator-selector-text").textContent =
    username;
  p.doc.querySelector("#password").value = password;
  const backend = memoryFixture();
  backend.sender.url = p.w.location.href;
  if (mode) await backend.act("submitted", { mode });
  const presses = [];
  p.doc.addEventListener("submit", (event) => {
    event.preventDefault();
    presses.push(event.submitter?.value);
  });
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.type, "jobs:sign-in-memory");
    assert(!JSON.stringify(message).includes(account.accountPassword));
    const data = await backend.act(message.action, message);
    if (message.action === "claim" && data.ok) changeAfterClaim?.(p.doc);
    return { data };
  };
  p.w.jobsWaitForXPathNodes = (xpath) => {
    const node = p.w.jobsFindXPath(xpath);
    return node ? Promise.resolve([node]) : new Promise(() => {});
  };
  let task;
  const step = p.w.jobsAccountStep;
  p.w.jobsAccountStep = (options) => (task = step(options));
  // The fixture page never answers a press; the step's wait runs on the
  // window's own clock.
  const run = (autoNext = true) =>
    withFixtureClock(p.w, async () => {
      await p.w.icimsRunApplication({
        accountSettings: account,
        autofillSettings: { autoClickNextPage: autoNext },
        setMessage: (phase) => p.phases.push(phase),
        getProfile: () => assert.fail("password step needs no Profile answers"),
      });
      await task;
    });
  return { ...p, run, presses, backend };
}

test("iCIMS fills a blank password for the hidden matching email and signs in once only with automatic Next", async (t) => {
  const p = await passwordPage(t, {
    username: account.accountEmail.toUpperCase(),
  });
  await p.run(false);
  assert.equal(p.value("#password"), account.accountPassword);
  assert.deepEqual(p.presses, []);
  assert(p.phases.includes("ready-sign-in"));
  await p.run();
  await p.run();
  assert.deepEqual(p.presses, ["default"]);
  const state = await p.backend.read();
  assert.equal(state.flow.login, true);
  assert.equal(state.mode, "unknown");
});

test("iCIMS recognized password login also fills a blank password for the default account", async (t) => {
  const p = await passwordPage(t, { mode: "default" });
  p.doc.querySelector("[readonly]").hidden = false;
  await p.run();
  assert.deepEqual(p.presses, ["default"]);
  assert.equal(p.value("#password"), account.accountPassword);
});

for (const [reason, options] of [
  ["another identified email", { username: "other@example.test" }],
  ["a personal password", { password: "fixture-personal" }],
  ["a remembered personal account", { mode: "own" }],
]) {
  test(`iCIMS preserves ${reason} without attempting login`, async (t) => {
    const p = await passwordPage(t, options);
    await p.run();
    assert.deepEqual(p.presses, []);
    assert.equal(p.value("#password"), options.password || "");
    assert.equal((await p.backend.read()).flow.login, false);
  });
}

test("iCIMS rechecks the locked identity after the login claim", async (t) => {
  const p = await passwordPage(t, {
    changeAfterClaim: (doc) => {
      doc.querySelector("[readonly]").value = "changed@example.test";
    },
  });
  await p.run();
  assert.equal((await p.backend.read()).flow.login, true);
  assert.deepEqual(p.presses, []);
});

test("only the identified iCIMS password route allows an unknown-account login claim", async () => {
  for (const url of [
    "https://login.icims.com/u/login/password-reset-start",
    "https://example.icims.com/u/login/password",
    "https://login.icims.com.example.test/u/login/password",
  ]) {
    const backend = memoryFixture();
    backend.sender.url = url;
    assert.equal((await backend.claim("login")).ok, false);
  }
});

test("iCIMS optional device enrollment defers only this prompt, once, with automatic Next enabled", async (t) => {
  const p = await adapterPage(t, {
    url: enrollment + "?state=fixture",
    html: `<main><button>继续</button>
      <form><button type="submit" name="action" value="refuse-add-device">不在此设备上</button></form>
      <form><button type="submit" name="action" value="snooze-enrollment">稍后提醒我</button></form></main>`,
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "icims");
  assert.equal(
    p.w.jobsEntryStage(route.entry, enrollment + "-challenge"),
    null,
  );
  const clicks = [];
  p.doc.addEventListener("click", (event) => {
    event.preventDefault();
    clicks.push(event.target.value);
  });
  let claims = 0;
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.action, "continue-entry");
    return { data: { ok: ++claims === 1 } };
  };
  const run = (autoNext) =>
    p.w.jobsRunAdapter(route, {
      entering: true,
      ctx: { isInvalid: false },
      setMessage: (phase) => p.phases.push(phase),
      autofillSettings: { autoClickNextPage: autoNext },
    });
  await run(false);
  assert.equal(claims, 0);
  assert(p.phases.includes("device-enrollment"));
  const snooze = p.doc.querySelector('[value="snooze-enrollment"]');
  snooze.disabled = true;
  await run(true);
  assert.equal(claims, 0);
  snooze.disabled = false;
  await run(true);
  await run(true);
  assert.deepEqual(clicks, ["snooze-enrollment"]);
});
