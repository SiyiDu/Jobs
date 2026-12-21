import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = await fixtureSource(
  [
    "private-session",
    "document-store",
    "management-sync",
    "source/saved-responses.js",
  ],
  {
    start: ["initializeManagementSync"],
    doubles: {
      "sync-requests": ["JobsRequests"],
      "response-scope": ["JobsResponseScope"],
      "operator-background": ["readOperator"],
    },
  },
);
const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  intern = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const row = (title) => ({
  jobTitle: title,
  jobLink: "https://jobs.test/" + title,
  date: "2026-09-17",
  companyName: "Example",
  companyLink: "",
  status: "applied",
  profileName: "Newgrad",
});
function harness(initial = {}, remote = {}, profileById = {}) {
  const ephemeral = (k) =>
    k.startsWith("jobsResponses:") || k === "jobsManagementBaseV1";
  const durable = structuredClone(
    Object.fromEntries(
      Object.entries(initial).filter(([key]) => !ephemeral(key)),
    ),
  );
  const transient = structuredClone(
    Object.fromEntries(
      Object.entries(initial).filter(([key]) => ephemeral(key)),
    ),
  );
  transient.profile_1 = { id, profile: { profileName: "Newgrad" } };
  transient.profile_2 = { id: intern, profile: { profileName: "Intern" } };
  const listeners = [],
    messageListeners = [];
  let offline = false,
    race;
  const server = structuredClone(remote),
    requests = [];
  const storage = (data, name) => ({
    getKeys: async () => Object.keys(data),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete data[key];
    },
    get: async (keys) =>
      keys == null
        ? structuredClone(data)
        : Object.fromEntries(
            [keys].flat().map((k) => [k, structuredClone(data[k])]),
          ),
    set: async (v) => {
      const changes = {};
      for (const [k, value] of Object.entries(v)) {
        changes[k] = { oldValue: data[k], newValue: value };
        data[k] = structuredClone(value);
      }
      listeners.forEach((f) => f(changes, name));
    },
  });
  const local = storage(durable, "local"),
    session = storage(transient, "session");
  const area = {
    set: async (values) => {
      await local.set(
        Object.fromEntries(
          Object.entries(values).filter(([key]) => !ephemeral(key)),
        ),
      );
      await session.set(
        Object.fromEntries(
          Object.entries(values).filter(([key]) => ephemeral(key)),
        ),
      );
    },
  };
  const c = vm.createContext({
    chrome: {
      storage: {
        local,
        session,
        onChanged: { addListener: (f) => listeners.push(f) },
      },
      runtime: {
        id: "jobs",
        onMessage: { addListener: (f) => messageListeners.push(f) },
      },
      alarms: { onAlarm: { addListener() {} } },
    },
    console,
    URLSearchParams,
    Date,
    structuredClone,
    setTimeout: () => 0,
    clearTimeout() {},
    JobsResponseScope: { ready: Promise.resolve() },
    JobsRequests: {
      ready: Promise.resolve(),
      profileRequest: async ({ path }) =>
        path === "/api/extension/profiles"
          ? [
              { id, profileName: "Newgrad" },
              { id: intern, profileName: "Intern" },
            ]
          : {
              id: path.includes(intern) ? intern : id,
              profile: profileById[path.includes(intern) ? intern : id] || {
                profileName: path.includes(intern) ? "Intern" : "Newgrad",
              },
              last_sync: "2026-09-17T00:00:00Z",
            },
      managementRequest: async (method, body, selection) => {
        if (offline) throw Error("offline");
        requests.push({
          method,
          body: structuredClone(body),
          selection: structuredClone(selection),
        });
        if (method === "POST") {
          for (const item of body.changes) {
            if ((server[item.key]?.revision || 0) !== item.revision)
              throw Error("Conflict");
            server[item.key] = {
              value: structuredClone(item.value),
              revision: item.revision + 1,
            };
          }
          if (race) {
            const f = race;
            race = undefined;
            await f(area);
          }
        }
        const result = structuredClone(server);
        return method === "GET" && selection
          ? Object.fromEntries(
              Object.entries(result).filter(
                ([key, doc]) =>
                  selection.keys.includes(key) &&
                  selection.since[key] !== doc.revision,
              ),
            )
          : result;
      },
    },
  });
  vm.runInContext(source, c);
  return {
    get data() {
      return { ...durable, ...transient };
    },
    local: durable,
    session: transient,
    server,
    requests,
    area,
    sync: c.JobsManagementSync.sync,
    // A runtime message as the worker receives it; resolves with the reply.
    message: (message, sender = { id: "jobs" }) =>
      new Promise((resolve) =>
        messageListeners.forEach((f) => f(message, sender, resolve)),
      ),
    profiles: c.JobsManagementSync.profiles,
    forProfile: c.JobsManagementSync.forProfile,
    localArea: local,
    sessionArea: session,
    prune: c.JobsDocumentStore.pruneResponses,
    commit: c.JobsDocumentStore.commit,
    pending: c.JobsDocumentStore.hasPendingResponses,
    prepareConnectionChange: c.JobsManagementSync.prepareConnectionChange,
    privateSession: c.JobsPrivateSession,
    transport: c.JobsRequests,
    offline: (v) => {
      offline = v;
    },
    race: (f) => {
      race = f;
    },
  };
}
const saved = (key, response) => ({
  key,
  keywords: [key.toLowerCase()],
  appearances: 1,
  fromAutofill: false,
  response,
});

