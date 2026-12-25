import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto, createHash } from "node:crypto";
const source = await fixtureSource(
  ["private-session", "job-match", "tab-profiles"],
  {
    start: ["initializeTabProfiles"],
    doubles: {
      "sync-requests": ["JobsRequests"],
      "management-sync": ["JobsManagementSync"],
    },
  },
);
const answerWorker = await fixtureSource(["automatic-background"], {
  start: ["initializeAutomaticBackground"],
  doubles: {
    "tab-profiles": ["JobsTabProfiles"],
    "private-session": ["JobsPrivateSession"],
    "profile-answers": ["JobsProfileAnswers"],
    "sync-requests": ["JobsRequests"],
  },
});

const minimalProfile = {
  nameData: {},
  addressData: {},
  contactData: {},
  jobData: [],
  educationData: [],
  languageData: [],
  resumeData: {},
  websiteData: {},
  employmentData: {},
  skillsData: [],
};
function setup(seed = {}, sessionSeed = {}, serverSeed = []) {
  const ng = {
      id: "ng",
      profile: {
        ...minimalProfile,
        profileName: "Newgrad",
        employmentData: { sponsorship: true },
      },
      last_sync: "2026-09-20T01:00:00Z",
    },
    intern = {
      id: "intern",
      profile: {
        ...minimalProfile,
        profileName: "Intern",
        employmentData: { sponsorship: false },
      },
      last_sync: "2026-09-20T01:00:00Z",
    };
  const seeded = structuredClone(seed),
    cache = seeded.jobsProfilesCache || { ng, intern },
    list = seeded.jobsProfilesList || [
      { id: "ng", profileName: "Newgrad" },
      { id: "intern", profileName: "Intern" },
    ];
  delete seeded.jobsProfilesCache;
  delete seeded.jobsProfilesList;
  const data = {
    jobsManualProfileDefault: { id: "ng", at: Date.now() },
    ...seeded,
  };
  const session = {
      jobsProfilesList: structuredClone(list),
      ...structuredClone(sessionSeed),
    },
    tabs = new Map([
      [1, { id: 1, url: "https://jobs.siyidu.com/", active: true }],
    ]),
    messages = [],
    updates = [],
    removed = [],
    created = [],
    activated = [],
    reloaded = [];
  let next = 2;
  const server = structuredClone(serverSeed);
  const area = (s) => ({
    getKeys: async () => Object.keys(s),
    get: async (keys) =>
      structuredClone(
        keys === null
          ? s
          : Object.fromEntries([keys].flat().map((k) => [k, s[k]])),
      ),
    set: async (v) => Object.assign(s, structuredClone(v)),
    remove: async (key) => {
      for (const k of [key].flat()) delete s[k];
    },
  });
  const redirects = [];
  const chrome = {
    webRequest: {
      onBeforeRedirect: { addListener: (fn) => redirects.push(fn) },
    },
    storage: { local: area(data), session: area(session) },
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: { addListener: (f) => messages.push(f) },
    },
    tabs: {
      get: async (id) => tabs.get(id),
      reload: async (id) => reloaded.push(id),
      create: async () => {
        throw Error("extension must not create navigation tabs");
      },
      update: async () => {
        throw Error("extension must not navigate tabs");
      },
      onActivated: { addListener: (f) => activated.push(f) },
      onUpdated: { addListener: (f) => updates.push(f) },
      onRemoved: { addListener: (f) => removed.push(f) },
      onCreated: { addListener: (f) => created.push(f) },
    },
  };
  const refresh = {
    profiles: async () => {
      session.jobsProfilesList = structuredClone(list);
      return session.jobsProfilesList;
    },
  };
  const cloud = structuredClone(cache),
    reads = [];
  const sync = {
    profileRequest: async ({ path }) => {
      assert.match(path, /^\/api\/extension\/profiles\/[^/]+$/);
      const id = decodeURIComponent(path.split("/").pop());
      reads.push(id);
      return structuredClone(cloud[id] || {});
    },
    resolveJob: async (url) => {
      const row = server.find((row) => c.JobsJobMatch.same(row.url, url));
      return row
        ? {
            state: "matched",
            job_id: row.jobId,
            kinds: row.kinds || [row.kind],
          }
        : { state: "unmatched" };
    },
  };
  const c = vm.createContext({
    chrome,
    URL,
    URLSearchParams,
    Date,
    structuredClone,
    console,
    crypto: webcrypto,
    TextEncoder,
    JobsManagementSync: refresh,
    JobsRequests: sync,
  });
  vm.runInContext(source, c);
  const request = (m) => {
    if (m.type === "jobs:site-links")
      for (const row of m.links) server.push(structuredClone(row));
    return new Promise((resolve) =>
      messages[0](
        m,
        {
          id: "jobs",
          url: "https://jobs.siyidu.com/",
          tab: { id: 1, windowId: 7 },
          frameId: 0,
        },
        resolve,
      ),
    );
  };
  return {
    data,
    session,
    server,
    tabs,
    chrome,
    cloud,
    reads,
    sync,
    context: c,
    scope: c.JobsTabProfiles,
    privateSession: c.JobsPrivateSession,
    updates,
    removed,
    created,
    redirects,
    refresh,
    reloaded,
    request,
    launch: async (m) => {
      await request({ type: "jobs:site-links", links: [m] });
      const tab = { id: next++, url: m.url, active: m.active !== false };
      if (tab.active)
        for (const existing of tabs.values()) existing.active = false;
      tabs.set(tab.id, tab);
      await created[0](tab);
      try {
        await c.JobsTabProfiles.ensure({ tab });
        return { data: { ok: true } };
      } catch (error) {
        return { error: error.message };
      }
    },
    activate: async (id) => {
      for (const tab of tabs.values()) tab.active = tab.id === id;
      for (const callback of activated) await callback({ tabId: id });
    },
    popup: (
      m,
      sender = { id: "jobs", url: "chrome-extension://jobs/popup.html" },
    ) =>
      new Promise((resolve) =>
        messages[0]({ type: "jobs:popup-profile", ...m }, sender, resolve),
      ),
  };
}

