import { account, memoryFixture } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  accountPage,
  registration,
  login,
  until,
} from "./helpers/account-flow.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";

test("manual registration still remembers the account when auto-next is off", async (t) => {
  const p = await accountPage(t, { html: registration, autoNext: false });
  await p.run("create-account");
  assert.equal(p.phases.at(-1), "ready-register");
  p.humanClick("click_filter");
  assert.equal((await p.read()).mode, "default");
  assert.equal((await p.read()).flow.register, false);
});

test("explicit default-login action still works after a registration attempt", async (t) => {
  const p = await accountPage(t, { html: registration });
  p.select("click_filter").onclick = (event) => event.preventDefault();
  // The page shows nothing after the press: the step waits its whole time.
  const resetAt = await withFixtureClock(p.w, async () => {
    await p.run("create-account");
    return p.w.Date.now();
  });
  assert.deepEqual(p.phases.slice(-2), [
    "registering",
    "registration-attempted",
  ]);
  assert.equal((await p.read()).flow.register, true);
  // Use the same clock as the registration press so the reset comes after it.
  assert.equal((await p.backend.act("reset", { at: resetAt })).ok, true);
  p.controller.abort();
  const resumed = await accountPage(t, {
    html: registration,
    backend: p.backend,
    autoNext: false,
  });
  let logins = 0;
  resumed.select("signInLink").onclick = (event) => {
    event.preventDefault();
    resumed.show(login);
    resumed.select("click_filter").onclick = (event) => {
      event.preventDefault();
      logins++;
    };
  };
  await resumed.start();
  await until(() => resumed.phases.at(-1) === "signing-in");
  assert.equal(logins, 1);
  assert.equal((await resumed.read()).flow.register, true);
});

for (const outcome of ["verification", "already-exists"])
  test(`automatic registration remembers the default after its press (${outcome}) and the next application signs in`, async (t) => {
    const p = await accountPage(t, { html: registration });
    let clicks = 0;
    p.select("click_filter").onclick = (event) => {
      event.preventDefault();
      clicks++;
      // A duplicate account error is not authentication success. Neither is
      // a verification screen: both still remember which account to use.
      p.show(
        outcome === "verification"
          ? "<main>Verify your email</main>"
          : registration + '<p role="alert">Account already exists</p>',
      );
    };
    await p.start();
    await until(() =>
      p.messages.some(
        (m) => m.action === "pressed" && m.automatic === "register",
      ),
    );
    if (outcome === "verification")
      assert.equal(p.phases.at(-1), "account-verification");
    assert.equal(clicks, 1);
    assert.equal((await p.read()).mode, "default");
    assert.equal((await p.read()).flow.register, true);
    assert.equal((await p.read()).flow.login, false);
    assert(
      !p.messages.some((m) =>
        ["submitted", "succeeded", "registered"].includes(m.action),
      ),
    );
    const reloaded = await accountPage(t, {
      html: registration,
      backend: p.backend,
    });
    reloaded.doc.addEventListener("click", () => clicks++);
    // The reloaded form shows no answer of its own: still registering, and
    // only after the rest of the wait reported as unanswered.
    await withFixtureClock(reloaded.w, async () => {
      await reloaded.start();
      while (reloaded.phases.at(-1) !== "registration-attempted")
        await new Promise((resolve) => reloaded.w.setTimeout(resolve, 100));
    });
    assert.deepEqual(reloaded.phases.slice(-2), [
      "registering",
      "registration-attempted",
    ]);
    assert.equal(
      clicks,
      1,
      "neither registration nor a login switch repeats on its error page",
    );
    p.controller.abort();
    reloaded.controller.abort();
    const next = await accountPage(t, {
      html: registration,
      backend: p.backend,
      applicationId: "next",
    });
    next.select("signInLink").onclick = (event) => {
      event.preventDefault();
      next.show(login);
      next.select("click_filter").onclick = (event) => {
        event.preventDefault();
        clicks++;
      };
    };
    await next.start();
    await until(() => next.phases.at(-1) === "signing-in");
    assert.equal(clicks, 2);
    assert.equal((await next.read()).flow.register, false);
  });

for (const reason of [
  "auto-next-off",
  "own-password",
  "missing-password",
  "required-field",
  "verification",
])
  test(`registration does not press or learn with ${reason}`, async (t) => {
    const extra =
      reason === "required-field"
        ? '<input required aria-label="Required detail">'
        : reason === "verification"
          ? '<iframe title="Human challenge"></iframe>'
          : "";
    const p = await accountPage(t, {
      html: registration.replace("</form>", extra + "</form>"),
      autoNext: reason !== "auto-next-off",
      account:
        reason === "missing-password"
          ? { ...account, accountPassword: "" }
          : account,
    });
    if (reason === "own-password")
      p.select("password").value = "synthetic-own-only";
    let clicks = 0;
    p.doc.addEventListener("click", (event) => {
      if (event.target === p.select("click_filter")) clicks++;
    });
    await p.run("create-account");
    assert.equal(clicks, 0);
    assert.equal((await p.read()).mode, "unknown");
    assert.equal((await p.read()).flow.register, false);
    assert.equal(
      p.phases.at(-1),
      {
        "auto-next-off": "ready-register",
        verification: "human-verification",
        // Their own password is theirs to submit; a registration the plugin
        // could not complete says so.
        "own-password": "create-account",
      }[reason] || "registration-incomplete",
    );
  });