test("a late Profile list or saved-answer sync cannot restore session facts after connection reset", async () => {
  for (const source of ["profiles", "answers"]) {
    const h = harness();
    const held = Promise.withResolvers(),
      called = Promise.withResolvers();
    h.transport[
      source === "profiles" ? "profileRequest" : "managementRequest"
    ] = () => {
      called.resolve();
      return held.promise;
    };
    const pending = source === "profiles" ? h.profiles() : h.sync();
    await called.promise;
    await h.privateSession.clear();
    held.resolve(
      source === "profiles"
        ? [{ id, profileName: "Old connection" }]
        : {
            ["jobsResponses:" + id]: {
              value: [saved("Private question", "PRIVATE")],
              revision: 1,
            },
          },
    );
    if (source === "profiles") await assert.rejects(pending, /连接已改变/);
    else assert.equal((await pending).ok, false);
    assert.equal(h.session.jobsProfilesList, undefined);
    assert.equal(h.session.jobsManagementBaseV1, undefined);
    assert.equal(h.session["jobsResponses:" + id], undefined);
  }
});

test("closing an offline page preserves unacknowledged edits, prevents silent disconnect loss and releases them after acknowledgement", async () => {
  const key = "jobsResponses:" + id,
    original = saved("Question", "Old confirmed"),
    edited = saved("Question", "New draft");
  const h = harness(
    {
      [key]: [original],
      jobsManagementBaseV1: { [key]: { value: [original], revision: 1 } },
    },
    { [key]: { value: [original], revision: 1 } },
  );
  await h.area.set({ [key]: [edited] });
  delete h.session.profile_1;
  h.offline(true);
  await h.prune();
  assert.deepEqual(h.session[key], [edited]);
  assert.equal(await h.pending(), true);
  await assert.rejects(h.prepareConnectionChange(), /尚未同步/);
  assert.deepEqual(h.session[key], [edited]);
  h.offline(false);
  await h.prepareConnectionChange();
  assert.deepEqual(h.server[key].value, [edited]);
  assert.equal(h.session[key], undefined);
  assert.equal(h.session.jobsManagementBaseV1[key], undefined);
  assert.equal(await h.pending(), false);
});

