// Only the synthetic API payload crosses the OS boundary. No device grants or local files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { device, account } from "./account-memory.mjs";
import {
  bookKey,
  readLocalAccount,
  rememberChoice,
  saveSite,
  siteKey,
} from "../../src/custom/account-book.js";
import { exchange } from "../../src/custom/account-sync.js";

const client = device();
const key = (tenant) => siteKey("workday:" + tenant, account.accountEmail);
const own = "fixture-only-独立";
if (process.argv[2] === "upload") {
  client.values.autofillAccount = account;
  await saveSite(
    client,
    { key: key("one"), ready: true, revision: 0, expires: Date.now() + 60000 },
    own,
  );
  await rememberChoice(client, key("two"), { provider: "google" }, "provider");
  await exchange(client, async (_token, payload) => {
    process.stdout.write(JSON.stringify(payload));
    return { revision: 0, rows: {}, conflicts: [] };
  });
} else {
  assert.equal(process.argv[2], "download");
  const reply = JSON.parse(readFileSync(0, "utf8"));
  await exchange(client, async (_token, request) => {
    assert.deepEqual(request, { since: 0, changes: [] });
    return reply;
  });
  assert.equal(client.values.jobsAccountStatus, "ok");
  assert.equal(
    client.values.autofillAccount.accountEmail,
    account.accountEmail,
  );
  assert.equal(
    (await readLocalAccount(client, key("one"))).accountPassword,
    own,
  );
  assert.equal(
    (await readLocalAccount(client, key("new"))).accountPassword,
    account.accountPassword,
  );
  assert.equal(
    client.values[bookKey].rows[key("two")].value.provider,
    "google",
  );
}