for (const change of [
  "pause",
  "own-password",
  "new-default",
  "required-field",
  "verification",
  "detached",
])
  test(`a pending registration claim cannot press or teach after ${change}`, async (t) => {
    const p = await accountPage(t, { html: registration });
    let release,
      clicks = 0;
    p.select("click_filter").onclick = () => clicks++;
    p.w.chrome.runtime.sendMessage = async (message) => {
      const result = await p.send(message);
      if (message.action === "claim")
        return new Promise((resolve) => (release = () => resolve(result)));
      return result;
    };
    const running = p.run("create-account");
    await until(() => !!release);
    if (change === "pause") p.controller.abort();
    if (change === "own-password") {
      p.select("password").value = "synthetic-own-only";
      p.fire("input", p.select("password"));
    }
    if (change === "new-default") p.backend.current.version++;
    if (change === "required-field")
      p.select("password").setCustomValidity("Rejected");
    if (change === "verification")
      p.doc
        .querySelector("form")
        .insertAdjacentHTML(
          "beforeend",
          '<iframe title="Human challenge"></iframe>',
        );
    if (change === "detached")
      p.select("click_filter").addEventListener("mousedown", () =>
        p.select("click_filter").remove(),
      );
    release();
    await running;
    assert.equal(clicks, 0);
    assert.equal(
      (await p.read()).mode,
      "unknown",
      "an unused claim cannot remember an account",
    );
    assert(!p.messages.some((m) => m.action === "pressed"));
  });

test("registration quota is serialized and survives reload/worker restart; acknowledgment is one-use", async () => {
  const f = memoryFixture();
  const before = await f.read();
  const claims = await Promise.all(
    Array.from({ length: 6 }, () => f.claim("register", before)),
  );
  const claim = claims.find((item) => item.ok);
  assert.equal(claims.filter((item) => item.ok).length, 1);
  assert.equal((await f.read()).mode, "unknown");
  const originalSender = { ...f.sender };
  f.sender.documentId = "reloaded";
  const restarted = createSignInMemory({
    local: f.local,
    session: f.session,
    context: f.context,
  });
  const fresh = await restarted.act(f.sender, "read");
  assert.equal(
    (
      await restarted.act(f.sender, "claim", {
        automatic: "register",
        revision: fresh.revision,
        flowRevision: fresh.flow.revision,
      })
    ).ok,
    false,
  );
  const ack = {
    automatic: "register",
    revision: claim.revision,
    flowRevision: claim.flow.revision,
    email: account.accountEmail,
    version: 0,
  };
  assert.equal((await f.act("pressed", ack)).ok, false);
  assert.equal(
    (await f.act("pressed", { ...ack, automatic: "login" }, originalSender)).ok,
    false,
  );
  assert.equal((await f.act("pressed", ack, originalSender)).ok, true);
  assert.equal((await f.act("pressed", ack, originalSender)).ok, false);
  assert.equal((await f.read()).mode, "default");
});

for (const changed of [
  "no-claim",
  "own-choice",
  "default-version",
  "default-email",
  "pause",
  "manual-switch",
  "profile",
  "other-profile",
  "scope",
])
  test(`registration acknowledgment rejects ${changed}`, async () => {
    const f = memoryFixture();
    const claim =
      changed === "no-claim" ? await f.read() : await f.claim("register");
    const ack = {
      automatic: "register",
      revision: claim.revision,
      flowRevision: claim.flow.revision,
      email: account.accountEmail,
      version: 0,
    };
    if (changed === "own-choice") await f.act("submitted", { mode: "own" });
    if (changed === "default-version") f.current.version++;
    if (changed === "default-email") f.current.email = "changed@example.test";
    if (changed === "pause") f.current.active = false;
    if (changed === "manual-switch") await f.act("edit", { owned: true });
    if (changed === "profile") f.current.profileId = null;
    if (changed === "other-profile") f.current.profileId = "other";
    if (changed === "scope")
      f.sender.url = f.sender.url.replace("fixture.wd", "other.wd");
    assert.equal((await f.act("pressed", ack)).ok, false);
    assert.equal(
      (await f.read()).mode,
      changed === "own-choice" ? "own" : "unknown",
    );
  });
