import { account, memoryFixture } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { accountPage, registration, until } from "./helpers/account-flow.mjs";

import { createSignInMemory } from "../src/custom/sign-in-memory.js";

for (const change of ["own-password", "new-default", "verification"])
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
    if (change === "own-password") {
      p.select("password").value = "synthetic-own-only";
      p.fire("input", p.select("password"));
    }
    if (change === "new-default") p.backend.current.version++;
    if (change === "verification")
      p.doc
        .querySelector("form")
        .insertAdjacentHTML(
          "beforeend",
          '<iframe title="Human challenge"></iframe>',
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
    Array.from({ length: 2 }, () => f.claim("register", before)),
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
