import { account } from "./helpers/account-memory.mjs";
import test from "node:test";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import assert from "node:assert/strict";
import {
  accountPage,
  chooser,
  login,
  registration,
  until,
} from "./helpers/account-flow.mjs";

for (const [kind, html, action] of [
  ["sign-in", login, "login"],
  ["create-account", registration, "register"],
]) {
  test(`reloading after the ${kind} claim but before the click never reports a press or retries`, async (t) => {
    const p = await accountPage(t, { html });
    if (kind === "sign-in")
      await p.backend.act("submitted", { mode: "default" });
    let clicks = 0;
    p.select("click_filter").onclick = () => clicks++;
    p.w.chrome.runtime.sendMessage = async (message) => {
      const response = await p.send(message);
      if (message.action === "claim") p.controller.abort();
      return response;
    };
    await withFixtureClock(p.w, () => p.run(kind));
    assert.equal((await p.read()).flow[action + "PressedAt"], 0);
    const resumed = await accountPage(t, { html, backend: p.backend });
    resumed.select("click_filter").onclick = () => clicks++;
    await withFixtureClock(resumed.w, () => resumed.run(kind));
    assert.equal(clicks, 0);
    assert.deepEqual(resumed.phases, ["manual-account"]);
    assert(!resumed.notes.some((entry) => entry.type === "auto_wait_expired"));
    if (kind === "create-account")
      assert.equal((await resumed.read()).mode, "unknown");
  });

  test(`${kind} waits from the click even when the claim and acknowledgement are delayed`, async (t) => {
    const p = await accountPage(t, { html });
    if (kind === "sign-in")
      await p.backend.act("submitted", { mode: "default" });
    let clickedAt;
    p.select("click_filter").onclick = () => {
      clickedAt = p.w.Date.now();
    };
    p.w.chrome.runtime.sendMessage = async (message) => {
      if (message.action === "pressed") assert.equal(message.at, clickedAt);
      const response = await p.send(message);
      if (["claim", "pressed"].includes(message.action))
        await new Promise((done) => p.w.setTimeout(done, 5000));
      return response;
    };
    await withFixtureClock(p.w, async () => {
      await p.run(kind);
      assert.equal(p.w.Date.now() - clickedAt, 30000);
    });
    assert.equal((await p.read()).flow[action + "PressedAt"], clickedAt);
  });
}

test("Workday opens email from the chooser, then registers an unknown account once", async (t) => {
  const p = await accountPage(t, { html: chooser });
  let presses = 0,
    switches = 0,
    emailEntries = 0;
  p.select("SignInWithEmailButton").onclick = () => {
    emailEntries++;
    p.show(login);
  };
  p.doc.addEventListener("click", (e) => {
    if (e.target === p.select("click_filter")) presses++;
    if (e.target === p.select("createAccountLink")) {
      e.preventDefault();
      switches++;
      p.show(registration);
    }
  });
  await p.start();
  // Pressed, and the page has not answered yet.
  await until(() => p.phases.at(-1) === "registering");
  assert.equal(emailEntries, 1);
  assert.equal(switches, 1);
  assert.equal((await p.read()).flow.overridden, false);
  assert.equal(presses, 1);
  assert.equal((await p.read()).mode, "default");
  assert.equal((await p.read()).provider, "");
  p.show(login);
  await until(() => p.phases.at(-1) === "signing-in");
  assert.equal(presses, 2);
  assert.equal((await p.read()).flow.login, true);
  p.show(login);
  await until(() => p.select("password").value === account.accountPassword);
  assert.equal(presses, 2);
});
for (const field of ["email", "password"])
  test(`editing plugin ${field} cancels auto, submit teaches own; next application does not fill`, async (t) => {
    const p = await accountPage(t, { autoNext: false });
    await p.start();
    await until(() => p.phases.at(-1) === "unknown-account");
    p.select(field).value = "person-entered";
    p.fire("input", p.select(field));
    assert.equal((await p.read()).flow.overridden, true);
    assert.equal(
      (await p.read()).mode,
      "unknown",
      "only a submission teaches account",
    );
    p.humanClick("click_filter");
    assert.equal((await p.read()).mode, "own");
    const next = await accountPage(t, {
      backend: p.backend,
      applicationId: "next",
    });
    await next.start();
    await until(() => next.phases.at(-1) === "own-credentials");
    assert.equal(next.select("email").value, "");
    assert.equal(next.select("password").value, "");
  });
