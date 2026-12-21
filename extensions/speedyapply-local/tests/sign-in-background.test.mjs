import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { canReadAccount } from "../source/account-access.js";
const code = await fixtureSource(["source/sign-in-memory-background.js"], {
  start: ["initializeSignInMemory"],
  doubles: {
    "application-run": ["applicationRun", "signInAttempt"],
    "operator-background": ["readOperator"],
    "tab-profiles": ["JobsTabProfiles"],
  },
});
const storage = () => {
  const values = {};
  return {
    values,
    get: async (key) => ({ [key]: values[key] }),
    set: async (v) => Object.assign(values, v),
    remove: async (keys) => {
      for (const k of [keys].flat()) delete values[k];
    },
    getKeys: async () => Object.keys(values),
  };
};
test("worker resolves bound Profile and verifies document, scope, active state, without credential messages", async () => {
  const local = storage(),
    session = storage();
  local.values.autofillAccount = {
    useProfileEmail: true,
    accountPassword: "synthetic-local-only",
  };
  const original = "https://career5.successfactors.eu/career?company=One";
  let live = { url: original.replace("One", "Two"), active: true },
    state = "started";
  const ctx = vm.createContext({
    URL,
    createSignInMemory,
    canReadAccount,
    JobsTabProfiles: {
      selected: async () => ({
        id: "bound",
        profile: { contactData: { email: "account@example.test" } },
      }),
    },
    readOperator: async () => ({ mode: "person", epoch: "person-1" }),
    applicationRun: async () => ({ state, id: "fixture-application" }),
    signInAttempt: async () => ({ ok: true }),
    chrome: {
      storage: { local, session },
      tabs: { sendMessage: async () => live },
    },
  });
  vm.runInContext(code, ctx);
  const sender = {
    tab: { id: 7, url: live.url },
    url: original,
    frameId: 0,
    documentId: "doc",
  };
  const act = (action, documentUrl = live.url) =>
    ctx.handleSignInMemory(
      {
        action:
          action === "registered" || action === "own" ? "submitted" : action,
        mode: action === "registered" ? "default" : "own",
        actorEpoch: "person-1",
        documentUrl,
      },
      sender,
    );
  await act("registered");
  assert.equal((await act("read")).registered, true);
  await act("own");
  assert.equal((await act("read")).ownCredentials, true);
  // A stale document URL must never credit a different tenant.
  await assert.rejects(act("registered", original), /document changed/);
  // The same tenant's navigation after a press still records the action.
  const login = live.url;
  live.url = login + "&view=home";
  await act("registered", login);
  await assert.rejects(
    act("registered", original.replace("One", "Three")),
    /document changed/,
  );
  await assert.rejects(
    act("read", "https://other.test/login"),
    /origin changed/,
  );
  live.active = false;
  await assert.rejects(act("own"), /document inactive/);
  await assert.rejects(act("registered"), /document inactive/);
  await assert.rejects(
    ctx.handleSignInAttempt({ action: "begin", documentUrl: live.url }, sender),
    /document inactive/,
  );
  live.active = true;
  state = "paused";
  assert.equal((await act("reset")).ok, false);
  assert.equal(
    (
      await ctx.handleSignInAttempt(
        { action: "begin", documentUrl: live.url },
        sender,
      )
    ).ok,
    false,
  );
  assert(
    !JSON.stringify({
      record: Object.values(local.values).filter((v) => v.registered),
      session: session.values,
    }).includes("synthetic-local-only"),
  );
});
