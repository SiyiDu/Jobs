import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, url } from "./helpers/account-memory.mjs";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";

import { signInScope } from "../src/custom/sign-in-scope.js";

test("all three quotas survive documents, reloads, concurrent claims and worker restart", async () => {
  const f = memoryFixture();
  await f.act("submitted", { mode: "default" });
  await f.act("provider", { provider: "email" });
  for (const action of ["entry", "switch", "login"]) {
    const snapshot = await f.read();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => f.claim(action, snapshot)),
    );
    assert.equal(results.filter((r) => r.ok).length, 1);
    f.sender.documentId += "-reload";
    f.sender.url = url.replace("wd5", "wd12");
    const fresh = createSignInMemory({
      local: f.local,
      session: f.session,
      context: f.context,
    });
    const state = await fresh.act(f.sender, "read");
    assert.equal(
      (
        await fresh.act(f.sender, "claim", {
          automatic: action,
          revision: state.revision,
          flowRevision: state.flow.revision,
        })
      ).ok,
      false,
    );
  }
  const before = await f.read();
  assert.equal(before.mode, "default");
  assert.equal(before.revision, 2, "automatic claims never teach");
  await f.act("reset");
  assert.equal((await f.claim("login")).ok, true);
  assert.equal((await f.claim("switch")).ok, false);
  assert.equal((await f.claim("entry")).ok, false);
  f.current.applicationId = "new-application";
  assert.equal((await f.claim("login")).ok, true);
});
test("pause, operator ownership and changed defaults reject stale actions", async () => {
  const f = memoryFixture();
  f.current.active = false;
  assert.equal((await f.act("submitted", { mode: "default" })).ok, false);
  f.current.active = true;
  f.current.actor = { mode: "agent", epoch: "agent-1" };
  assert.equal((await f.act("submitted", { mode: "default" })).ok, false);
  f.current.actor = { mode: "person", epoch: "person-2" };
  assert.equal(
    (await f.act("submitted", { mode: "default", actorEpoch: "person-1" })).ok,
    false,
  );
  assert.equal(
    (await f.act("submitted", { mode: "default", email: "stale@example.test" }))
      .ok,
    false,
  );
  f.current.profileId = null;
  assert.equal((await f.act("submitted", { mode: "own" })).ok, false);
  assert.deepEqual(f.local.values, {});
});
test("different tenants and profiles retain independent choices", async () => {
  const f = memoryFixture();
  await f.act("submitted", { mode: "default" });
  f.current.profileId = "other";
  assert.equal((await f.read()).mode, "unknown");
  assert.equal(
    signInScope(url),
    signInScope("https://wd1.myworkdaysite.com/recruiting/fixture/site/login"),
  );
  assert.notEqual(
    signInScope(url),
    signInScope(url.replace("fixture.wd", "other.wd")),
  );
});
