import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readModule } from "./helpers/module-source.mjs";
import { createSignInMemory } from "../src/custom/sign-in-memory.js";
import { canReadAccount } from "../source/account-access.js";

const code = await readModule(
  new URL("../source/sign-in-memory-background.js", import.meta.url),
  "utf8",
);
function storage() {
  const values = {};
  return {
    values,
    get: async (key) => ({ [key]: values[key] }),
    set: async (next) => Object.assign(values, next),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete values[key];
    },
    getKeys: async () => Object.keys(values),
  };
}

test("worker uses the bound Profile and verified SPA tenant, and rejects inactive or stale success", async () => {
  const local = storage(),
    session = storage();
  local.values.autofillAccount = {
    useProfileEmail: true,
    accountEmail: "unused@example.test",
    accountPassword: "synthetic-local-only",
  };
  const original = "https://career5.successfactors.eu/career?company=One";
  let live = { url: original.replace("One", "Two"), active: true };
  const urls = [],
    checked = [];
  const context = vm.createContext({
    createSignInMemory,
    canReadAccount,
    JobsTabProfiles: {
      selected: async (id) => {
        assert.equal(id, 7);
        return {
          id: "bound-profile",
          profile: { contactData: { email: "bound@example.test" } },
        };
      },
    },
    applicationRun: async (id, url) => {
      urls.push(url);
      return { state: "started" };
    },
    chrome: {
      storage: { local, session },
      tabs: {
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} },
        sendMessage: async (id, message, options) => {
          assert.equal(id, 7);
          checked.push({ message, options });
          return live;
        },
      },
    },
  });
  vm.runInContext(code, context);
  const sender = {
    tab: { id: 7, url: live.url },
    url: original,
    frameId: 0,
    documentId: "document",
  };
  const act = (action) =>
    context.handleSignInMemory(
      { action, pageId: "page", documentUrl: live.url },
      sender,
    );
  assert.equal((await act("read")).state, "unknown");
  await act("begin");
  const key = Object.keys(local.values).find((k) =>
    k.startsWith("jobsSignInMemory:"),
  );
  assert.equal(key, 'jobsSignInMemory:["bound-profile","successfactors:Two"]');
  assert.equal(local.values[key].email, "bound@example.test");
  live = { ...live, active: false };
  assert.equal((await act("credit")).ok, false);
  assert.equal(local.values[key].state, "blocked");
  await assert.rejects(
    context.handleSignInMemory(
      { action: "credit", documentUrl: original },
      sender,
    ),
    /document changed/,
  );
  live = { ...live, active: true };
  await act("credit");
  assert.equal(local.values[key].state, "allowed");
  assert(urls.every((url) => url === live.url));
  assert(checked.every((call) => call.options.documentId === "document"));
  assert(
    !JSON.stringify({
      checked,
      record: local.values[key],
      session: session.values,
    }).includes("synthetic-local-only"),
  );
});