test("tab removal releases full facts and a late binding cannot repopulate a closed tab", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/private",
  });
  assert(h.session.profile_2.profile);
  h.tabs.delete(2);
  await h.removed[0](2, {});
  assert.equal(h.session.profile_2, undefined);
  assert.equal(h.session.jobsProfilesCache, undefined);
  h.tabs.set(8, { id: 8, url: "https://jobs.example/late" });
  let release, started;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const called = new Promise((resolve) => {
    started = resolve;
  });
  h.sync.profileRequest = async () => {
    started();
    return held;
  };
  const pending = h.scope.ensure({ tab: { id: 8 } });
  await called;
  h.tabs.delete(8);
  const closed = h.removed[0](8, {});
  release(h.cloud.ng);
  await assert.rejects(pending, /已关闭/);
  await closed;
  assert.equal(h.session.profile_8, undefined);
});

test("same-tab known job changes rebind identity and responses, while same-job manual overrides survive", async () => {
  const h = setup(),
    a = "a".repeat(24),
    b = "b".repeat(24),
    urlA = "https://ats.example/intern",
    urlB = "https://ats.example/newgrad";
  await h.launch({ kind: "intern", jobId: a, url: urlA });
  await h.request({
    type: "jobs:site-links",
    links: [{ kind: "newgrad", jobId: b, url: urlB }],
  });
  const tab = h.tabs.get(2);
  tab.url = urlB;
  await h.updates[0](2, { url: urlB }, tab);
  assert.equal((await h.scope.context({ tab }, { refresh: true })).id, "ng");
  assert.equal(h.session["jobsTabBinding:2"].websiteJobId, b);
  assert.equal(h.session["jobsResponseTab:2"], "ng");
  await h.scope.select(2, h.cloud.intern);
  assert.equal(
    (await h.scope.ensure({ tab })).id,
    "intern",
    "manual choice within B remains",
  );
  tab.url = "https://login.example/redirect";
  await h.updates[0](2, { url: tab.url }, tab);
  assert.equal(h.session.profile_2.id, "intern");
  assert.equal(h.session["jobsTabBinding:2"].websiteJobId, b);
  tab.url = urlA;
  await h.updates[0](2, { url: urlA }, tab);
  assert.equal(h.session["jobsTabBinding:2"].websiteJobId, a);
  tab.url = urlB;
  await h.updates[0](2, { url: urlB }, tab);
  assert.equal(
    h.session.profile_2.id,
    "ng",
    "return to a different job uses that job pool",
  );
});

