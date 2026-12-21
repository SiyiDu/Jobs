import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID, webcrypto } from "node:crypto";

const source = await fixtureSource(
  ["sync", "sync-requests", "private-session"],
  {
    start: ["initializeSync"],
    doubles: {
      "management-sync": ["JobsManagementSync"],
      "document-store": ["JobsDocumentStore"],
    },
  },
);
const submissionSource = await fixtureSource(["submission-background"], {
  start: ["initializeSubmissionBackground"],
  doubles: {
    sync: ["JobsSync"],
    "tab-profiles": ["JobsTabProfiles"],
    "sync-requests": ["JobsRequests"],
  },
});

const origin = "https://jobs.siyidu.com",
  url = "https://jobs.ashbyhq.com/acme/11111111-2222-3333-4444-555555555555";
const app = {
  jobLink: url + "?token=secret&email=private&embed=true",
  jobTitle: "Engineer",
  companyName: "Acme",
  status: "applied",
  profileName: "Private",
  resumeData: "private",
};
const sourceInfo = { url: url + "/application", proof: "ats_confirmation" };

test("two observers of one receipt deduplicate even when their captured titles differ", async () => {
  const h = harness();
  assert.equal(await h.api.record(app, sourceInfo), true);
  assert.equal(await h.api.record({ ...app, jobTitle: "" }, sourceInfo), true);
  assert.equal(
    (await h.chrome.storage.local.get()).jobsSyncV1.outbox.length,
    1,
  );
});
test("receipt-only cross-host redirects retain strong proof only for the exact observed job and recent attempt", async () => {
  const original = "https://jobs.intuit.com/job/location/engineer/123/987654",
    receipt =
      "https://intuit.avature.net/externalCareers/ApplicationComplete?jobId=456";
  for (const variant of [
    "matching",
    "no-attempt",
    "wrong-target",
    "expired",
    "other-tenant",
  ]) {
    const session = {
      "jobsTabSubmit:7": {
        jobUrl: original,
        at: Date.now(),
        id: "fixture-attempt",
      },
      "jobsReceiptContext:7": {
        jobUrl: original,
        at: Date.now(),
        targetUrl: "https://intuit.avature.net/externalCareers/JobDetail/456",
      },
    };
    if (variant === "no-attempt") delete session["jobsTabSubmit:7"];
    if (variant === "wrong-target")
      session["jobsReceiptContext:7"].targetUrl = session[
        "jobsReceiptContext:7"
      ].targetUrl.replace("456", "789");
    if (variant === "expired") session["jobsTabSubmit:7"].at -= 31 * 60 * 1000;
    const h = harness({}, undefined, undefined, session);
    await h.api.record(
      { status: "applied", jobLink: original },
      {
        url:
          variant === "other-tenant"
            ? receipt.replace("intuit.avature.net", "other.avature.net")
            : receipt,
        tabId: 7,
        proof: "ats_confirmation",
      },
    );
    assert.equal(
      (await h.chrome.storage.local.get()).jobsSyncV1.outbox[0].payload.proof,
      variant === "matching" ? "ats_confirmation" : "tracker_record",
      variant,
    );
  }
});

