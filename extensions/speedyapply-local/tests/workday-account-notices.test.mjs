import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  accountPage,
  login,
  registration,
  until,
} from "./helpers/account-flow.mjs";

const verify =
  "Verify your account before you sign in or request a verification email.";
const rejected =
  "You may have entered the wrong email address or password or your account might be locked.";

test("Workday checks plain signup consent mentioning password before registering once", async (t) => {
  const p = await accountPage(t, {
    html: registration.replace(
      "</form>",
      '<label><input type="checkbox" data-automation-id="createAccountCheckbox" aria-checked="false">I consent to give information and creation of the account with my email and password.</label></form>',
    ),
  });
  t.after(() => p.controller.abort());
  const requests = [];
  p.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:account-consents") return p.send(message);
    const [field] = message.fields;
    requests.push(field);
    const answer = confirmedAnswer(field, {
      fieldId: field.fieldId,
      value: true,
      source: "ai",
    });
    return { data: { answers: [answer] } };
  };
  const presses = [];
  p.select("click_filter").onclick = () => {
    presses.push(p.select("createAccountCheckbox").checked);
    p.show("<p>Check your email</p>");
  };
  await p.start();
  await until(() => p.messages.some((m) => m.action === "pressed"));
  assert.deepEqual(presses, [true]);
  assert.equal(requests.length, 1);
  assert.match(requests[0].question, /email and password/);
});

test("Workday waits when a separate commitment is unresolved", async (t) => {
  const p = await accountPage(t, {
    html: registration.replace(
      "</form>",
      '<label><input type="checkbox" data-automation-id="createAccountCheckbox">I agree to create an account and pay a fee.</label></form>',
    ),
  });
  t.after(() => p.controller.abort());
  await p.start();
  const claimedRegistration = () =>
    p.messages.some((m) => m.action === "claim" && m.automatic === "register");
  await until(
    () => p.phases.includes("review-registration-terms") || claimedRegistration(),
  );
  assert(p.phases.includes("review-registration-terms"));
  assert.equal(claimedRegistration(), false);
  assert.equal(p.select("createAccountCheckbox").checked, false);
});

test("Workday resumes exactly once on the same Sign In and unchanged verification notice", async (t) => {
  const p = await accountPage(t, { html: '<p id="notice"></p>' + login });
  await p.backend.act("submitted", { mode: "default" });
  const warning = p.doc.querySelector("#notice");
  let presses = 0;
  p.select("click_filter").onclick = () => {
    if (++presses === 1) warning.textContent = verify;
  };
  await p.start();
  await until(() => p.phases.at(-1) === "account-verification");
  await until(() => p.messages.some((m) => m.action === "pressed"));
  p.w.dispatchEvent(new p.w.Event("jobs:account-recheck"));
  assert.equal(presses, 1);
  p.mailOpened();
  await until(() => presses === 2);
  assert.equal(warning.textContent, verify);
  p.mailOpened();
  warning.className = "repaint";
  await until(
    () => p.messages.filter((m) => m.action === "pressed").length === 2,
  );
  assert.equal(
    p.messages.filter((m) => m.action === "claim" && m.automatic === "login")
      .length,
    2,
  );
  assert.equal(presses, 2);
  assert((await p.read()).flow.loginAfterVerification);
  assert(
    !p.messages.some(
      (m) => m.automatic === "signup" || m.automatic === "register",
    ),
  );
  p.controller.abort();
});

for (const scenario of ["disabled", "own", "changed", "closed"]) {
  test("Workday activation leaves login alone: " + scenario, async (t) => {
    const p = await accountPage(t, {
      html: '<p id="notice">' + verify + "</p>" + login,
      autoNext: scenario !== "disabled",
    });
    await p.backend.act("submitted", {
      mode: scenario === "own" ? "own" : "default",
    });
    let presses = 0;
    p.select("click_filter").onclick = () => presses++;
    await p.start();
    await until(() => p.phases.at(-1) === "account-verification");
    if (scenario === "changed")
      p.doc.querySelector("#notice").textContent = rejected;
    if (scenario === "closed") p.controller.abort();
    p.mailOpened();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(presses, 0);
    assert.equal(p.select("password").value, "");
    assert(!p.messages.some((m) => m.action === "claim"));
    p.controller.abort();
  });
}