test("a failed job lookup never chooses the wrong default and the popup can recover", async () => {
  const h = setup({
    jobsManualProfileDefault: { id: "intern", at: Date.now() },
  });
  const tab = {
    id: 20,
    url: "https://account.amazon.jobs/en-US/applicant/jobs/10560727/apply",
  };
  h.tabs.set(20, tab);
  h.sync.resolveJob = async () => {
    throw Error("offline");
  };
  await assert.rejects(h.scope.context({ tab }, { refresh: true }), /岗位匹配/);
  assert.equal(h.session.profile_20, undefined);
  assert.deepEqual(h.reads, []);
  h.sync.resolveJob = async () => ({
    state: "matched",
    job_id: "b".repeat(24),
    kinds: ["newgrad"],
  });
  const view = await h.popup({ action: "read", tabId: 20 });
  assert.equal(view.data.kind, "newgrad");
  assert.equal(view.data.source, "resolved");
  assert.deepEqual(h.reloaded, []);
});

test("an unrelated employer cannot inherit an opener's Profile or keep its resume binding", async () => {
  const h = setup({
    jobsManualProfileDefault: { id: "intern", at: Date.now() },
  });
  await h.launch({
    kind: "newgrad",
    jobId: "a".repeat(24),
    url: "https://jobs.ashbyhq.com/first/role",
  });
  const child = {
    id: 9,
    openerTabId: 2,
    url: "https://jobs.ashbyhq.com/second/role",
  };
  h.tabs.set(9, child);
  await h.scope.ensure({ tab: child });
  assert.equal(h.session.profile_9.id, "intern");
  assert.equal(h.session.profile_2.id, "ng");
  h.tabs.get(2).url = "https://jobs.ashbyhq.com/third/role";
  await h.scope.ensure({ tab: h.tabs.get(2) }, false);
  assert.equal(h.session.profile_2, undefined);
  await h.scope.ensure({ tab: h.tabs.get(2) });
  assert.equal(h.session.profile_2.id, "intern");
});

test("an Apply child's first filling round rejects inherited facts when its cloud Profile is unavailable", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/inherited-offline",
  });
  const tab = {
    id: 90,
    openerTabId: 2,
    url: "https://other-ats.example/apply",
  };
  h.tabs.set(tab.id, tab);
  h.sync.profileRequest = async () => {
    throw Error("offline");
  };

  await assert.rejects(
    h.scope.context({ tab }, { refresh: true }),
    /无法获取最新 Profile/,
  );
  await assert.rejects(h.scope.context({ tab }), /尚未核对/);
});