test("known receipt routes cannot confirm a different job on the same host", async () => {
  for (const [
    receipt,
    posting,
    other,
    needsAttempt,
    attemptedUrl = posting,
  ] of [
    [
      "https://fixture.breezy.hr/p/abc123-engineer/apply/submitted",
      "https://fixture.breezy.hr/p/abc123-engineer",
      "https://fixture.breezy.hr/p/def456-engineer",
      true,
    ],
    [
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/1234567/success",
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/1234567",
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Other/publication/1234567",
    ],
    [
      "https://jobs.dayforcehcm.com/fixture/CANDIDATEPORTAL/jobs/123/apply/success",
      "https://jobs.dayforcehcm.com/en-US/fixture/CANDIDATEPORTAL/jobs/123",
      "https://jobs.dayforcehcm.com/en-US/fixture/CANDIDATEPORTAL/jobs/456",
      true,
    ],
    [
      "https://recruiting.paylocity.com/Recruiting/Jobs/Success/123",
      "https://recruiting.paylocity.com/Recruiting/Jobs/Details/123",
      "https://recruiting.paylocity.com/Recruiting/Jobs/Details/456",
      true,
      "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/123",
    ],
    [
      "https://fixture.avature.net/careers/ApplicationComplete?jobId=123",
      "https://fixture.avature.net/careers/JobDetail/123",
      "https://fixture.avature.net/careers/JobDetail/456",
    ],
    [
      "https://sjobs.brassring.com/TGnewUI/confirm?partnerid=123&siteid=456&jobid=789",
      "https://sjobs.brassring.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=123&siteid=456&PageType=JobDetails&jobid=789",
      "https://sjobs.brassring.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=321&siteid=456&PageType=JobDetails&jobid=789",
    ],
  ]) {
    for (const jobLink of [posting, other]) {
      const h = harness(
        {},
        undefined,
        undefined,
        needsAttempt
          ? {
              "jobsTabSubmit:7": {
                jobUrl: attemptedUrl,
                at: Date.now(),
                id: "matching-attempt",
              },
            }
          : {},
      );
      await h.api.record(
        { status: "applied", jobLink },
        { url: receipt, tabId: 7, proof: "ats_confirmation" },
      );
      assert.equal(
        (await h.chrome.storage.local.get()).jobsSyncV1.outbox[0].payload.proof,
        jobLink === posting ? "ats_confirmation" : "tracker_record",
        receipt + " -> " + jobLink,
      );
    }
  }
});

function harness(initial = {}, respond, privateConnection, session = {}) {
  let storage = structuredClone(initial),
    listener,
    alarms = [],
    tabCreated,
    tabUpdated,
    tabRemoved;
  const requests = [],
    announced = [];
  const chrome = {
    runtime: {
      id: "ccohapahbamkcbgkpegidkpknoeikiko",
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
    },
    storage: {
      local: {
        get: async () => structuredClone(storage),
        set: async (data) => {
          Object.assign(storage, structuredClone(data));
        },
      },
      session: {
        getKeys: async () => Object.keys(session),
        remove: async (keys) => {
          for (const key of [keys].flat()) delete session[key];
        },
        get: async () => structuredClone(session),
        set: async (data) => {
          Object.assign(session, structuredClone(data));
        },
      },
    },
    tabs: {
      query: async () => [{ id: 1 }],
      sendMessage: async (id, msg) => announced.push(msg),
      onCreated: {
        addListener: (f) => {
          tabCreated = f;
        },
      },
      onUpdated: {
        addListener: (f) => {
          tabUpdated = f;
        },
      },
      onRemoved: {
        addListener: (f) => {
          tabRemoved = f;
        },
      },
    },
    alarms: {
      create: (name, value) => alarms.push([name, value]),
      onAlarm: { addListener() {} },
    },
  };
  const context = vm.createContext({
    chrome,
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    URL,
    AbortSignal,
    Date,
    console,
    setTimeout: (fn) => setTimeout(fn, 0),
    fetch: async (path, options) => {
      requests.push({ path, options });
      if (respond) return respond(path, options);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          event_id: JSON.parse(options.body).event_id,
          state: "submitted",
          retryable: false,
        }),
      };
    },
  });
  context.JobsManagementSync = { profiles() {} };
  context.JobsDocumentStore = {};
  vm.runInContext(source, context);
  const message = (msg, sender = { url: origin + "/", tab: { id: 1 } }) =>
    new Promise((resolve) => listener(msg, sender, resolve));
  return {
    context,
    chrome,
    api: { ...context.JobsSync, ...context.JobsRequests },
    clearSession: () => context.JobsPrivateSession.clear(),
    clock: (stamp) => {
      context.Date = class extends Date {
        constructor(value = stamp) {
          super(value);
        }
        static now() {
          return stamp;
        }
      };
    },
    installManagement: (management) => {
      Object.assign(context.JobsManagementSync, management);
      context.JobsDocumentStore.pendingSnapshot = management.pendingSnapshot;
    },
    message,
    requests,
    announced,
    alarms,
    state: () => storage.jobsSyncV1,
    local: () => structuredClone(storage),
    set: (data) => {
      storage.jobsSyncV1 = data;
    },
    created: (tab) => tabCreated(tab),
    updated: (tab) => tabUpdated(tab.id, { url: tab.url }, tab),
    removed: (id) => tabRemoved(id),
  };
}
const connected = () => ({
  jobsSyncV1: { deviceId: randomUUID(), token: "a".repeat(64), outbox: [] },
});