for (const method of ["prefilled", "changed-without-event"])
  test(`password manager/unknown source (${method}) teaches own only on person's press`, async (t) => {
    const p = await accountPage(t, { autoNext: false });
    if (method === "prefilled") p.select("password").value = "manager-filled";
    await p.start();
    await until(() => p.phases.at(-1) === "unknown-account");
    if (method === "changed-without-event")
      p.select("password").value = "manager-filled";
    p.humanClick("click_filter");
    assert.equal((await p.read()).mode, "own");
  });
for (const method of ["autofill", "re-rendered", "refilled"])
  test(`default credentials (${method}) teach default on the person's press`, async (t) => {
    const p = await accountPage(t, { autoNext: false });
    await p.run("sign-in");
    if (method === "autofill") {
      const node = p.select("password"),
        matches = node.matches.bind(node);
      node.matches = (s) => s.includes("autofill") || matches(s);
    }
    if (method !== "autofill") {
      // The site replaces its inputs, or a password manager types the same
      // credentials again; ownership follows what the fields hold.
      if (method === "re-rendered") p.show(login);
      p.select("email").value = account.accountEmail.toUpperCase();
      p.select("password").value = account.accountPassword;
      p.fire("input", p.select("email"));
      p.fire("input", p.select("password"));
      assert.equal((await p.read()).flow.overridden, false);
      assert(!p.phases.includes("own-credentials"));
    }
    p.humanClick("click_filter");
    assert.equal((await p.read()).mode, "default");
  });
test("script click, requestSubmit, native trusted submit, and unrelated default-submit buttons never teach", async (t) => {
  const p = await accountPage(t, { autoNext: false });
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  p.doc
    .querySelector("form")
    .addEventListener("submit", (e) => e.preventDefault());
  p.select("click_filter").click();
  p.doc.querySelector("form").requestSubmit();
  p.fire("submit", p.doc.querySelector("form"));
  p.fire("click", p.doc.querySelector("#unrelated"));
  assert.equal((await p.read()).mode, "unknown");
  p.fire("keydown", p.select("password"), { key: "Enter" });
  assert.equal((await p.read()).mode, "default");
});
test("declared switch button without type is a switch, never account submission", async (t) => {
  const p = await accountPage(t, { autoNext: false });
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  assert.equal(p.select("createAccountLink").type, "submit");
  p.fire("click", p.select("createAccountLink"));
  assert.equal((await p.read()).mode, "unknown");
  assert.equal((await p.read()).flow.overridden, false);
});
test("explicit default-login action actually overwrites person values and permits exactly one new press", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "own" });
  p.select("email").value = "own@example.test";
  p.select("password").value = "own-password";
  await p.start();
  await until(() => p.phases.at(-1) === "own-credentials");
  assert.equal(p.select("password").value, "own-password");
  await p.backend.act("reset");
  await withFixtureClock(p.w, () => p.run("sign-in"));
  assert.equal(p.select("email").value, account.accountEmail);
  assert.equal(p.select("password").value, account.accountPassword);
  assert.equal((await p.read()).mode, "default");
  assert.equal((await p.read()).flow.login, true);
  assert.equal(p.phases.at(-1), "sign-in-attempted");
  await withFixtureClock(p.w, () => p.run("sign-in"));
  assert.equal(
    p.messages.filter((m) => m.action === "claim" && m.automatic === "login")
      .length,
    1,
  );
});
for (const cause of ["edit", "pause", "other-tab", "default-change"])
  test(`late claim after ${cause} cannot click or write memory`, async (t) => {
    const p = await accountPage(t);
    await p.backend.act("submitted", { mode: "default" });
    let clicks = 0;
    p.select("click_filter").onclick = () => clicks++;
    p.w.chrome.runtime.sendMessage = async (m) => {
      const reply = await p.send(m);
      if (m.action === "claim") {
        if (cause === "pause") p.controller.abort();
        else if (cause === "edit") {
          p.select("password").value = "person-edited";
          p.fire("input", p.select("password"));
        } else if (cause === "default-change") p.backend.current.version++;
        else await p.backend.act("submitted", { mode: "own" });
      }
      return reply;
    };
    await p.run("sign-in");
    assert.equal(clicks, 0);
    assert.equal(
      (await p.read()).mode,
      cause === "other-tab"
        ? "own"
        : cause === "default-change"
          ? "unknown"
          : "default",
    );
  });