test("parallel first-frame requests and an explicit override commit in order within one tab", async () => {
  const h = setup();
  h.tabs.set(30, { id: 30, url: "https://jobs.example/concurrent" });
  const original = h.chrome.storage.local.get;
  let release, started;
  const waiting = new Promise((resolve) => {
      release = resolve;
    }),
    blocked = new Promise((resolve) => {
      started = resolve;
    });
  let first = true;
  h.chrome.storage.local.get = async (keys) => {
    const value = await original(keys);
    if (
      first &&
      Array.isArray(keys) &&
      keys.includes("jobsManualProfileDefault")
    ) {
      first = false;
      started();
      await waiting;
    }
    return value;
  };
  const firstRead = h.scope.ensure({ tab: { id: 30 } });
  await blocked;
  const override = h.scope.select(30, h.cloud.intern);
  const frames = Array.from({ length: 8 }, () =>
    h.scope.ensure({ tab: { id: 30 } }),
  );
  release();
  assert.equal((await firstRead).id, "ng");
  await override;
  assert((await Promise.all(frames)).every((value) => value.id === "intern"));
  assert.equal(h.session.profile_30.id, "intern");
  assert.equal(h.data.jobsTabProfileRecoveryV2[30].id, "intern");
});

test("reused browser tab IDs never relabel a different old application URL", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/old-intern",
  });
  const restart = setup(h.data, {}, h.server);
  await restart.launch({
    kind: "newgrad",
    jobId: "b".repeat(24),
    url: "https://jobs.example/new-role",
  });
  assert.deepEqual(restart.data.jobsTabProfileRecoveryV2[2].urls, [
    "sha256:" +
      createHash("sha256")
        .update("https://jobs.example/new-role")
        .digest("hex"),
  ]);
  assert.equal(restart.data.jobsTabProfileRecoveryV2[2].id, "ng");
});

test("a cloud update stops the current round; an explicit new round uses the new facts without changing profile type", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/update",
  });
  const sender = { tab: { id: 2 } };
  await h.scope.context(sender, { refresh: true });
  const initial = structuredClone(h.session.profile_2.profile);
  h.cloud.intern.profile.applicationData = { willingToWorkOnsite: true };
  h.cloud.intern.last_sync = "2026-09-20T02:00:00Z";
  await assert.rejects(h.scope.verify(sender), /Profile 已更新/);
  assert.deepEqual(
    h.session.profile_2.profile,
    initial,
    "verification never swaps content during a round",
  );
  h.session.jobsProfilesList.find((row) => row.id === "intern").last_sync =
    h.cloud.intern.last_sync;
  await assert.rejects(h.scope.context(sender), /Profile 已更新/);
  const next = await h.scope.context(sender, { refresh: true });
  assert.equal(next.profile.applicationData.willingToWorkOnsite, true);
  assert.equal((await h.scope.verify(sender)).id, "intern");
  assert.equal(h.reloaded.length, 0);
});

test("offline and deleted Profiles never fall back to old cached or recovered answers", async () => {
  for (const offline of [true, false]) {
    const h = setup();
    await h.launch({
      kind: "intern",
      jobId: "a".repeat(24),
      url: "https://jobs.example/unavailable",
    });
    const sender = { tab: { id: 2 } };
    if (offline)
      h.sync.profileRequest = async () => {
        throw Error("offline");
      };
    else delete h.cloud.intern;
    await assert.rejects(
      h.scope.context(sender, { refresh: true }),
      offline ? /无法获取最新 Profile/ : /已删除或不可用/,
    );
    await assert.rejects(h.scope.context(sender), /尚未核对/);
    assert.equal(h.reloaded.length, 0);
  }
});