for (const phase of ["state read", "tab binding"])
  test(`an attempt cannot enter a replacement connection during its ${phase}`, async () => {
    const h = harness(connected());
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers(),
      area =
        phase === "state read"
          ? h.chrome.storage.local
          : h.chrome.storage.session,
      get = area.get;
    let first = true;
    area.get = async (...args) => {
      if (first) {
        first = false;
        entered.resolve();
        await release.promise;
      }
      return get(...args);
    };
    const pending = h.api.record(app, {
      ...sourceInfo,
      proof: "submit_attempt",
      tabId: 2,
      profileId: "old-profile",
    });
    await entered.promise;
    await h.clearSession();
    const replacement = {
      ...connected().jobsSyncV1,
      token: "b".repeat(64),
      outbox: [],
      seen: {},
    };
    h.set(replacement);
    release.resolve();
    await assert.rejects(pending, /连接已改变/);
    assert.deepEqual(h.state(), replacement);
    assert.equal(h.requests.length, 0);
  });

test("disconnect and changed grants clear private session facts while retaining submission protection and reject old replies", async () => {
  for (const reconnect of [false, true]) {
    const initial = connected();
    initial.jobsSyncV1.profileToken = "b".repeat(64);
    const session = {
      jobsProfilesCache: { private: "PRIVATE" },
      profile_4: { profile: "PRIVATE" },
      jobsManagementBaseV1: { value: "PRIVATE" },
      jobsDiagnosticsV1: { value: "PRIVATE" },
      jobsBrowserControlV1: { results: "PRIVATE" },
      ["jobsResponses:profile"]: ["PRIVATE"],
      unrelated: "retain",
    };
    let release, started;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const called = new Promise((resolve) => {
      started = resolve;
    });
    const h = harness(
      initial,
      async () => {
        started();
        return held;
      },
      undefined,
      session,
    );
    const pending = h.api.profileRequest({
      path: "/api/extension/profiles",
      method: "GET",
    });
    await called;
    const reply = await h.message(
      reconnect
        ? { type: "jobs:sync-connect", token: "c".repeat(64) }
        : { type: "jobs:sync-disconnect" },
    );
    assert.equal(reply.ok, true);
    assert.deepEqual(session, { unrelated: "retain" });
    assert.equal(
      h.state().profileToken,
      undefined,
      "a changed connection cannot reuse the previous Profile grant",
    );
    release({
      ok: true,
      status: 200,
      json: async () => [{ id: "old", profile: "PRIVATE" }],
    });
    await assert.rejects(pending, /连接已改变/);
  }
});

test("AI task resumes after worker interruption without issuing a new model request ID", async () => {
  const initial = connected();
  initial.jobsSyncV1.profileToken = "b".repeat(64);
  const session = {},
    ids = [],
    payload = {
      profileId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
      profileVersion: "2026-09-20T00:00:00Z",
      prompt: "Availability?",
    };
  const response = (data) => ({
    ok: true,
    status: 200,
    json: async () => data,
  });
  const interrupted = harness(
    initial,
    async (path, options) => {
      if (options.method === "POST") {
        ids.push(JSON.parse(options.body).requestId);
        return response({ state: "pending" });
      }
      throw Error("worker interrupted");
    },
    undefined,
    session,
  );
  const stamp = Date.now();
  interrupted.clock(stamp);
  await assert.rejects(interrupted.api.generateAnswer(payload), /interrupted/);
  let polls = 0;
  const restart = harness(
    initial,
    async (path, options) => {
      if (options.method === "POST") {
        assert.equal(
          options.headers.Prefer,
          undefined,
          "resume keeps the immediate status check",
        );
        ids.push(JSON.parse(options.body).requestId);
        return response({ state: "pending" });
      }
      assert.equal(new URL(path).searchParams.get("id"), ids[0]);
      polls++;
      return response({
        state: "completed",
        result: { text: "Confirmed availability" },
      });
    },
    undefined,
    session,
  );
  restart.clock(stamp + 650000);
  assert.equal(
    (await restart.api.generateAnswer(payload)).text,
    "Confirmed availability",
  );
  assert.equal(ids[0], ids[1]);
  assert.equal(polls, 1);
  assert(!JSON.stringify(session).includes("Availability?"));
});