test("paused and AI-owned trusted inputs cannot teach person memory", async (t) => {
  const p = await accountPage(t, { autoNext: false });
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  p.w.JobsOperator.update({ mode: "agent", epoch: "agent-1" });
  p.fire("click", p.select("click_filter"));
  assert.equal((await p.read()).mode, "unknown");
  p.w.JobsOperator.update({ mode: "person", epoch: "person-1" });
  p.controller.abort();
  p.fire("click", p.select("click_filter"));
  assert.equal((await p.read()).mode, "unknown");
});

test("automatic attempt then manual registration never causes a second automatic login", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "default" });
  await p.start();
  await until(() => p.phases.at(-1) === "signing-in");
  p.select("createAccountLink").onclick = (e) => {
    e.preventDefault();
    p.show(registration);
  };
  p.humanClick("createAccountLink");
  await until(() => p.phases.at(-1) === "create-account");
  p.humanClick("click_filter");
  assert.equal((await p.read()).mode, "default");
  assert.equal((await p.read()).flow.overridden, true);
  p.show(login);
  await until(() => p.phases.at(-1) === "manual-account");
  assert.equal(
    p.messages.filter((m) => m.action === "claim" && m.automatic === "login")
      .length,
    1,
  );
});
test("changing defaults does not stop an own-account form switch or fill those credentials", async (t) => {
  const p = await accountPage(t, { html: registration });
  await p.backend.act("submitted", { mode: "own" });
  p.backend.current.version++;
  p.select("signInLink").onclick = (e) => {
    e.preventDefault();
    p.show(login);
  };
  await p.start();
  await until(() => p.phases.at(-1) === "own-credentials");
  assert.equal(p.select("password").value, "");
  assert.equal((await p.read()).flow.switched, true);
});

test("a form replaced during a login claim cannot activate the detached old button", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "default" });
  let clicks = 0;
  p.select("click_filter").onclick = () => clicks++;
  p.w.chrome.runtime.sendMessage = async (m) => {
    const r = await p.send(m);
    if (m.action === "claim") p.show(login);
    return r;
  };
  await p.run("sign-in");
  assert.equal(clicks, 0);
});
test("a reused step observes the current form's credentials, never ownership from removed nodes", async (t) => {
  const p = await accountPage(t, { autoNext: false });
  await p.run("sign-in");
  p.show(login);
  p.select("email").value = "manager@example.test";
  p.select("password").value = "manager-password";
  p.humanClick("click_filter");
  assert.equal((await p.read()).mode, "own");
});

test("person editing during explicit overwrite stops replacement of the remaining own fields", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("reset");
  p.select("email").value = "own@example.test";
  p.select("password").value = "keep-this-password";
  p.select("email").addEventListener(
    "input",
    () => {
      p.select("email").value = "person-new@example.test";
      p.fire("input", p.select("email"));
    },
    { once: true },
  );
  await p.run("sign-in");
  assert.equal(p.select("email").value, "person-new@example.test");
  assert.equal(p.select("password").value, "keep-this-password");
  assert.equal((await p.read()).flow.overridden, true);
  assert.equal((await p.read()).flow.login, false);
});
