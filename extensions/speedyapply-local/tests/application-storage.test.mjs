import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationRun,
  initializeApplicationRuns,
  signInAttempt,
} from "../src/custom/application-run.js";
import {
  applicationStorage,
  pruneApplicationStorage,
} from "../src/custom/application-storage.js";
import { storage } from "./helpers/account-memory.mjs";

const url = (job) =>
  `https://fixture.wd1.myworkdayjobs.com/en-US/search/job/City/Engineer_R${job}/apply`;
function fixture() {
  const local = storage(),
    session = storage();
  const tabs = new Map([1, 2].map((id) => [id, { id, url: url(id) }]));
  globalThis.chrome = {
    storage: { local, session },
    tabs: {
      query: async () => [...tabs.values()],
      get: async (id) => tabs.get(id),
      sendMessage: async () => {},
      onCreated: { addListener() {} },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
    },
  };
  const reload = () => {
    for (const key of Object.keys(session.values)) delete session.values[key];
    initializeApplicationRuns();
  };
  return { local, session, tabs, reload };
}

test("extension reload keeps a paused owner, queue order, application identity and consumed login", async () => {
  const h = fixture();
  await applicationRun(1, url(1), "start");
  await applicationRun(2, url(2), "start");
  const first = await applicationRun(1, url(1), "read");
  const login = () =>
    signInAttempt(url(1), "begin", "sign-in", applicationStorage, first.id);
  assert.equal((await login()).ok, true);
  await applicationRun(1, url(1), "pause");
  h.reload();
  assert.deepEqual(await applicationRun(1, url(1), "read"), {
    ...first,
    state: "paused",
  });
  assert.equal((await applicationRun(2, url(2), "read")).state, "queued");
  assert.equal((await login()).ok, false);
  assert.equal((await applicationRun(1, url(1), "resume")).state, "started");
});

test("legacy state migrates once and closed-tab cleanup leaves unrelated private settings alone", async () => {
  const h = fixture();
  const key = "jobsTabSubmit:1";
  h.session.values[key] = { jobUrl: url(1), at: Date.now(), id: "observed" };
  assert.equal((await applicationStorage.get(key))[key].id, "observed");
  assert.equal(h.session.values[key], undefined);
  assert.equal(h.local.values[key].id, "observed");
  h.local.values.autofillAccount = { fixture: true };
  h.local.values['jobsAccountRun:["closed-application","fixture"]'] = {
    login: true,
  };
  h.tabs.delete(1);
  await pruneApplicationStorage();
  assert.equal(h.local.values[key], undefined);
  assert.equal(
    h.local.values['jobsAccountRun:["closed-application","fixture"]'],
    undefined,
  );
  assert.deepEqual(h.local.values.autofillAccount, { fixture: true });
});
