import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { account, memoryFixture } from "./helpers/account-memory.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";

const login = "https://login.icims.com/u/login/password";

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
