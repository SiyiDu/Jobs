import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { readModule, readTestModule } from "./helpers/module-source.mjs";
const modules = await Promise.all(
  ["job-match-rules", "job-match", "submission-background"].map((name) =>
    readModule(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const url =
  "https://jobs.ashbyhq.com/example/00000000-0000-4000-8000-000000000001/application";
function guardFixture(local = {}, options = {}) {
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
  modules.forEach((source) => vm.runInContext(source, context));
  const sender = {
    id: "jobs",
    documentId: "doc-1",
    tab: { id: 1, title: "Engineer" },
    url: options.createdUrl || url,
  };
  const request = (type, extra = {}, origin = sender) =>
    new Promise((resolve) =>
      listener({ type, url, ...extra }, origin, resolve),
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
test("preparing a submit creates protection but no executed event; duplicate tabs and restart stay blocked", async () => {
  const h = guardFixture(),
    first = await h.request("jobs:submission-prepare");
  assert(first.data.id);
  assert.equal(h.events.length, 0);
  assert.match((await h.request("jobs:submission-prepare")).error, /待核实/);
  assert.match(
    (
      await h.request(
        "jobs:submission-prepare",
        {},
        { ...h.sender, tab: { id: 2 }, documentId: "doc-2" },
      )
    ).error,
    /待核实/,
  );
  const restarted = guardFixture(h.local);
  const retry = await restarted.request("jobs:submission-prepare");
  assert.match(retry.error, /待核实/);
  assert.equal(retry.code, "submission_pending");
  assert.equal(restarted.events.length, 0);
});
test("a History API move to another company path is confirmed by the sending document", async () => {
  // The document was created at /company-slug/job; Ashby then replaced its
  // location with the organization path. Chrome keeps sender.url unchanged.
  const createdUrl = url.replace("/example/", "/company-slug/"),
    checks = [];
  const h = guardFixture({}, { createdUrl, checks });
  const id = (await h.request("jobs:submission-prepare")).data.id;
  assert(id);
  assert((await h.request("jobs:submission-attempted", { id })).data.ok);
  assert.equal(h.events.length, 1);
  assert(checks.length >= 2 && checks.every((doc) => doc === "doc-1"));
  // A document whose live location is another posting stays rejected.
  assert.match(
    (
      await guardFixture(
        {},
        {
          createdUrl,
          liveUrl: url.replace(/0001\/application$/, "0002/application"),
        },
      ).request("jobs:submission-prepare")
    ).error,
    /identity unavailable/,
  );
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
test("a slow job check lets other tabs prepare but cannot overwrite their guards or admit a verified alias", async () => {
  const held = Promise.withResolvers();
  const alias = url.replace("/example/", "/organization/");
  const other = url.replace("0001/application", "0002/application");
  const pages = { 1: url, 2: other, 3: alias };
  const h = guardFixture(
    {},
    {
      pages,
      resolveJob: async (page) => {
        if (page === url) await held.promise;
        return {
          state: "matched",
          identity_job_keys:
            page === other ? [h.key(page)] : [url, alias].map(h.key),
        };
      },
    },
  );
  const prepare = (id) =>
    h.request(
      "jobs:submission-prepare",
      { url: pages[id] },
      {
        ...h.sender,
        url: pages[id],
        tab: { id },
        documentId: "doc-" + id,
      },
    );
  const pending = Promise.all([1, 2, 3].map(prepare));
  await new Promise(setImmediate);
  const beforeRelease = structuredClone(h.local.jobsSubmissionGuardsV1);
  held.resolve();
  const [slow, independent, verified] = await pending;
  assert.equal(beforeRelease?.[h.key(other)]?.id, independent.data.id);
  assert.equal(beforeRelease?.[h.key(alias)]?.id, verified.data.id);
  assert.equal(slow.code, "submission_pending");
  assert.deepEqual(h.local.jobsSubmissionGuardsV1, beforeRelease);
  assert.equal(h.events.length, 0);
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

test("attempt and validation error use distinct event IDs; no preparation is misreported as an attempt", async () => {
  const h = guardFixture(),
    id = (await h.request("jobs:submission-prepare")).data.id;
  assert.match(
    (await h.request("jobs:submission-validation-error", { id })).error,
    /No executed/,
  );
  assert.equal(h.events.length, 0);
  const replies = await Promise.all([
    h.request("jobs:submission-attempted", { id }),
    h.request("jobs:submission-validation-error", { id }),
  ]);
  assert(replies.every((r) => r.data.ok));
  assert.deepEqual(
    h.events.map((row) => row.source.proof),
    ["submit_attempt", "submit_validation_error"],
  );
  assert.notEqual(h.events[0].source.eventId, h.events[1].source.eventId);
  assert(
    Object.values(h.local.jobsSubmissionGuardsV1).every(
      (row) => row.state === "validation_error",
    ),
  );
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
test("a replaced document, changed Profile and foreign sender cannot prepare or acknowledge a submit", async () => {
  for (const [options, reason] of [
    [{ liveUrl: "https://jobs.ashbyhq.com/other/job" }, /changed/],
    [{ profileInvalid: true }, /Profile changed/],
  ]) {
    const h = guardFixture({}, options);
    assert.match((await h.request("jobs:submission-prepare")).error, reason);
  }
  const h = guardFixture();
  const foreign = { ...h.sender, id: "foreign" };
  assert.match(
    (await h.request("jobs:submission-prepare", {}, foreign)).error,
    /document required/,
  );
  const id = (await h.request("jobs:submission-prepare")).data.id;
  const replacement = { ...h.sender, documentId: "replacement" };
  assert.match(
    (await h.request("jobs:submission-attempted", { id }, replacement)).error,
    /guard changed/,
  );
  assert.equal(h.events.length, 0);
});
test("native worker preserves phase proof and reports event persistence failure without maintaining a second application list", async () => {
  const source = await readTestModule("source/background-api.js"),
    events = [];
  let fail = false;
  const context = vm.createContext({
    URL,
    Date,
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener() {} },
        onConnect: { addListener() {} },
      },
      storage: {
        local: {
          get: async () => ({}),
          set: async () => {
            throw Error("Application lists must remain server-owned");
          },
        },
      },
    },
    JobsTabProfiles: {
      ensure: async () => ({ id: "profile", profileName: "Profile" }),
    },
    JobsSync: {
      record: async (...args) => {
        if (fail) throw Error("Outbox failed");
        events.push(args);
      },
    },
  });
  vm.runInContext(source, context);
  const sender = { id: "jobs", url, tab: { id: 1, title: "Engineer" } };
  assert(
    (
      await context.handle(
        {
          type: "saveApplication",
          jobLink: url,
          jobsSyncProof: "ats_confirmation",
        },
        sender,
      )
    ).ok,
  );
  assert.equal(events[0][1].proof, "ats_confirmation");
  assert.equal(events[0][1].profileId, "profile");
  await context.handle(
    {
      type: "saveApplication",
      jobLink: url,
      jobTitle: "",
      jobsSyncProof: "ats_confirmation",
    },
    { ...sender, tab: { id: 1, title: "Thank you for applying" } },
  );
  assert.equal(
    events[1][0].jobTitle,
    "",
    "an explicitly titleless receipt preserves existing server metadata",
  );
  fail = true;
  await assert.rejects(
    context.handle({ type: "saveApplication" }, sender),
    /Outbox failed/,
  );
  await assert.rejects(
    context.handle({ type: "saveApplication" }, { ...sender, id: "foreign" }),
    /Application tab required/,
  );
});

test("unavailable history prevents a fresh local submit", async () => {
  const h = guardFixture({}, { prior: null });
  assert.match((await h.request("jobs:submission-prepare")).error, /无法核对/);
});

for (const confirmed of [false, true])
  test(`duplicate submission reports its receipt certainty: ${confirmed}`, async () => {
    const h = guardFixture(
      {},
      {
        prior: {
          state: "matched",
          application: { submitted: true, confirmed },
        },
      },
    );
    const reply = await h.request("jobs:submission-prepare");
    assert.match(reply.error, /已有提交记录/);
    assert.equal(
      reply.code,
      confirmed ? "submission_confirmed" : "submission_pending",
    );
    assert.equal(reply.data, undefined);
    assert.equal(h.events.length, 0);
    assert.equal(h.local.jobsSubmissionGuardsV1, undefined);
  });

test("a manual child intent is durable before outbox failure and retains its identity on worker retry", async () => {
  const h = guardFixture(),
    rootId = (await h.request("jobs:submission-prepare")).data.id,
    key = Object.keys(h.local.jobsSubmissionGuardsV1)[0],
    root = structuredClone(h.local.jobsSubmissionGuardsV1[key]),
    sender = { ...h.sender, documentId: "doc-2", tab: { id: 2 } };
  h.recordFails(true);
  assert.match(
    (await h.request("jobs:submission-observed", {}, sender)).error,
    /outbox/,
  );
  const child = h.local.jobsSubmissionGuardsV1[key].observed["doc-2"];
  assert.notEqual(child.id, rootId);
  assert.equal(child.state, "prepared");
  assert.equal(h.events.length, 0);
  const restarted = guardFixture(h.local);
  assert.equal(
    (await restarted.request("jobs:submission-observed", {}, sender)).data.id,
    child.id,
  );
  assert.equal(restarted.events.length, 1);
  assert.equal(restarted.events[0].source.eventId, child.id);
  assert.equal(
    (await restarted.request("jobs:submission-observed", {}, sender)).data.id,
    child.id,
  );
  assert.equal(restarted.events.length, 1);
  const { observed, ...retained } = h.local.jobsSubmissionGuardsV1[key];
  assert.deepEqual(retained, root);
  assert.equal(observed["doc-2"].state, "attempted");
  assert.match(
    (await restarted.request("jobs:submission-prepare", {}, sender)).error,
    /待核实/,
  );
});

test("new manual documents cannot borrow an earlier Profile or record before their child guard persists", async () => {
  const h = guardFixture();
  await h.request("jobs:submission-prepare");
  const original = structuredClone(h.local),
    sender = { ...h.sender, documentId: "doc-2" };
  for (const options of [
    { profileInvalid: true },
    { liveUrl: "https://jobs.ashbyhq.com/other/job" },
  ]) {
    const invalid = guardFixture(h.local, options);
    assert.match(
      (await invalid.request("jobs:submission-observed", {}, sender)).error,
      /changed/,
    );
    assert.equal(invalid.events.length, 0);
    assert.deepEqual(h.local, original);
  }
  h.writeFails(true);
  assert.match(
    (await h.request("jobs:submission-observed", {}, sender)).error,
    /Storage/,
  );
  assert.equal(h.events.length, 0);
  assert.deepEqual(h.local, original);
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

test("a stored manual child cannot retry an event under a replacement Profile", async () => {
  const h = guardFixture();
  await h.request("jobs:submission-prepare");
  const sender = { ...h.sender, documentId: "doc-2" };
  h.recordFails(true);
  await h.request("jobs:submission-observed", {}, sender);
  const original = structuredClone(h.local),
    restarted = guardFixture(h.local, {
      profile: { id: "replacement", profileName: "Replacement" },
    });
  assert.match(
    (await restarted.request("jobs:submission-observed", {}, sender)).error,
    /Profile changed/,
  );
  assert.deepEqual(h.local, original);
  assert.equal(restarted.events.length, 0);
});