test("AI sends only the fixed Profile identity/version; private facts and attachments stay server-owned", async () => {
  const initial = connected();
  initial.jobsSyncV1.profileToken = "b".repeat(64);
  initial.settings = {
    premiumSettings: { responseContext: "PRIVATE legacy local facts" },
  };
  const h = harness(initial, () => ({
    ok: true,
    status: 200,
    json: async () => ({
      state: "completed",
      result: { text: "Fixture answer" },
    }),
  }));
  const profile = {
    profileName: "PRIVATE",
    contactData: { email: "private@example.test" },
    resumeData: { resumeBase64: "PRIVATE" },
  };
  await h.api.generateAnswer({
    profileId: "selected-intern",
    profileVersion: "2026-09-20T00:00:00Z",
    profile,
    responseContext: "PRIVATE stale caller facts",
    prompt: "Availability?",
  });
  const sent = JSON.parse(h.requests[0].options.body);
  assert.equal(sent.profileId, "selected-intern");
  assert.equal(sent.profileVersion, "2026-09-20T00:00:00Z");
  assert.equal(sent.profile, undefined);
  assert(!JSON.stringify(sent).includes("PRIVATE"));
  assert.equal(sent.responseContext, undefined);
  assert.equal(h.requests[0].options.headers["X-Jobs-Protocol"], "2");
  await assert.rejects(
    h.api.generateAnswer({ profile, prompt: "Unknown version" }),
    /版本不可用/,
  );
});

test("an old unauthorized response cannot clear credentials refreshed during the request", async () => {
  const initial = connected();
  initial.jobsSyncV1.profileToken = "b".repeat(64);
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness(initial, async () => {
    await waiting;
    return { ok: false, status: 401, json: async () => ({ error: "Expired" }) };
  });
  const pending = h.api.managementRequest("GET");
  await new Promise((resolve) => setImmediate(resolve));
  h.set({ ...h.state(), profileToken: "c".repeat(64) });
  release();
  await assert.rejects(pending, /连接已过期/);
  assert.equal(h.state().profileToken, "c".repeat(64));
});

test("offline queue survives worker restart, idempotency ID is unchanged", async () => {
  const h = harness(connected(), () => {
    throw Error("Offline");
  });
  await h.api.record(app, sourceInfo);
  await h.api.flush();
  const state = structuredClone(h.state());
  assert.equal(state.outbox.length, 1);
  assert.equal(state.outbox[0].attempts, 1);
  const event = state.outbox[0].payload.event_id;
  state.outbox[0].next = 0;
  const restarted = harness({ jobsSyncV1: state });
  await restarted.api.flush();
  assert.equal(JSON.parse(restarted.requests[0].options.body).event_id, event);
  assert.equal(restarted.state().outbox.length, 0);
});

test("concurrent local records are all preserved while network is offline", async () => {
  const h = harness({}, () => {
    throw Error("Offline");
  });
  await Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      h.api.record(
        {
          ...app,
          jobLink: url.slice(0, -2) + String(i).padStart(2, "0"),
          jobTitle: "Role " + i,
        },
        sourceInfo,
      ),
    ),
  );
  await h.api.flush();
  assert.equal(h.state().outbox.length, 15);
  assert.equal(
    new Set(h.state().outbox.map((x) => x.payload.event_id)).size,
    15,
  );
});

test("an acknowledged receipt ignored after owner undo is terminal and cannot retry", async () => {
  const h = harness(connected(), (_, o) => ({
    ok: true,
    status: 200,
    json: async () => ({
      event_id: JSON.parse(o.body).event_id,
      state: "ignored_after_undo",
      retryable: false,
    }),
  }));
  await h.api.record(app, sourceInfo);
  await h.api.flush();
  assert.equal(h.state().outbox.length, 0);
  assert.equal(h.state().error, "");
  await h.api.flush();
  assert.equal(h.requests.length, 1);
});

