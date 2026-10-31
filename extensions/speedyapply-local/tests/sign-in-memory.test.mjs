import test from "node:test";
import assert from "node:assert/strict";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { signInAttempt as runSignInAttempt } from "../src/custom/application-run.js";
import { signInScope } from "../src/custom/sign-in-scope.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../src/custom/job-match.js";
initializeJobMatchRules();
initializeJobMatch();
const signInAttempt = (
  url,
  action,
  kind,
  storage,
  applicationId = "fixture-application",
) => runSignInAttempt(url, action, kind, storage, applicationId);
export function storage() {
  const values = {};
  return {
    values,
    get: async (key) =>
      structuredClone(key === null ? values : { [key]: values[key] }),
    set: async (next) => Object.assign(values, structuredClone(next)),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete values[key];
    },
    getKeys: async () => Object.keys(values),
  };
}
const login = "https://example.wd5.myworkdayjobs.com/en-US/careers/login";
function fixture() {
  const local = storage(),
    session = storage();
  const current = {
    profileId: "one",
    email: "account@example.test",
    active: true,
    applicationId: "fixture-application",
  };
  const api = createSignInMemory({
    local,
    session,
    context: async () => current,
  });
  const sender = { tab: { id: 1 }, url: login, documentId: "doc" };
  const act = (action, other = sender, extra = {}) =>
    api.act(other, action, extra);
  return { local, session, current, api, sender, act, read: () => act("read") };
}
test("records actions without outcome, isolates profiles/default emails, reset preserves registered", async () => {
  const f = fixture();
  assert.equal((await f.read()).registered, false);
  await f.act("registered");
  assert.equal((await f.read()).registered, true);
  await f.act("own");
  assert.equal((await f.read()).ownCredentials, true);
  await signInAttempt(login, "begin", "sign-in", f.session);
  await f.act("reset");
  assert.equal((await f.read()).registered, true);
  assert.equal((await f.read()).ownCredentials, false);
  assert.equal(
    (await signInAttempt(login, "begin", "sign-in", f.session)).ok,
    true,
  );
  f.current.profileId = "two";
  assert.equal((await f.read()).registered, false);
  f.current.profileId = "one";
  f.current.email = "changed@example.test";
  assert.equal((await f.read()).registered, false);
  await f.act("own");
  assert.equal((await f.read()).registered, false);
  assert.deepEqual(Object.keys(Object.values(f.local.values)[0]).sort(), [
    "at",
    "email",
    "ownCredentials",
    "registered",
  ]);
  for (const action of ["credit", "manual", "abandon", "begin"])
    await assert.rejects(f.act(action), /Unknown/);
});
test("unknown scope, unbound profile, paused page and mismatched email never write actions", async () => {
  const f = fixture();
  const other = { ...f.sender, url: "https://jobs.example.test/login" };
  assert.equal((await f.act("registered", other)).ok, false);
  for (const action of ["registered", "own"]) {
    f.current.active = false;
    assert.equal((await f.act(action)).ok, false);
  }
  f.current.active = true;
  f.current.profileId = null;
  assert.equal((await f.act("own")).ok, false);
  f.current.profileId = "one";
  assert.equal(
    (await f.act("own", f.sender, { email: "other@example.test" })).ok,
    false,
  );
  assert.deepEqual(f.local.values, {});
});
test("both legacy states migrate, old pending/claims disappear, clear removes all guards but preserves account", async () => {
  const f = fixture();
  f.local.values.autofillAccount = { accountPassword: "synthetic-local-only" };
  for (const [id, state] of [
    ["one", "allowed"],
    ["two", "blocked"],
  ])
    f.local.values[
      "jobsSignInMemory:" + JSON.stringify([id, "workday:example"])
    ] = { state, email: f.current.email, at: 12 };
  f.session.values["jobsSignInPending:1"] = {};
  f.session.values["jobsSignInClaims:1"] = [];
  await f.api.migrate();
  for (const id of ["one", "two"]) {
    f.current.profileId = id;
    assert.equal((await f.read()).registered, true);
    assert.equal((await f.read()).ownCredentials, false);
  }
  assert.deepEqual(f.session.values, {});
  await signInAttempt(login, "begin", "sign-in", f.session);
  await signInAttempt(login, "begin", "identify", f.session);
  await f.api.clear();
  assert.deepEqual(Object.keys(f.local.values), ["autofillAccount"]);
  assert.deepEqual(f.session.values, {});
});
test("application/scope limits concurrent auto presses, independent of document and new worker", async () => {
  const session = storage();
  const attempts = await Promise.all(
    Array.from({ length: 8 }, () =>
      signInAttempt(login, "begin", "sign-in", session),
    ),
  );
  assert.equal(attempts.filter((r) => r.ok).length, 1);
  assert.equal(
    (
      await signInAttempt(
        login.replace("wd5", "wd12"),
        "begin",
        "sign-in",
        session,
      )
    ).ok,
    false,
  );
  assert.equal(
    (await signInAttempt(login, "begin", "identify", session)).ok,
    true,
  );
  assert.equal(
    (await signInAttempt(login, "begin", "sign-in", storage())).ok,
    true,
  );
});
test("tenant scopes isolate Workday and SuccessFactors while TikTok/Dayforce share their platforms", async () => {
  const session = storage();
  for (const pair of [
    [login, "https://example.wd12.myworkdayjobs.com/en-US/site/userHome"],
    [login, "https://wd1.myworkdaysite.com/recruiting/example/site/login"],
    ["https://lifeattiktok.com/login", "https://careers.tiktok.com/login"],
    [
      "https://dfid.dayforcehcm.com/login",
      "https://jobs.dayforcehcm.com/en-US/other/CANDIDATEPORTAL/login",
    ],
  ]) {
    await signInAttempt(pair[0], "begin", "sign-in", session);
    assert.equal(
      (await signInAttempt(pair[1], "check", "sign-in", session)).attempted,
      true,
    );
  }
  assert.notEqual(
    signInScope(login),
    signInScope(login.replace("example.wd", "another.wd")),
  );
  for (const company of ["One", "Two"])
    assert.equal(
      (
        await signInAttempt(
          "https://career5.successfactors.eu/career?company=" + company,
          "begin",
          "sign-in",
          session,
        )
      ).ok,
      true,
    );
  assert.equal(
    (
      await signInAttempt(
        "https://unknown.example.test/a",
        "begin",
        "sign-in",
        session,
      )
    ).ok,
    true,
  );
  assert.equal(
    (
      await signInAttempt(
        "https://unknown.example.test/b",
        "begin",
        "sign-in",
        session,
      )
    ).ok,
    false,
  );
});