for (const change of [
  "metadata",
  "profile",
  "version",
  "facts",
  "attachment",
  "connection",
  "server-version",
])
  test(`late posting match during an answer checks the actual Profile inputs: ${change}`, async () => {
    const h = setup();
    const tab = {
      id: 89,
      url: "https://jobs.lever.co/fixture/11111111-0000-4444-9999-123456789abc/apply",
    };
    h.tabs.set(tab.id, tab);
    const sender = {
      tab,
      frameId: 0,
      id: "jobs",
      url: tab.url,
      documentId: "same-form",
    };
    const initial = await h.scope.context(sender, { refresh: true });
    assert.equal(initial.id, "ng");
    assert.equal(h.session.profile_89.selectionSource, "default");
    let listener,
      calls = 0;
    h.chrome.runtime.onMessage.addListener = (fn) => (listener = fn);
    h.chrome.tabs.sendMessage = async () => ({ active: true, url: tab.url });
    const usage = {
      fieldCount: 2,
      cacheHits: 0,
      modelFields: 2,
      modelCalls: 1,
    };
    const fields = ["one", "two"].map((fieldId) => ({
      fieldId,
      type: "text",
      required: true,
      question: fieldId,
    }));
    h.sync.generateAnswer = async () => {
      calls++;
      if (change === "server-version") throw Error("本页 Profile 版本不可用");
      if (change === "version") h.cloud.ng.last_sync = "2026-09-30T02:00:00Z";
      if (change === "facts")
        h.cloud.ng.profile.employmentData.sponsorship = false;
      if (change === "attachment")
        h.cloud.ng.profile.resumeData.resumeBase64 = "bmV3";
      // Another status reader learned the listed posting as the service
      // replied. verify() now rebinds this tab through the real resolver.
      await h.scope.rememberResolution(
        tab.url,
        {
          state: "matched",
          job_id: "a".repeat(24),
          kinds: [change === "profile" ? "intern" : "newgrad"],
        },
        h.privateSession.epoch,
      );
      if (change === "connection") await h.privateSession.clear();
      return {
        answerUsage: usage,
        answerTimings: { modelMs: 42 },
        answers: fields.map(({ fieldId }) => ({
          fieldId,
          kind: "answer",
          value: "Synthetic",
        })),
      };
    };
    const context = vm.createContext({
      chrome: h.chrome,
      URL,
      setTimeout,
      clearTimeout,
      JobsProfileAnswers: {
        signature: JSON.stringify,
        today: () => "2030-01-01",
      },
      JobsTabProfiles: h.scope,
      JobsPrivateSession: h.privateSession,
      JobsRequests: h.sync,
    });
    vm.runInContext(answerWorker, context);
    const reply = await new Promise((resolve) =>
      listener(
        {
          type: "jobs:auto-answers",
          fields,
          profileStamp: JSON.stringify(initial.profile),
        },
        sender,
        resolve,
      ),
    );
    assert.equal(calls, 1);
    if (change === "server-version" || change === "connection") {
      assert.equal(reply.data, undefined);
      assert.equal(reply.answerFailure, "context_changed");
      assert.match(
        reply.error,
        change === "connection" ? /连接已改变/ : /版本不可用/,
      );
      return;
    }
    assert.equal(h.session.profile_89.selectionSource, "resolved");
    assert.deepEqual(h.reloaded, []);
    if (change === "metadata") {
      assert.equal(reply.error, undefined);
      assert.equal(reply.data.answers.length, 2);
      assert.equal(reply.data.profileId, initial.id);
      assert.equal(reply.data.profileVersion, initial.revision);
    } else {
      assert.equal(reply.data, undefined);
      assert.match(reply.error, /Profile 已改变/);
      assert.equal(reply.answerFailure, "context_changed");
      assert.equal(reply.answerUsage.modelCalls, 1);
      assert.equal(reply.answerTimings.modelMs, 42);
    }
  });

test("concurrent filling rounds each verify their own Profile record in order", async () => {
  const h = setup();
  const tab = {
    id: 93,
    url: "https://job-boards.greenhouse.io/acme/jobs/1111111",
  };
  h.tabs.set(tab.id, tab);
  const original = h.sync.profileRequest;
  let entered,
    release,
    syncs = 0;
  const started = new Promise((resolve) => (entered = resolve));
  const waiting = new Promise((resolve) => (release = resolve));
  h.sync.profileRequest = async (args) => {
    const record = await original(args);
    if (h.reads.length === 1) {
      entered();
      await waiting;
    }
    return record;
  };
  h.refresh.forProfile = async () => {
    syncs++;
    return { ok: true };
  };
  const firstRevision = h.cloud.ng.last_sync;
  const first = h.scope.context({ tab }, { refresh: true });
  await started;
  const second = h.scope.context({ tab }, { refresh: true });
  h.cloud.ng.profile.profileName = "Updated synthetic concurrent profile";
  h.cloud.ng.last_sync = "2026-09-20T02:00:00Z";
  release();
  const [before, after] = await Promise.all([first, second]);

  assert.equal(before.revision, firstRevision);
  assert.equal(before.profileName, "Newgrad");
  assert.equal(after.revision, h.cloud.ng.last_sync);
  assert.equal(after.profileName, h.cloud.ng.profile.profileName);
  assert.deepEqual(h.reads, ["ng", "ng"]);
  assert.equal(syncs, 2);
  assert.equal(h.session.profile_93.lastSync, after.revision);
});