test("fresh safety lookups do not share any earlier request, including another safety lookup", async () => {
  const gate = Promise.withResolvers();
  const h = harness(connected(), async () => {
    await gate.promise;
    return { ok: true, json: async () => ({ state: "matched" }) };
  });
  const calls = [
    h.api.resolveJob(url),
    h.api.resolveJob(url),
    h.api.resolveJob(url, undefined, { fresh: true }),
    h.api.resolveJob(url, undefined, { fresh: true }),
  ];
  try {
    await new Promise(setImmediate);
    assert.equal(h.requests.length, 3);
  } finally {
    gate.resolve();
    const results = await Promise.allSettled(calls);
    assert(results.every((result) => result.status === "fulfilled"));
  }
});

const workdayB =
    "https://snapchat.wd1.myworkdayjobs.com/en-US/snap/job/Place/Engineer_R0046951-1",
  workdayKeys = ["R0046951", "R0046951-1"].map((id) =>
    JSON.stringify(["snapchat.wd1.myworkdayjobs.com", "workday", id]),
  );
async function submissionAliases(initial = {}, response) {
  let liveUrl;
  const h = harness(
    {
      ...connected(),
      "jobsOperator:2": { mode: "person", epoch: "fixture" },
      ...initial,
    },
    async () => ({
      ok: true,
      json: async () =>
        response
          ? response()
          : {
              state: "matched",
              application: { submitted: false },
              removal: { removed: false },
              identity_job_keys: workdayKeys,
            },
    }),
  );
  h.chrome.tabs.sendMessage = async () => ({ active: true, url: liveUrl });
  h.context.JobsTabProfiles = { verify: async () => ({ id: "synthetic" }) };
  vm.runInContext(submissionSource, h.context);
  return {
    ...h,
    prepare: (page = workdayB, extra = {}) => {
      liveUrl = page;
      return h.message(
        {
          type: "jobs:submission-prepare",
          url: page,
          actorEpoch: "fixture",
          ...extra,
        },
        {
          id: h.chrome.runtime.id,
          tab: { id: 2 },
          documentId: "synthetic-document",
          url: page,
        },
      );
    },
  };
}
for (const state of ["prepared", "attempted", "validation_error"])
  test(`fresh verified alias blocks a legacy ${state} guard before its server receipt`, async () => {
    const guards = {
      [workdayKeys[0]]: { id: "old-guard", state, documentId: "old-document" },
    };
    const h = await submissionAliases({ jobsSubmissionGuardsV1: guards });
    assert.match((await h.prepare()).error || "", /提交保护记录/);
    assert.deepEqual(h.local().jobsSubmissionGuardsV1, guards);
  });
test("manual observed clicks retain their own attempt even when an alias already has a guard", async () => {
  const guard = {
    id: "old-guard",
    state: "prepared",
    documentId: "old-document",
  };
  const h = await submissionAliases({
    jobsSubmissionGuardsV1: { [workdayKeys[0]]: guard },
  });
  const result = await h.prepare(workdayB, {
    type: "jobs:submission-observed",
  });
  assert.equal(result.data?.ok, true);
  assert.deepEqual(h.local().jobsSubmissionGuardsV1[workdayKeys[0]], guard);
  assert.equal(
    h.local().jobsSubmissionGuardsV1[workdayKeys[1]].state,
    "attempted",
  );
  assert.equal(h.state().outbox[0].payload.proof, "submit_attempt");
  assert.equal(h.state().outbox[0].payload.job_url, workdayB);
});
test("fresh alias metadata cannot survive a connection change during response JSON", async () => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  const h = await submissionAliases({}, async () => {
    started.resolve();
    await gate.promise;
    return { state: "matched", identity_job_keys: workdayKeys };
  });
  const pending = h.prepare();
  await started.promise;
  await h.clearSession();
  gate.resolve();
  assert.match((await pending).error || "", /连接已改变/);
  assert.equal(h.local().jobsSubmissionGuardsV1, undefined);
});
test("malformed present identity metadata cannot fall back to raw-URL submission", async () => {
  const malformed = [
    null,
    [],
    "not-an-array",
    [workdayKeys[0]],
    [workdayKeys[1], workdayKeys[1]],
    [workdayKeys[1], 1],
    [workdayKeys[1], "{}"],
    [workdayKeys[1], '["host","workday",1]'],
    [workdayKeys[1], "x".repeat(4097)],
    [
      workdayKeys[1],
      ...Array.from({ length: 64 }, (_, i) =>
        JSON.stringify(["example.test", "workday", String(i)]),
      ),
    ],
  ];
  for (const keys of malformed) {
    const h = await submissionAliases({}, () => ({
      state: "matched",
      identity_job_keys: keys,
    }));
    assert.match((await h.prepare()).error || "", /身份校验/);
    assert.equal(h.local().jobsSubmissionGuardsV1, undefined);
  }
});
test("an unknown service response cannot authorize a final click", async () => {
  const h = await submissionAliases({}, () => ({ state: "offline" }));
  assert.match((await h.prepare()).error, /无法核对/);
  assert.equal(h.local().jobsSubmissionGuardsV1, undefined);
});