async function holdSync(h, method, storage = h.sessionArea) {
  const target = method === "set" ? storage : h.transport;
  const original = target[method];
  const held = Promise.withResolvers(),
    started = Promise.withResolvers();
  target[method] = async (...args) => {
    if (
      args[0] === "GET" ||
      args[0].jobsManagementBaseV1 ||
      args[0].jobsManagementStatus
    ) {
      target[method] = original;
      started.resolve();
      await held.promise;
    }
    return original(...args);
  };
  const existing = h.sync();
  await started.promise;
  return { existing, release: held.resolve };
}

for (const method of ["managementRequest", "set"])
  test(`a tab rebound during ${method} obtains only its new Profile's saved answers`, async () => {
    const key = "jobsResponses:" + id,
      prior = "jobsResponses:" + intern;
    const h = harness(
      {},
      {
        [key]: { value: [saved("question", "Current")], revision: 1 },
        [prior]: { value: [saved("question", "Previous")], revision: 1 },
      },
    );
    delete h.session.profile_1;
    const { existing, release } = await holdSync(h, method);
    const stale = h.forProfile(intern);
    h.session.profile_2 = { id, profile: {} };
    const binding = h.forProfile(id);
    release();
    assert.equal((await existing).hydratedProfiles.length, 0);
    assert.equal((await stale).ok, false);
    assert.equal((await binding).ok, true);
    assert.equal(h.session[key][0].response, "Current");
    assert.equal(h.session[prior], undefined);
    assert.equal(h.session.jobsManagementBaseV1[prior], undefined);
    assert.deepEqual(
      h.requests
        .filter((r) => r.method === "GET")
        .map((r) =>
          r.selection.keys.filter((k) => k.startsWith("jobsResponses:")),
        ),
      [[prior], [key]],
    );
  });

test("sync publishes current documents without uploading credentials or rewriting retired application lists", async () => {
  const initial = [row("Software Intern"), row("Software Engineer")],
    key = "jobsResponses:" + id;
  const h = harness({
    appliedList: initial,
    [key]: [saved("team", "Fixture team")],
    jobsSyncV1: { token: "PRIVATE" },
    autofillAccount: { accountPassword: "PRIVATE" },
  });
  assert.equal((await h.sync()).ok, true);
  assert.deepEqual(h.data.appliedList, initial);
  assert.equal(h.server.appliedList, undefined);
  assert.equal(h.data.jobsManagementBeforeMigrationV1, undefined);
  assert.deepEqual(h.server[key].value, [saved("team", "Fixture team")]);
  assert.equal(h.local[key], undefined);
  assert.equal(h.local.jobsManagementBaseV1, undefined);
  assert.deepEqual(h.session[key], h.server[key].value);
  assert(!JSON.stringify(h.requests).includes("PRIVATE"));
});

test("offline edit survives worker restart and merges independent website edits without deletion", async () => {
  const key = "jobsResponses:" + id,
    first = saved("a", "First"),
    local = saved("local", "Local"),
    website = saved("website", "Website");
  const h = harness({ [key]: [first] });
  await h.sync();
  h.offline(true);
  await h.area.set({ [key]: [first, local] });
  const failed = await h.sync();
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "offline");
  assert.equal(h.data.jobsManagementStatus.state, "error");
  const remote = structuredClone(h.server);
  remote[key].value.push(website);
  remote[key].revision++;
  const restart = harness(h.data, remote);
  await restart.sync();
  assert.equal(restart.data[key].length, 3);
  assert.equal(restart.server[key].value.length, 3);
  assert.equal(restart.local[key], undefined);
});

test("conflicting same-answer edits preserve local, remote and last acknowledged state", async () => {
  const key = "jobsResponses:" + id;
  const h = harness({
    [key]: [
      {
        key: "a",
        response: "Before",
        keywords: ["a"],
        appearances: 1,
        fromAutofill: false,
      },
    ],
  });
  await h.sync();
  await h.area.set({
    [key]: [
      {
        key: "a",
        response: "Local",
        keywords: ["a"],
        appearances: 1,
        fromAutofill: false,
      },
    ],
  });
  h.server[key].value[0].response = "Remote";
  h.server[key].revision++;
  await h.sync();
  assert.equal(h.data.jobsManagementStatus.state, "error");
  assert.equal(h.data[key][0].response, "Local");
  assert.equal(h.server[key].value[0].response, "Remote");
});