test("resume and transcript have separate session identities and are released together", async () => {
  const h = setup();
  Object.assign(h.cloud.ng.profile, {
    resumeData: { resumeBase64: "synthetic-resume" },
    transcriptData: {
      transcriptBase64: "synthetic-grades",
      fileName: "grades.pdf",
    },
  });
  const tab = { id: 2, url: "https://jobs.example/role" };
  h.tabs.set(2, tab);
  const value = await h.scope.context({ tab }, { refresh: true });
  assert(value.transcriptRef && value.transcriptRef !== value.resumeRef);
  assert.equal(
    value.profile.transcriptData.transcriptBase64,
    "synthetic-grades",
  );
  assert.equal(value.profile.resumeData.resumeBase64, "synthetic-resume");
  assert.equal(
    h.session.profile_2.profile.transcriptData.transcriptBase64,
    undefined,
  );
  await h.scope.releasePage(2);
  assert(!JSON.stringify(h.session).includes("synthetic-grades"));
});

test("SAP posting redirect resolves the original internship before the tenant-only login", async () => {
  const url =
    "https://jobs.example.com/job/Engineering-%28year-round%29/1459029933";
  const redirectUrl =
    "https://jobs.example.com/job/Engineering-(year-round)/16765-en_US/";
  const jobId = "a".repeat(24);
  const h = setup({}, {}, [{ url, jobId, kind: "intern" }]);
  const tab = { id: 8, url: redirectUrl };
  h.tabs.set(tab.id, tab);
  for (const redirect of h.redirects)
    redirect({
      tabId: tab.id,
      url,
      redirectUrl,
      method: "GET",
      statusCode: 302,
    });
  await h.updates[0](tab.id, { url: redirectUrl }, tab);
  assert.equal(h.session.profile_8?.id, "intern");
  tab.url = "https://career5.successfactors.eu/careers?company=Example";
  await h.updates[0](tab.id, { url: tab.url }, tab);
  assert.equal((await h.scope.ensure({ tab }, false))?.id, "intern");
  assert.equal(h.session["jobsTabBinding:8"].websiteJobId, jobId);
  assert.equal(h.session["jobsResponseTab:8"], "intern");
  const other = { id: 9, url: tab.url };
  h.tabs.set(other.id, other);
  assert.equal(await h.scope.ensure({ tab: other }, false), null);
});

test("batch skips Workday variants before opening another tab", async () => {
  const f = setup();
  const base = "https://fixture.wd5.myworkdayjobs.com/jobs/job/City/Engineer_R1";
  f.chrome.tabs.query = async () => [{ url: base + "/apply/applyManually" }];
  const opened = [];
  f.chrome.tabs.create = async ({ url }) => {
    opened.push(url);
    return { id: opened.length + 10 };
  };
  const other = base.replace("_R1", "_R2");
  const links = [base, other, other + "/apply?source=Eightfold"].map(
    (url, index) => ({
      url,
      jobId: String(index + 1).repeat(24),
      kind: "newgrad",
    }),
  );
  const { data } = await f.request({ type: "jobs:open-batch", links });
  assert.deepEqual(opened, [other]);
  assert.deepEqual([...data.skipped], [links[0].jobId, links[2].jobId]);
});