for (const changed of ["answers", "acknowledged revision"])
  test(`saved ${changed} invalidate a completed missing-fact task after worker restart`, async () => {
    const initial = connected();
    initial.jobsSyncV1.profileToken = "b".repeat(64);
    const profileId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
      key = "jobsResponses:" + profileId,
      session = {
        [key]: [],
        jobsManagementBaseV1: { [key]: { revision: 1, value: [] } },
      },
      payload = {
        profileId,
        profileVersion: "fixture",
        fields: [{ fieldId: "gap", question: "Preferred office?" }],
      },
      ids = [],
      results = new Map();
    let saved = false;
    const respond = async (_path, options) => {
      const { requestId } = JSON.parse(options.body);
      ids.push(requestId);
      if (!results.has(requestId))
        results.set(requestId, {
          answers: [
            saved
              ? { fieldId: "gap", kind: "answer", value: "Fixture office" }
              : {
                  fieldId: "gap",
                  kind: "unknown",
                  interruptionReason: "missing_fact",
                },
          ],
        });
      return Response.json({
        state: "completed",
        result: results.get(requestId),
      });
    };
    const h = harness(initial, respond, undefined, session);
    assert.equal(
      (await h.api.generateAnswer(payload)).answers[0].kind,
      "unknown",
    );
    saved = true;
    if (changed === "answers")
      session[key] = [
        { question: "Preferred office?", response: "Fixture office" },
      ];
    else session.jobsManagementBaseV1[key].revision++;
    const restarted = harness(h.local(), respond, undefined, session);
    assert.equal(
      (await restarted.api.generateAnswer(payload)).answers[0].kind,
      "answer",
    );
    assert.notEqual(
      ids[0],
      ids[1],
      "new saved evidence needs a fresh server task",
    );
    await restarted.api.generateAnswer(payload);
    assert.equal(
      ids[1],
      ids[2],
      "unchanged evidence retains the durable task ID",
    );
    assert(
      !JSON.stringify(session.jobsAnswerTasksV1).includes("Fixture office"),
    );
  });

test("UltiPro registration resolves only the public posting for the same tenant", async () => {
  const h = harness(connected(), async () => ({
    ok: true,
    json: async () => ({ state: "matched" }),
  }));
  const origin = "https://recruiting2.ultipro.ca";
  const path =
    "/Example/JobBoard/11111111-aaaa-bbbb-cccc-123456789abc/OpportunityApply?opportunityId=22222222-aaaa-bbbb-cccc-123456789abc";
  const register = (target, tenant = "Example") =>
    origin +
    "/Example/AuthCode/Register?state=" +
    encodeURIComponent("returnUrl=" + target + "|ta=" + tenant);
  // The hosted account route can uppercase both tenant markers while
  // returnUrl uses the original case-sensitive public posting key.
  const posting = path.replace("Example", "example");
  await h.api.resolveJob(register(posting, "EXAMPLE"));
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {
    url: origin + posting.replace("OpportunityApply", "OpportunityDetail"),
  });
  for (const bad of [
    register(path, "Other"),
    register(path.replace("Example", "Other")),
    register("//other.example" + path),
    register(path + "&token=private"),
    register(path) + "&state=other",
  ])
    await assert.rejects(h.api.resolveJob(bad), /Private parameters/);
  assert.equal(h.requests.length, 1);
});
