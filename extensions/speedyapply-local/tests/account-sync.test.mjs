import test from "node:test";
import assert from "node:assert/strict";
import { storage, account, url } from "./helpers/account-memory.mjs";
import {
  bookKey,
  promptKey,
  readLocalAccount,
  saveSite,
  siteKey,
  clearBook,
} from "../src/custom/account-book.js";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { exchange } from "../src/custom/account-sync.js";
import { saveAccountSettings } from "../src/custom/account-settings.js";

function device() {
  const store = storage();
  const get = store.get;
  store.get = async (keys) =>
    Array.isArray(keys)
      ? structuredClone(
          Object.fromEntries(keys.map((k) => [k, store.values[k]])),
        )
      : get(keys);
  store.values.jobsSyncV1 = {
    accountToken: "grant",
    profileToken: "profile",
    token: "device",
  };
  return store;
}
function server() {
  const rows = {};
  let revision = 0;
  return async (token, { changes, since }) => {
    assert.equal(token, "grant");
    const conflicts = [];
    for (const { key, value, version } of changes) {
      if ((rows[key]?.version || 0) !== version) conflicts.push(key);
      else rows[key] = { value, version: ++revision };
    }
    return structuredClone({
      revision,
      rows: Object.fromEntries(
        Object.entries(rows).filter(
          ([key, row]) => row.version > since || conflicts.includes(key),
        ),
      ),
      conflicts,
    });
  };
}
const key = siteKey("workday:fixture", account.accountEmail);
test("a new device recovers legacy choices and keeps the old website credential when defaults change", async () => {
  const a = device(),
    b = device(),
    send = server();
  a.values.autofillAccount = account;
  a.values['jobsSignInMemory:["first","workday:fixture"]'] = {
    mode: "default",
    email: account.accountEmail,
    version: 0,
    provider: "email",
  };
  await exchange(a, send);
  await exchange(b, send);
  assert.equal(b.values.autofillAccount.accountEmail, account.accountEmail);
  await saveAccountSettings(a, {
    accountEmail: account.accountEmail,
    password: "next-default",
  });
  await exchange(a, send);
  await exchange(b, send);
  assert.equal(
    (await readLocalAccount(b, key)).accountPassword,
    account.accountPassword,
  );
  assert.equal(
    (await readLocalAccount(b, siteKey("workday:other", account.accountEmail)))
      .accountPassword,
    "next-default",
  );
  await clearBook(b);
  await exchange(b, send);
  await exchange(a, send);
  assert.equal(
    (await readLocalAccount(a, key)).accountPassword,
    "next-default",
  );
});
test("conflicts preserve both choices and a slow response cannot erase an in-flight modification", async () => {
  const a = device(),
    b = device(),
    send = server();
  a.values.autofillAccount = account;
  await exchange(a, send);
  await exchange(b, send);
  const change = (storage, password) =>
    saveAccountSettings(storage, {
      accountEmail: account.accountEmail,
      password,
    });
  await change(a, "first");
  await change(b, "second");
  await exchange(a, send);
  await exchange(b, send);
  assert.equal(b.values[bookKey].rows.default.alternative.password, "second");
  assert.equal(b.values.autofillAccount.accountPassword, "first");
  await change(a, "third");
  await exchange(a, async (...args) => {
    await change(a, "fourth");
    return send(...args);
  });
  assert.equal(a.values.autofillAccount.accountPassword, "fourth");
  await exchange(a, send);
  await exchange(b, send);
  assert.equal(b.values.autofillAccount.accountPassword, "fourth");
});
test("only success on this run and owner can offer a new password, storage waits for confirmation", async () => {
  const local = device(),
    session = storage(),
    prompts = storage(),
    send = server();
  local.values.autofillAccount = account;
  await exchange(local, send);
  const context = {
    profileId: "p",
    email: account.accountEmail,
    version: 0,
    applicationId: "run",
    actor: { mode: "person", epoch: "a" },
    active: true,
  };
  const api = createSignInMemory({
    local,
    session,
    prompts,
    context: async () => context,
  });
  const act = (action, options = {}, target = url) =>
    api.act(
      { url: target, frameId: 0, tab: { id: 3 }, documentId: "doc" },
      action,
      { actorEpoch: "a", email: context.email, version: 0, ...options },
    );
  const candidate = crypto.randomUUID();
  await act("submitted", { mode: "default", candidate });
  assert.equal(prompts.values[promptKey(3)], undefined);
  await act("submitted", { mode: "own", candidate });
  const pending = prompts.values[promptKey(3)];
  assert.ok(!pending.ready);
  await assert.rejects(saveSite(local, pending, "manual-example"));
  assert.equal(
    (await act("authenticated", {}, url.replace("fixture", "another"))).ok,
    false,
  );
  context.actor.mode = "agent";
  assert.equal((await act("authenticated")).ok, false);
  context.actor.mode = "person";
  assert.equal((await act("authenticated")).ok, true);
  assert.equal(
    (await readLocalAccount(local, key)).accountPassword,
    account.accountPassword,
  );
  await saveSite(local, prompts.values[promptKey(3)], "manual-example");
  await exchange(local, send);
  const b = device();
  await exchange(b, send);
  assert.equal(
    (await readLocalAccount(b, key)).accountPassword,
    "manual-example",
  );
  assert.equal(
    (
      await readLocalAccount(
        b,
        siteKey("workday:fixture", "second@example.test"),
      )
    ).accountPassword,
    account.accountPassword,
  );
  assert.ok(!JSON.stringify(await act("read")).includes("manual-example"));
});
