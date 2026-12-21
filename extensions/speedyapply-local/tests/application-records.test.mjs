import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
const source = await fixtureSource(["job-match", "submission-background"], {
  start: ["initializeSubmissionBackground"],
  doubles: {
    "tab-profiles": ["JobsTabProfiles"],
    sync: ["JobsSync"],
    "sync-requests": ["JobsRequests"],
  },
});
const url =
  "https://jobs.ashbyhq.com/example/00000000-0000-4000-8000-000000000001/application";
function guardFixture(local = {}, options = {}) {
  local["jobsOperator:1"] ??= { mode: "person", epoch: "fixture" };
  let listener;
  const events = [];
  let writeFails = false,
    recordFails = false;
  const chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    storage: {
      local: {
        get: async () => structuredClone(local),
        set: async (value) => {
          if (writeFails) throw Error("Storage unavailable");
          Object.assign(local, structuredClone(value));
        },
      },
    },
    tabs: {
      sendMessage: async (tabId, message, target) => {
        options.checks?.push(target.documentId);
        return {
          active: true,
          url: options.pages?.[tabId] || options.liveUrl || url,
        };
      },
    },
  };
  const context = vm.createContext({
    chrome,
    crypto: webcrypto,
    URL,
    Date,
    JobsTabProfiles: {
      verify: async () => {
        if (options.profileInvalid) throw Error("Profile changed");
        return options.profile || { id: "profile-id", profileName: "Profile" };
      },
    },
    JobsRequests: {
      resolveJob:
        options.resolveJob ??
        (async () =>
          options.prior === undefined
            ? { state: "unmatched", application: null }
            : options.prior),
    },
    JobsSync: {
      record: async (app, source) => {
        if (recordFails) throw Error("Event outbox unavailable");
        events.push({ app, source });
      },
    },
  });
  vm.runInContext(source, context);
  const sender = {
    id: "jobs",
    documentId: "doc-1",
    tab: { id: 1, title: "Engineer" },
    url: options.createdUrl || url,
  };
  const request = (type, extra = {}, origin = sender) =>
    new Promise((resolve) =>
      listener({ type, url, actorEpoch: "fixture", ...extra }, origin, resolve),
    );
  return {
    local,
    events,
    request,
    key: context.JobsJobMatch.key,
    sender,
    writeFails: (value) => (writeFails = value),
    recordFails: (value) => (recordFails = value),
  };
}
test("missing or outdated operator epochs cannot borrow a later hand-back", async () => {
  const h = guardFixture();
  for (const actorEpoch of [undefined, "earlier"]) {
    const reply = await h.request("jobs:submission-prepare", { actorEpoch });
    assert.match(reply.error, /本人/);
  }
  assert.equal(h.local.jobsSubmissionGuardsV1, undefined);
});
test("simultaneous submit contenders produce one recoverable guard", async () => {
  const h = guardFixture(),
    results = await Promise.all([
      h.request("jobs:submission-prepare"),
      h.request("jobs:submission-prepare"),
    ]);
  assert.equal(results.filter((row) => row.data?.id).length, 1);
  assert.equal(Object.keys(h.local.jobsSubmissionGuardsV1).length, 1);
});
test("a verified alias remains protected across restart even if a later response lacks the other key", async () => {
  const alias = url.replace("/example/", "/organization/");
  const h = guardFixture(
    {},
    {
      resolveJob: async () => ({
        state: "matched",
        identity_job_keys: [url, alias].map(h.key),
      }),
    },
  );
  assert((await h.request("jobs:submission-prepare")).data.id);
  const other = guardFixture(h.local, { createdUrl: alias, liveUrl: alias });
  assert.equal(
    (await other.request("jobs:submission-prepare", { url: alias })).code,
    "submission_pending",
  );
  assert.equal(Object.keys(h.local.jobsSubmissionGuardsV1).length, 1);
});

test("a document or Profile replaced during remote identity lookup cannot leave a preparation", async () => {
  for (const change of [
    { liveUrl: url.replace("0001/application", "0002/application") },
    { profileInvalid: true },
  ]) {
    const options = {
      resolveJob: async () => {
        Object.assign(options, change);
        return { state: "unmatched" };
      },
    };
    const h = guardFixture({}, options);
    assert.match((await h.request("jobs:submission-prepare")).error, /changed/);
    assert.equal(h.local.jobsSubmissionGuardsV1, undefined);
  }
});

test("event or storage failure cannot clear a guard or enable replay", async () => {
  const h = guardFixture(),
    id = (await h.request("jobs:submission-prepare")).data.id;
  h.recordFails(true);
  assert.match(
    (await h.request("jobs:submission-attempted", { id })).error,
    /outbox/,
  );
  assert.match((await h.request("jobs:submission-prepare")).error, /待核实/);
  const unavailable = guardFixture();
  unavailable.writeFails(true);
  assert.match(
    (await unavailable.request("jobs:submission-prepare")).error,
    /Storage/,
  );
  assert.equal(unavailable.events.length, 0);
});

test("unavailable history prevents a fresh local submit", async () => {
  const h = guardFixture({}, { prior: null });
  assert.match((await h.request("jobs:submission-prepare")).error, /无法核对/);
});

test("manual validation and explicit intent IDs cannot cross document ownership", async () => {
  const h = guardFixture(),
    rootId = (await h.request("jobs:submission-prepare")).data.id,
    sender = { ...h.sender, documentId: "doc-2" };
  assert.match(
    (
      await h.request(
        "jobs:submission-observed",
        { validationError: true },
        sender,
      )
    ).error,
    /No executed/,
  );
  const childId = (await h.request("jobs:submission-observed", {}, sender)).data
    .id;
  for (const [type, extra, origin] of [
    ["jobs:submission-validation-error", { id: rootId }, sender],
    ["jobs:submission-observed", { id: rootId, validationError: true }, sender],
    ["jobs:submission-attempted", { id: childId }, h.sender],
  ])
    assert.match((await h.request(type, extra, origin)).error, /guard changed/);
  assert.equal(h.events.length, 1);
  assert.equal(
    (
      await h.request(
        "jobs:submission-validation-error",
        { id: childId },
        sender,
      )
    ).data.ok,
    true,
  );
  assert.equal(h.events[1].source.eventId, childId + "-validation");
  assert.equal(
    (
      await h.request(
        "jobs:submission-observed",
        { validationError: true },
        sender,
      )
    ).data.id,
    childId,
  );
  assert.equal(h.events.length, 2);
});
