import test from "node:test";
import assert from "node:assert/strict";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { signInScope } from "../src/custom/sign-in-scope.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../src/custom/job-match.js";
initializeJobMatchRules();
initializeJobMatch();

const login = "https://example.wd5.myworkdayjobs.com/en-US/careers/login";
function storage() {
  const values = {};
  return {
    values,
    async get(key) {
      return structuredClone(key === null ? values : { [key]: values[key] });
    },
    async set(next) {
      Object.assign(values, structuredClone(next));
    },
    async remove(keys) {
      for (const key of [keys].flat()) delete values[key];
    },
    async getKeys() {
      return Object.keys(values);
    },
  };
}
function fixture() {
  const local = storage(),
    session = storage();
  const profiles = new Map();
  const active = new Map();
  const current = { profileId: "profile-one", email: "account@example.test" };
  const context = async (sender) => ({
    ...current,
    ...profiles.get(sender.tab.id),
    active: active.get(sender.tab.id) !== false,
  });
  const options = { local, session, context };
  const api = createSignInMemory(options);
  const sender = { tab: { id: 1 }, documentId: "doc-one", url: login };
  const act = (action, other = sender, extra = {}) =>
    api.act(other, action, { pageId: "form-one", ...extra });
  const state = async (other) => (await act("read", other)).state;
  return {
    api,
    act,
    state,
    sender,
    local,
    session,
    profiles,
    active,
    current,
    options,
  };
}

test("unknown and allowed each get one automatic attempt; only a later form step restores allowed", async () => {
  const f = fixture();
  assert.equal(await f.state(), "unknown");
  assert.deepEqual(await f.act("begin"), { ok: true });
  assert.equal(await f.state(), "blocked");
  assert.deepEqual(await f.act("begin"), { ok: false });
  assert.equal(
    await f.state(),
    "blocked",
    "time and a missing form are not success signals",
  );
  assert.deepEqual(await f.act("credit"), { ok: true });
  assert.equal(await f.state(), "allowed");
  assert.deepEqual(
    await f.act("begin"),
    { ok: false },
    "the same document/form cannot press twice",
  );
  const next = { ...f.sender, documentId: "doc-two" };
  assert.deepEqual(await f.act("begin", next), { ok: true });
  assert.equal(await f.state(), "blocked");
});

test("blocked login and untouched default registration can succeed manually; a failed manual press changes no record", async () => {
  const f = fixture();
  await f.act("manual");
  assert.equal(await f.state(), "unknown");
  await f.act("credit");
  assert.equal(await f.state(), "allowed");
  await f.act("begin");
  assert.equal(await f.state(), "blocked");
  await f.act("manual");
  assert.equal(await f.state(), "blocked");
  await f.act("credit");
  assert.equal(await f.state(), "allowed");
});

test("trusted password editing cancels pending credit without claiming a manual failure", async () => {
  const f = fixture();
  await f.act("manual");
  await f.act("abandon");
  assert.deepEqual(await f.act("credit"), { ok: false });
  assert.equal(await f.state(), "unknown");
  await f.act("begin");
  await f.act("abandon");
  assert.deepEqual(await f.act("credit"), { ok: false });
  assert.equal(
    await f.state(),
    "blocked",
    "a previous automatic press remains spent",
  );
});

test("profile IDs and current default email isolate memory; a changed email cannot credit an old attempt", async () => {
  const f = fixture();
  await f.act("begin");
  const second = { ...f.sender, tab: { id: 2 } };
  f.profiles.set(2, { profileId: "profile-two" });
  assert.equal(await f.state(second), "unknown");
  f.current.email = "other@example.test";
  assert.equal(await f.state(), "unknown");
  assert.deepEqual(await f.act("credit"), { ok: false });
  assert.deepEqual(
    await f.act("begin", f.sender, { email: "account@example.test" }),
    { ok: false },
  );
  assert.deepEqual(await f.act("begin", f.sender, { email: f.current.email }), {
    ok: true,
  });
});