test("a corrupt list container is preserved and cannot erase the cloud list or block other documents", async () => {
  const key = "jobsResponses:" + id,
    broken = { unexpected: "legacy format" },
    good = {
      key: "valid",
      keywords: ["valid"],
      appearances: 1,
      response: "Valid",
      fromAutofill: false,
    };
  const h = harness(
    { [key]: broken, settings: { fixture: 17 } },
    { [key]: { value: [good], revision: 4 } },
  );
  assert.equal((await h.sync()).ok, true);
  assert.deepEqual(h.data[key], broken);
  assert.deepEqual(h.server[key].value, [good]);
  assert.equal(h.server[key].revision, 4);
  assert.equal(h.server.settings.value.fixture, 17);
});

test("a save arriving during final sync commit queues behind it and cannot be lost", async () => {
  const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    key = "jobsResponses:" + id;
  const initial = {
    origin: "person",
    question: "Initial question",
    response: "A",
    keywords: ["initial"],
    key: "initial",
    appearances: 1,
  };
  const remoteAdded = {
    origin: "person",
    question: "Remote question",
    response: "B",
    keywords: ["remote"],
    key: "remote",
    appearances: 1,
  };
  const data = {
    profile_1: { id, profile: {} },
    [key]: [initial],
    jobsManagementBaseV1: { [key]: { value: [initial], revision: 1 } },
    jobsManagementBeforeMigrationV1: {},
  };
  const remote = { [key]: { value: [initial, remoteAdded], revision: 2 } };
  let paused, release;
  const atCommit = new Promise((resolve) => (paused = resolve)),
    gate = new Promise((resolve) => (release = resolve));
  const area = {
    getKeys: async () => Object.keys(data),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete data[key];
    },
    get: async (keys) =>
      keys === null
        ? structuredClone(data)
        : Object.fromEntries(
            [keys].flat().map((k) => [k, structuredClone(data[k])]),
          ),
    set: async (values) => {
      if (values.jobsManagementBaseV1) {
        paused();
        await gate;
      }
      Object.assign(data, structuredClone(values));
    },
  };
  const c = vm.createContext({
    readOperator: async () => ({ mode: "person", epoch: "fixture" }),
    chrome: {
      storage: { local: area, session: area, onChanged: { addListener() {} } },
      runtime: { id: "audit", onMessage: { addListener() {} } },
      alarms: { onAlarm: { addListener() {} } },
    },
    Date,
    URLSearchParams,
    structuredClone,
    setTimeout: () => 0,
    clearTimeout() {},
    JobsResponseScope: {
      ready: Promise.resolve(),
      storageKey: async () => key,
      scopeFor: () => ({}),
    },
    JobsRequests: {
      ready: Promise.resolve(),
      profileRequest: async () => [],
      managementRequest: async () => structuredClone(remote),
    },
  });
  vm.runInContext(source, c);
  const sync = c.JobsManagementSync.sync();
  await Promise.race([
    atCommit,
    sync.then(() => {
      throw Error(
        "Sync completed before reaching the commit barrier: " +
          JSON.stringify(data.jobsManagementStatus),
      );
    }),
  ]);
  const save = c.saveResponses(
    [
      {
        origin: "person",
        operatorEpoch: "fixture",
        question: "New local response",
        response: "C",
      },
    ],
    { id: "audit", tab: { id: 1 } },
  );
  release();
  await Promise.all([sync, save]);
  assert.deepEqual(
    new Set(data[key].map((row) => row.response)),
    new Set(["A", "B", "C"]),
  );
});
