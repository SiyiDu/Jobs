import test from "node:test";
import assert from "node:assert/strict";
import {
  accountPage,
  registration,
  login,
  until,
} from "./helpers/account-flow.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";

const verify =
  "Verify your account before you sign in or request a verification email.";
const rejected =
  "You may have entered the wrong email address or password or your account might be locked.";
const help = `<p>Still can't sign in? Be sure to check your spam folder, your account may need verification</p>
  <button>Resend Account Verification</button>`;

for (const [message, phase] of [
  [verify, "account-verification"],
  [rejected, "sign-in-denied"],
]) {
  test(`Workday answers on the same login form: ${phase}`, async (t) => {
    const p = await accountPage(t, {
      html: '<div id="notice"> </div>' + help + login,
    });
    await p.backend.act("submitted", { mode: "default" });
    let clicks = 0;
    p.doc.addEventListener("click", (event) => {
      if (event.target !== p.select("click_filter")) return;
      event.preventDefault();
      clicks++;
      p.w.setTimeout(() => {
        p.doc.querySelector("#notice").firstChild.data = message;
      }, 50);
    });
    await withFixtureClock(p.w, async () => {
      await p.start();
      await new Promise((resolve) => p.w.setTimeout(resolve, 35000));
    });
    assert.equal(p.phases.at(-1), phase);
    assert.equal((await p.read()).flow.login, true);
    assert(!p.notes.some((entry) => entry.type === "auto_wait_expired"));
    assert.equal(clicks, 1);
    assert(!p.messages.some((m) => m.automatic === "signup"));
  });
}

test("Workday registration followed by an email notice keeps the login attempt unused", async (t) => {
  const p = await accountPage(t, { html: registration });
  p.select("click_filter").onclick = (event) => {
    event.preventDefault();
    p.show(`<div role="alert">${verify}</div>` + help + login);
  };
  await p.start();
  await until(() => p.phases.includes("account-verification"));
  assert.equal(p.select("password").value, "");
  assert.equal((await p.read()).flow.login, false);
  assert.equal((await p.read()).mode, "default");
  let logins = 0;
  p.select("click_filter").onclick = () => logins++;
  p.doc.querySelector('[role="alert"]').remove();
  await until(() => logins === 1);
});

test("a hidden warning and resend help do not block login; a late visible warning corrects a timeout", async (t) => {
  const p = await accountPage(t, {
    html: `<div hidden>${verify}</div>` + help + login,
  });
  await p.backend.act("submitted", { mode: "default" });
  await withFixtureClock(p.w, async () => {
    await p.start();
    await new Promise((resolve) => p.w.setTimeout(resolve, 35000));
  });
  assert.equal(p.phases.at(-1), "sign-in-attempted");
  p.doc.querySelector("[hidden]").hidden = false;
  await until(() => p.phases.at(-1) === "account-verification");
});
