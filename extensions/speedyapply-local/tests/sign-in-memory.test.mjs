import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, account, url } from "./helpers/account-memory.mjs";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { signInAttempt } from "../src/custom/application-run.js";
import { signInScope } from "../src/custom/sign-in-scope.js";

test("person actions teach account and provider independently; no outcome is needed", async () => {
  const f = memoryFixture();
  assert.equal((await f.read()).mode, "unknown");
  await f.act("submitted", { mode: "default" });
  await f.act("provider", { provider: "email" });
  assert.equal((await f.read()).mode, "default");
  f.current.email = "new@example.test";
  assert.equal((await f.read()).mode, "unknown");
  assert.equal((await f.read()).provider, "email");
  await f.act("submitted", { mode: "own" });
  f.current.version++;
  f.current.email = account.accountEmail;
  assert.equal((await f.read()).mode, "own");
  assert.equal((await f.read()).provider, "email");
  await f.act("reset");
  assert.equal((await f.read()).mode, "default");
  f.current.version++;
  assert.equal((await f.read()).mode, "unknown");
  assert.equal((await f.read()).provider, "email");
  for (const action of ["registered", "own", "credit", "succeeded"])
    await assert.rejects(f.act(action), /Unknown/);
});
test("default version changing away and back cannot revive a previous default record", async () => {
  const f = memoryFixture();
  await f.act("submitted", { mode: "default", version: 0 });
  f.current.version = 2;
  assert.equal((await f.read()).mode, "unknown");
  assert.equal(
    (await f.act("submitted", { mode: "default", version: 0 })).ok,
    false,
  );
  await f.act("provider", { provider: "google", version: 0 });
  assert.equal((await f.read()).provider, "google");
});
test("migration retains registered/own choices and imports used login quota", async () => {
  const f = memoryFixture(),
    key = "jobsSignInMemory:" + JSON.stringify(["profile", "workday:fixture"]);
  f.local.values[key] = {
    registered: true,
    email: account.accountEmail,
    at: 1,
  };
  f.session.values["jobsSignInPending:old"] = {};
  await signInAttempt(
    url,
    "begin",
    "sign-in",
    f.session,
    f.current.applicationId,
  );
  assert.equal((await f.read()).mode, "default");
  assert.equal((await f.read()).flow.login, true);
  assert.equal((await f.claim("login")).ok, false);
  f.local.values[key] = {
    registered: true,
    ownCredentials: true,
    email: "old@example.test",
  };
  const restarted = createSignInMemory({
    local: f.local,
    session: f.session,
    context: f.context,
  });
  assert.equal((await restarted.act(f.sender, "read")).mode, "own");
  f.local.values.autofillAccount = { accountVersion: 1 };
  await f.api.clear();
  assert.deepEqual(Object.keys(f.local.values), ["autofillAccount"]);
  assert.deepEqual(f.session.values, {});
});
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
test("only explicit overrides stop automatic actions; registration DOM changes and first choices do not", async () => {
  const f = memoryFixture();
  await f.act("switch", { kind: "create-account" });
  await f.act("provider", { provider: "email" });
  assert.equal((await f.read()).flow.overridden, false);
  await f.act("submitted", { mode: "default" });
  await f.act("read", { kind: "sign-in" });
  await f.act("switch", { kind: "create-account" });
  assert.equal((await f.read()).flow.overridden, true);
  assert.equal((await f.claim("login")).ok, false);
  f.current.applicationId = "second";
  await f.act("edit", { owned: false });
  assert.equal((await f.read()).flow.overridden, false);
  await f.act("edit", { owned: true });
  assert.equal((await f.read()).flow.overridden, true);
  f.current.applicationId = "third";
  await f.claim("entry");
  await f.act("provider", { provider: "google" });
  assert.equal((await f.read()).flow.overridden, true);
  assert.equal((await f.read()).provider, "google");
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
test("late actions from another tab cannot replace newer account or provider choices", async () => {
  const f = memoryFixture();
  await f.act("submitted", { mode: "default", at: 10 });
  const old = await f.read();
  await f.act("submitted", { mode: "own", at: 30 });
  await f.act(
    "submitted",
    { mode: "default", at: 20 },
    { ...f.sender, tab: { id: 2 } },
  );
  await f.act("provider", { provider: "email", at: 30 });
  await f.act("provider", { provider: "google", at: 20 });
  assert.equal((await f.read()).mode, "own");
  assert.equal((await f.read()).provider, "email");
  assert.equal((await f.claim("login", old)).ok, false);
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

test("an edit message delayed past explicit default retry cannot revoke that newer choice", async () => {
  const f = memoryFixture();
  await f.act("edit", { owned: true, at: 10 });
  await f.act("reset", { at: 30 });
  await f.act("edit", { owned: true, at: 20 });
  assert.equal((await f.read()).flow.overridden, false);
  assert.equal((await f.claim("login")).ok, true);
});
test("legacy default records cannot acquire the version of a newly changed default", async () => {
  const f = memoryFixture();
  f.current.version = 2;
  f.local.values[
    "jobsSignInMemory:" + JSON.stringify(["profile", "workday:fixture"])
  ] = { registered: true, email: account.accountEmail };
  assert.equal((await f.read()).mode, "unknown");
});

for (const mode of ["default", "own"])
  test(`remembered ${mode} direction is independent of automatic login and credential freshness`, async () => {
    const f = memoryFixture();
    await f.act("submitted", { mode });
    const revision = (await f.read()).revision;
    if (mode === "own") f.current.version++;
    await f.act("read", { kind: "choose-sign-in" });
    assert.equal((await f.read()).flow.direction, "");
    const planned = await f.act("read", { kind: "sign-in", version: 0 });
    assert.equal(planned.flow.direction, "sign-in");
    assert.equal(planned.flow.switched, false);
    assert.equal(planned.flow.entry, false);
    assert.equal(planned.flow.login, false);
    assert.equal(
      planned.revision,
      revision,
      "direction is not long-term account memory",
    );
    await f.act("switch", { kind: "create-account" });
    await f.act("read", { kind: "create-account" });
    assert.equal((await f.claim("switch")).ok, false);
  });
test("unknown, invalidated default and paused forms do not establish an account direction", async () => {
  const f = memoryFixture();
  await f.act("read", { kind: "sign-in" });
  assert.equal((await f.read()).flow.direction, "");
  await f.act("submitted", { mode: "default" });
  f.current.version++;
  await f.act("read", { kind: "create-account" });
  assert.equal((await f.read()).flow.direction, "");
  await f.act("submitted", { mode: "own" });
  f.current.active = false;
  await f.act("read", { kind: "sign-in" });
  assert.equal((await f.read()).flow.direction, "");
});
test("legacy used login claims still protect a subsequent manual registration choice", async () => {
  const f = memoryFixture();
  await f.act("submitted", { mode: "default" });
  await signInAttempt(
    url,
    "begin",
    "sign-in",
    f.session,
    f.current.applicationId,
  );
  await f.act("read", { kind: "sign-in" });
  await f.act("switch", { kind: "create-account" });
  assert.equal((await f.claim("switch")).ok, false);
});