test("simultaneous frames and tabs share one atomic attempt; retry and clear reset it", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.act("begin"),
    f.act("begin", { ...f.sender, documentId: "iframe" }),
    f.act("begin", { ...f.sender, tab: { id: 2 } }),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  await f.act("reset");
  assert.equal(await f.state(), "unknown");
  assert.deepEqual(await f.act("begin"), { ok: true });
  f.local.values.autofillAccount = {
    accountEmail: "account@example.test",
    accountPassword: "synthetic-secret-only",
  };
  await f.api.clear();
  assert.equal(await f.state(), "unknown");
  assert.equal(
    f.local.values.autofillAccount.accountPassword,
    "synthetic-secret-only",
  );
  assert.deepEqual(f.session.values, {});
});

test("worker restarts preserve records and pending attempts; closed tabs and other scopes cannot credit them", async () => {
  const f = fixture();
  await f.act("begin");
  const restarted = createSignInMemory(f.options);
  assert.equal((await restarted.act(f.sender, "read")).state, "blocked");
  await restarted.act({ ...f.sender, documentId: "new-document" }, "credit");
  assert.equal(await f.state(), "allowed");
  await f.act("manual");
  await restarted.navigate(1, login.replace("example.wd5", "another.wd5"));
  assert.deepEqual(await f.act("credit"), { ok: false });
  await f.act("manual");
  await restarted.forget(1);
  assert.deepEqual(await f.act("credit"), { ok: false });
});

test("paused applications cannot press or credit, and an unrelated tab cannot claim success", async () => {
  const f = fixture();
  await f.act("begin");
  assert.deepEqual(await f.act("credit", { ...f.sender, tab: { id: 2 } }), {
    ok: false,
  });
  f.active.set(1, false);
  assert.deepEqual(await f.act("credit"), { ok: false });
  assert.deepEqual(await f.act("reset"), { ok: false });
  assert.deepEqual(await f.act("begin"), { ok: false });
  assert.equal(await f.state(), "blocked");
  f.active.set(1, true);
  await f.act("reset");
  assert.equal(await f.state(), "unknown");
});

test("persistent records and pending metadata contain only approved fields and never a password", async () => {
  const f = fixture();
  await f.act("begin");
  const [record] = Object.values(f.local.values);
  assert.deepEqual(Object.keys(record).sort(), ["at", "email", "state"]);
  assert(!JSON.stringify(f.session.values).match(/password|synthetic-secret/i));
  await f.act("credit");
  assert(!JSON.stringify(f.local.values).match(/password|synthetic-secret/i));
});

test("account scopes separate Workday and SuccessFactors tenants and share Dayforce/TikTok identities", () => {
  const wdA = signInScope(login);
  assert.notEqual(
    wdA,
    signInScope(login.replace("example.wd5", "another.wd5")),
  );
  assert.equal(
    wdA,
    signInScope(
      "https://wd5.myworkdaysite.com/recruiting/example/External/login",
    ),
  );
  assert.notEqual(
    wdA,
    signInScope(
      "https://wd5.myworkdaysite.com/en-US/recruiting/another/External/login",
    ),
  );
  assert.notEqual(
    signInScope("https://career5.successfactors.eu/career?company=One"),
    signInScope("https://career5.successfactors.eu/career?company=Two"),
  );
  assert.equal(
    signInScope(
      "https://jobs.dayforcehcm.com/en-US/One/candidateportal/jobs/1",
    ),
    signInScope(
      "https://jobs.dayforcehcm.com/en-US/Two/candidateportal/jobs/2",
    ),
  );
  assert.equal(
    signInScope("https://dfid.dayforcehcm.com/globalidentity/account/login"),
    "dayforce",
  );
  assert.equal(
    signInScope("https://lifeattiktok.com/login"),
    signInScope("https://careers.tiktok.com/login"),
  );
  assert.equal(signInScope("https://career5.successfactors.eu/career"), null);
  assert.equal(signInScope("https://wd5.myworkdaysite.com/login"), null);
  assert.equal(signInScope("https://example.icims.com/jobs/1/login"), null);
});

test("unknown scope or no bound profile never writes persistent memory", async () => {
  const f = fixture();
  for (const url of [
    "https://career5.successfactors.eu/career",
    "https://example.icims.com/jobs/1/login",
  ]) {
    assert.equal((await f.act("read", { ...f.sender, url })).remembered, false);
    assert.deepEqual(await f.act("begin", { ...f.sender, url }), { ok: false });
  }
  f.current.profileId = "";
  assert.equal((await f.act("read")).remembered, false);
  assert.deepEqual(f.local.values, {});
});
