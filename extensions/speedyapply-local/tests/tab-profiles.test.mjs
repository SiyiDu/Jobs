import { readModule } from "./helpers/module-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { webcrypto, createHash } from "node:crypto";
const scripts = await Promise.all(
  ["private-session", "job-match", "management-model", "tab-profiles"].map(
    (n) =>
      readModule(
        new URL("../src/custom/" + n + ".js", import.meta.url),
        "utf8",
      ),
  ),
);
const matchRules = JSON.parse(
  await readModule(
    new URL(
      "../../../services/jobs-radar/jobs_radar/job_match_rules.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const profileReader = await readModule(
  new URL("../source/content/shared/profiles.js", import.meta.url),
  "utf8",
);
const contract = await readModule(
  new URL("../src/custom/profile-contract.js", import.meta.url),
  "utf8",
);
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
test("the actual adapter Profile reader starts a fresh round, validates facts and stops on sync errors", async () => {
  const profile = {
    ...minimalProfile,
    profileName: "Intern",
    applicationData: {
      aiNotes: "Confirmed facts",
      hasRelatedPeopleAtWork: false,
    },
  };
  let response = {
      data: { id: "intern", revision: "2026-09-20T01:00:00Z", profile },
    },
    sent = [],
    logged = [];
  const ctx = vm.createContext({
    // This suite isolates its contract; storage-upgrade.test covers the actual gate.
    JobsStorageUpgrade: { assertReady: async () => {}, peek: () => null },
    TextEncoder,
    chrome: {
      runtime: {
        sendMessage: async (message) => {
          sent.push(message);
          return response;
        },
      },
    },
    JobsDiagnostics: { profile: (value) => logged.push(value) },
  });
  vm.runInContext(contract + "\n" + profileReader, ctx);
  assert.equal(await ctx.jobsGetProfile(), profile);
  assert.equal(sent[0].refresh, true);
  assert.equal(sent[0].type, "jobs:tab-profile");
  assert.equal(logged[0].profile.applicationData.aiNotes, "Confirmed facts");
  assert.equal(logged[0].revision, response.data.revision);
  response = { error: "无法获取最新 Profile" };
  await assert.rejects(ctx.jobsGetProfile(), /无法获取最新 Profile/);
  assert.equal(logged.length, 1);
  response = {
    data: { profile: { ...profile, employmentData: { sponsorship: "No" } } },
  };
  await assert.rejects(ctx.jobsGetProfile(), /employmentData.sponsorship/);
  assert.equal(logged.length, 1);
});
// Only the full-time tag is in use: a page of unknown kind uses its default.
const newgradOnly = () => ({
  jobsProfilesList: [
    { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
    { id: "intern", profileName: "Intern", tag: null, isDefault: false },
  ],
});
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
      { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
      {
        id: "intern",
        profileName: "Intern",
        tag: "internship",
        isDefault: true,
      },
    ];
  delete seeded.jobsProfilesCache;
  delete seeded.jobsProfilesList;
  const data = { ...seeded };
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
    reloaded = [],
    tabMessages = [];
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
  const chrome = {
    storage: { local: area(data), session: area(session) },
    runtime: {
      id: "jobs",
      getURL: (path) => "chrome-extension://jobs/" + path,
      onMessage: { addListener: (f) => messages.push(f) },
    },
    tabs: {
      get: async (id) => tabs.get(id),
      reload: async (id) => reloaded.push(id),
      sendMessage: async (id, message) => tabMessages.push([id, message]),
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
    // This suite isolates its contract; storage-upgrade.test covers the actual gate.
    JobsStorageUpgrade: { assertReady: async () => {}, peek: () => null },
    chrome,
    URL,
    URLSearchParams,
    Date,
    structuredClone,
    console,
    // The worker's timers (the run gate's choice wait).
    setTimeout,
    clearTimeout,
    crypto: webcrypto,
    TextEncoder,
    JobsManagementSync: refresh,
    JobsSync: sync,
    JobsMatchRules: matchRules,
  });
  scripts.forEach((s) => vm.runInContext(s, c));
  const request = (m) => {
    if (m.type === "jobs:site-links")
      for (const row of m.links) server.push(structuredClone(row));
    return new Promise((resolve) =>
      messages[0](
        m,
        {
          id: "jobs",
          url: "https://jobs.siyidu.com/",
          tab: { id: 1 },
          frameId: 0,
        },
        resolve,
      ),
    );
  };
  return {
    context: c,
    tabMessages,
    data,
    session,
    server,
    tabs,
    chrome,
    cloud,
    reads,
    sync,
    scope: c.JobsTabProfiles,
    privateSession: c.JobsPrivateSession,
    updates,
    removed,
    created,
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

test("many tabs share one resume, retain exact versions, and release it with the last binding", async () => {
  const h = setup();
  const resume = "A".repeat(600000);
  h.cloud.ng.profile.resumeData = {
    resumeBase64: resume,
    fileName: "synthetic.pdf",
  };
  for (let id = 2; id <= 25; id++) {
    h.tabs.set(id, { id, url: "https://jobs.example/role/" + id });
    await h.scope.select(id, h.cloud.ng);
  }
  assert(Buffer.byteLength(JSON.stringify(h.session)) < 1000000);
  assert.equal(
    (await h.scope.selected(25)).profile.resumeData.resumeBase64,
    resume,
  );
  const opening = h.privateSession.readTab(25);
  await h.scope.releasePage(25);
  assert.equal(
    (await opening).profile_25.profile.resumeData.resumeBase64,
    resume,
  );
  await h.scope.select(25, h.cloud.ng);
  h.cloud.ng.profile.resumeData.resumeBase64 = "B".repeat(600000);
  h.cloud.ng.last_sync = "2026-09-30T01:00:00Z";
  await h.scope.select(2, h.cloud.ng);
  assert.equal(
    (await h.scope.selected(2)).profile.resumeData.resumeBase64,
    h.cloud.ng.profile.resumeData.resumeBase64,
  );
  assert.equal(
    (await h.scope.selected(25)).profile.resumeData.resumeBase64,
    resume,
  );
  for (let id = 3; id <= 25; id++) await h.scope.releasePage(id);
  assert(!JSON.stringify(h.session).includes(resume));
  assert.equal(
    (await h.scope.selected(2)).profile.resumeData.resumeBase64,
    h.cloud.ng.profile.resumeData.resumeBase64,
  );
  await h.scope.releasePage(2);
  assert(
    !JSON.stringify(h.session).includes(
      h.cloud.ng.profile.resumeData.resumeBase64,
    ),
  );
  assert(!JSON.stringify(h.data).includes("resumeBase64"));
});

test("a new run exposes its shared attachment identity and refuses a missing attachment", async () => {
  const h = setup(newgradOnly());
  h.cloud.ng.profile.resumeData = { resumeBase64: "synthetic-resume" };
  const tab = { id: 2, url: "https://jobs.example/role" };
  h.tabs.set(2, tab);
  const value = await h.scope.context({ tab }, { refresh: true });
  assert(value.resumeRef);
  assert.equal(value.profile.resumeData.resumeBase64, "synthetic-resume");
  delete h.session.jobsSessionResumesV1;
  await assert.rejects(h.scope.selected(2), /简历缓存不可用/);
});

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
  h.server.push({
    jobId: "b".repeat(24),
    kind: "newgrad",
    url: "https://jobs.example/late",
  });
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

test("a late tab Profile response cannot rebind facts after a connection reset", async () => {
  const h = setup(newgradOnly());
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
  await h.privateSession.clear();
  release(h.cloud.ng);
  await assert.rejects(pending, /连接已改变/);
  assert.equal(h.session.profile_8, undefined);
  assert.equal(h.data.jobsTabProfileRecoveryV2, undefined);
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

test("a job uses the Profile on its opened link, then its own choice, then its kind's default; never the other kind's", async () => {
  const h = setup({
    jobsProfilesList: [
      { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
      { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
      {
        id: "intern",
        profileName: "Intern",
        tag: "internship",
        isDefault: true,
      },
    ],
    jobsProfileChoices: { ["b".repeat(24)]: "ng2" },
  });
  h.cloud.ng2 = {
    ...structuredClone(h.cloud.ng),
    id: "ng2",
    profile: { ...structuredClone(h.cloud.ng.profile), profileName: "Backend" },
  };
  const launch = (job, url, extra = {}) =>
    h.launch({ kind: "newgrad", jobId: job.repeat(24), url, ...extra });
  // A Profile listed on the board but not opened from it is not evidence.
  await launch("a", "https://ats.example/a", { profileId: "ng2" });
  assert.equal(h.session.profile_2.id, "ng");
  await launch("b", "https://ats.example/b");
  assert.equal(h.session.profile_3.id, "ng2", "the job's own choice");
  await launch("c", "https://ats.example/c", {
    profileId: "ng2",
    launched: true,
  });
  assert.equal(h.session.profile_4.id, "ng2", "the opened link's Profile");
  await launch("d", "https://ats.example/d", {
    profileId: "intern",
    launched: true,
  });
  assert.equal(h.session.profile_5.id, "ng", "never the other kind's");
  assert.equal(h.session.profile_5.selectionSource, "resolved");
  // A later publish of the opened link keeps its launch mark and new Profile.
  await h.request({
    type: "jobs:site-links",
    links: [
      {
        kind: "newgrad",
        jobId: "c".repeat(24),
        url: "https://ats.example/c",
        profileId: "ng",
      },
    ],
  });
  assert(
    Object.values(h.data.jobsWebsiteLinksV2).some(
      (row) =>
        row.jobId === "c".repeat(24) && row.launched && row.profileId === "ng",
    ),
  );
  // Malformed Profile identities are dropped, the link itself is kept.
  await h.request({
    type: "jobs:site-links",
    links: [
      {
        kind: "newgrad",
        jobId: "e".repeat(24),
        url: "https://ats.example/e",
        profileId: "../x",
      },
    ],
  });
  assert(
    Object.values(h.data.jobsWebsiteLinksV2).some(
      (row) => row.jobId === "e".repeat(24) && !("profileId" in row),
    ),
  );
  assert.equal(h.data.jobsManualProfileDefault, undefined);
});

test("a job without a Profile of its kind waits for the person; their choice binds only that tab and wakes the page", async () => {
  const h = setup({
    jobsManualProfileDefault: { id: "intern", at: Date.now() },
    jobsProfilesList: [
      { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
      { id: "intern", profileName: "Intern", tag: null, isDefault: false },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    h.data.jobsManualProfileDefault,
    undefined,
    "the retired global fallback is removed",
  );
  const job = "a".repeat(24),
    url = "https://ats.example/intern";
  const result = await h.launch({ kind: "intern", jobId: job, url });
  assert.match(result.error, /请先在侧栏选择资料/);
  assert.equal(h.session.profile_2, undefined);
  const sender = { tab: { id: 2 }, url };
  assert.equal(await h.scope.needsChoice(sender), true);
  assert.equal(await h.scope.ensure(sender, false), null);
  const view = (await h.popup({ action: "read", tabId: 2 })).data;
  assert.equal(view.jobKind, "intern");
  assert.equal(view.needsChoice, true);
  assert.equal(view.bound, false);
  assert.deepEqual(
    view.options.map((o) => [o.id, o.tag, o.isDefault]),
    [
      ["ng", "newgrad", true],
      ["intern", null, false],
    ],
  );
  const chosen = await h.popup({
    action: "select",
    tabId: 2,
    profileId: "intern",
    url,
  });
  assert.equal(chosen.data.profileId, "intern");
  assert.equal(
    chosen.data.jobKind,
    "intern",
    "a choice never changes the job's kind",
  );
  assert.equal(chosen.data.source, "manual");
  assert.equal(h.session.profile_2.id, "intern");
  assert.equal(await h.scope.needsChoice(sender), false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.tabMessages)), [
    [2, { type: "jobs:profile-chosen" }],
  ]);
  // The choice survives later frames of the same job.
  assert.equal((await h.scope.ensure(sender)).id, "intern");
  // The website and browser pages take no choice.
  const denied = await h.popup({
    action: "select",
    tabId: 1,
    profileId: "ng",
    url: h.tabs.get(1).url,
  });
  assert.match(denied.error, /Invalid profile choice/);
});

test("switching the Profile of a started application needs the stop confirmation and pauses it", async () => {
  const h = setup(),
    url = "https://ats.example/ng";
  await h.launch({ kind: "newgrad", jobId: "a".repeat(24), url });
  const calls = [];
  h.context.applicationActive = async () => true;
  h.context.applicationRun = async (...args) => {
    calls.push(args);
    return { state: "paused" };
  };
  assert.equal(
    (await h.popup({ action: "read", tabId: 2 })).data.running,
    true,
  );
  const refused = await h.popup({
    action: "select",
    tabId: 2,
    profileId: "intern",
    url,
  });
  assert.match(refused.error, /确认停止/);
  assert.equal(h.session.profile_2.id, "ng");
  assert.deepEqual(calls, []);
  const switched = await h.popup({
    action: "select",
    tabId: 2,
    profileId: "intern",
    url,
    stop: true,
  });
  assert.equal(switched.data.profileId, "intern");
  assert.equal(switched.data.jobKind, "newgrad");
  assert.deepEqual(calls, [[2, url, "pause"]]);
});

test("a paused application switches Profile only after the person confirms, without another pause", async () => {
  const h = setup(),
    url = "https://ats.example/ng";
  await h.launch({ kind: "newgrad", jobId: "a".repeat(24), url });
  const calls = [];
  h.context.applicationActive = async () => false;
  h.context.applicationPaused = async () => true;
  h.context.applicationRun = async (...args) => calls.push(args);
  const view = (await h.popup({ action: "read", tabId: 2 })).data;
  assert.equal(view.running, false);
  assert.equal(view.paused, true);
  const refused = await h.popup({
    action: "select",
    tabId: 2,
    profileId: "intern",
    url,
  });
  assert.match(refused.error, /确认后再切换/);
  assert.equal(h.session.profile_2.id, "ng");
  const switched = await h.popup({
    action: "select",
    tabId: 2,
    profileId: "intern",
    url,
    stop: true,
  });
  assert.equal(switched.data.profileId, "intern");
  assert.equal(switched.data.paused, true);
  assert.deepEqual(calls, []);
});

test("popup keeps asking on a page that waits for the person's choice, even once a Profile applies", async () => {
  const h = setup();
  const url = "https://job-boards.greenhouse.io/acme/jobs/5555555";
  await h.request({
    type: "jobs:site-links",
    links: [{ kind: "newgrad", jobId: "f".repeat(24), url }],
  });
  h.tabs.set(50, { id: 50, url });
  let phase = "choose-profile";
  h.context.readPanelRecord = async (tabId, kind) =>
    tabId === 50 && kind === "status" ? { phase } : null;
  const waiting = (await h.popup({ action: "read", tabId: 50 })).data;
  assert.equal(waiting.profileId, "ng", "the Profile it would use is shown");
  assert.equal(waiting.needsChoice, true);
  // Choosing that same Profile wakes the page.
  const chosen = (
    await h.popup({ action: "select", tabId: 50, profileId: "ng", url })
  ).data;
  assert.equal(chosen.needsChoice, false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.tabMessages)), [
    [50, { type: "jobs:profile-chosen" }],
  ]);
  phase = "filling";
  assert.equal(
    (await h.popup({ action: "read", tabId: 50 })).data.needsChoice,
    false,
  );
});

test("popup does not claim an unsupported page has a Profile", async () => {
  const h = setup();
  h.tabs.set(20, {
    id: 20,
    url: "https://account.amazon.jobs/en-US/applicant/jobs/10560727/apply",
  });
  const view = await h.popup({ action: "read", tabId: 20 });
  assert.equal(view.data.profileId, null);
  assert.equal(view.data.jobKind, null);
  assert.equal(view.data.bound, false);
  assert.equal(view.data.needsChoice, true);
  assert.equal(h.session.profile_20, undefined);
  await h.launch({
    kind: "newgrad",
    jobId: "a".repeat(24),
    url: "https://ats.example/newgrad",
  });
  const actual = await h.popup({ action: "read", tabId: 2 });
  assert.equal(actual.data.bound, true);
  assert.equal(actual.data.jobKind, "newgrad");
  assert.equal(actual.data.profileId, "ng");
});

for (const url of [
  "https://account.amazon.jobs/en-US/applicant/jobs/10560727/apply",
  "https://jobs.smartrecruiters.com/oneclick-ui/company/CityAndCountyOfSanFrancisco1/publication/561ac7c2-45ee-4963-b795-eff748c72891/screening",
]) {
  test(
    "popup matches the listed job pool without an adapter: " +
      new URL(url).hostname,
    async () => {
      const job = "b".repeat(24);
      const h = setup({}, {}, [{ jobId: job, kind: "newgrad", url }]);
      h.tabs.set(20, { id: 20, url });
      // No content script or tab-created event has run (e.g. extension reload).
      const view = await h.popup({ action: "read", tabId: 20 });
      assert.equal(view.data.bound, true);
      assert.equal(view.data.jobKind, "newgrad");
      assert.equal(view.data.profileId, "ng");
      assert.equal(view.data.source, "resolved");
      assert.equal(h.session["jobsTabBinding:20"].websiteJobId, job);
      assert.deepEqual(h.reloaded, [], "matching never restarts the live form");
    },
  );
}

test("popup retries a failed job lookup and upgrades a default binding when the server recovers", async () => {
  const h = setup(newgradOnly());
  const tab = {
    id: 20,
    url: "https://account.amazon.jobs/en-US/applicant/jobs/10560727/apply",
  };
  h.tabs.set(20, tab);
  h.sync.resolveJob = async () => {
    throw Error("offline");
  };
  await h.scope.ensure({ tab });
  assert.equal(h.session.profile_20.id, "ng");
  assert.equal(h.session.profile_20.selectionSource, "default");
  h.sync.resolveJob = async () => ({
    state: "matched",
    job_id: "b".repeat(24),
    kinds: ["newgrad"],
  });
  const view = await h.popup({ action: "read", tabId: 20 });
  assert.equal(view.data.jobKind, "newgrad");
  assert.equal(view.data.source, "resolved");
  assert.deepEqual(h.reloaded, []);
});

test("native context-menu open and a destination racing metadata registration select the right cached Profile without navigation APIs", async () => {
  const h = setup();
  const registering = h.request({
    type: "jobs:site-links",
    links: [
      {
        kind: "intern",
        jobId: "c".repeat(24),
        url: "https://ats.example/native",
      },
    ],
  });
  const tab = {
    id: 80,
    url: "about:blank",
    pendingUrl: "https://ats.example/native",
    active: false,
  };
  h.tabs.set(80, tab);
  await Promise.all([registering, h.created[0](tab)]);
  assert.equal(h.session.profile_80.id, "intern");
  tab.url = "https://different-ats.example/apply";
  delete tab.pendingUrl;
  await h.updates[0](80, { url: tab.url }, tab);
  assert.equal(h.session.profile_80.id, "intern");
  assert.equal(h.session["jobsTabBinding:80"].websiteJobId, "c".repeat(24));
});

test("manual current-application selection updates only that binding without reloading the form", async () => {
  const h = setup();
  await h.launch({
    kind: "newgrad",
    jobId: "a".repeat(24),
    url: "https://ats.example/ng",
  });
  const result = await h.popup({
    action: "select",
    profileId: "intern",
    tabId: 2,
    url: h.tabs.get(2).url,
  });
  assert.equal(result.data.profileId, "intern");
  assert.equal(result.data.jobKind, "newgrad");
  assert.equal(h.session.profile_2.id, "intern");
  assert.deepEqual(h.reloaded, []);
  h.tabs.get(2).url = "https://ats.example/application";
  await h.updates[0](2, { url: h.tabs.get(2).url }, h.tabs.get(2));
  assert.equal(h.session.profile_2.id, "intern");
  const denied = await h.popup(
    { action: "select", profileId: "ng" },
    { id: "jobs", tab: { id: 2 }, url: "https://ats.example/application" },
  );
  assert.match(denied.error, /Invalid popup/);
  h.tabs.set(9, { id: 9, url: "chrome://extensions/" });
  const browserPage = (await h.popup({ action: "read", tabId: 9 })).data;
  assert.equal(browserPage.page, false);
  assert.equal(browserPage.profileId, null);
  assert.equal(browserPage.needsChoice, false);
});
test("an unrelated employer cannot inherit an opener's Profile or keep its resume binding", async () => {
  const h = setup();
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
  // Both tags are in use: the child's filling waits for the person's choice.
  await assert.rejects(h.scope.ensure({ tab: child }), /请先在侧栏选择资料/);
  assert.equal(h.session.profile_9, undefined);
  assert.equal(await h.scope.needsChoice({ tab: child }), true);
  assert.equal(h.session.profile_2.id, "ng");
  h.tabs.get(2).url = "https://jobs.ashbyhq.com/third/role";
  await h.scope.ensure({ tab: h.tabs.get(2) }, false);
  assert.equal(h.session.profile_2, undefined);
  await assert.rejects(
    h.scope.ensure({ tab: h.tabs.get(2) }),
    /请先在侧栏选择资料/,
  );
  assert.equal(h.session.profile_2, undefined);
});
test("17 simultaneous newgrad tabs plus internships stay bound across refresh/cross-domain redirects and global switches", async () => {
  const h = setup();
  const outcomes = await Promise.all(
    Array.from({ length: 17 }, (_, i) =>
      h.launch({
        jobId: i.toString(16).padStart(24, "0"),
        kind: "newgrad",
        url: "https://jobs.example/job/" + i,
        active: false,
      }),
    ),
  );
  assert(outcomes.every((r) => r.data?.ok));
  await h.launch({
    jobId: "f".repeat(24),
    kind: "intern",
    url: "https://jobs.example/intern",
  });
  for (let id = 2; id < 19; id++) {
    h.tabs.get(id).url = "https://other-ats.example/application/" + id;
    const p = await h.scope.ensure({ tab: { id }, url: h.tabs.get(id).url });
    assert.equal(p.id, "ng");
    assert.equal(p.profile.employmentData.sponsorship, true);
  }
  assert.equal((await h.scope.ensure({ tab: { id: 19 } })).id, "intern");
});
test("Apply child tab inherits its Profile identity before first fill; worker restart keeps the binding", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/1",
  });
  h.tabs.set(90, {
    id: 90,
    openerTabId: 2,
    url: "https://other-ats.example/apply",
  });
  assert.equal((await h.scope.ensure({ tab: { id: 90 } })).id, "intern");
  const restart = setup(h.data, h.session, h.server);
  restart.tabs.set(90, h.tabs.get(90));
  assert.equal((await restart.scope.ensure({ tab: { id: 90 } })).id, "intern");
});

test("an Apply child's first filling round refreshes inherited facts and revision from the cloud", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/inherited-facts",
  });
  const parent = await h.scope.selected(2);
  const readsBefore = h.reads.length;
  h.cloud.intern.profile.profileName = "Updated synthetic intern profile";
  h.cloud.intern.last_sync = "2026-09-20T02:00:00Z";
  const tab = {
    id: 90,
    openerTabId: 2,
    url: "https://other-ats.example/apply",
  };
  h.tabs.set(tab.id, tab);

  const current = await h.scope.context({ tab }, { refresh: true });

  assert.equal(current.id, "intern");
  assert.equal(current.profileName, h.cloud.intern.profile.profileName);
  assert.equal(current.revision, h.cloud.intern.last_sync);
  assert.equal(h.reads.length, readsBefore + 1);
  assert.equal(h.session["jobsTabBinding:90"].websiteJobId, "a".repeat(24));
  assert.equal((await h.scope.selected(2)).profileName, parent.profileName);
  assert.equal((await h.scope.selected(2)).lastSync, parent.lastSync);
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

test("an Apply child recovers its restored opener before the opener content script starts", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/restore-parent",
  });
  const restart = setup(h.data, {}, h.server);
  restart.tabs.set(80, { id: 80, url: "https://jobs.example/restore-parent" });
  restart.tabs.set(81, {
    id: 81,
    openerTabId: 80,
    url: "https://other-ats.example/application/unknown",
  });
  assert.equal((await restart.scope.ensure({ tab: { id: 81 } })).id, "intern");
  assert.equal(restart.session.profile_80.id, "intern");
  assert.equal(
    restart.session["jobsTabBinding:81"].websiteJobId,
    "a".repeat(24),
  );
});

test("parallel first-frame requests and an explicit override commit in order within one tab", async () => {
  const h = setup(newgradOnly());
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
    if (first && Array.isArray(keys) && keys.includes("jobsProfileChoices")) {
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
test("browser-restored exact URL recovers identity; ambiguous profiles wait for the person's choice", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "b".repeat(24),
    url: "https://jobs.example/restore",
  });
  const restart = setup(h.data, {}, h.server);
  restart.tabs.set(80, { id: 80, url: "https://jobs.example/restore" });
  assert.equal((await restart.scope.ensure({ tab: { id: 80 } })).id, "intern");
  const records = structuredClone(h.data);
  records.jobsTabProfileRecoveryV2[4] = {
    ...records.jobsTabProfileRecoveryV2[2],
    id: "ng",
    profile: { profileName: "Newgrad" },
  };
  // Website links persist for 14 days; this case is a page whose link expired.
  delete records.jobsWebsiteLinksV2;
  const conflict = setup(records);
  conflict.tabs.set(80, { id: 80, url: "https://jobs.example/restore" });
  await assert.rejects(
    conflict.scope.ensure({ tab: { id: 80 } }),
    /请先在侧栏选择资料/,
  );
  assert.equal(await conflict.scope.needsChoice({ tab: { id: 80 } }), true);
});

test("new tabs fetch facts by pinned ID and share one current snapshot throughout a round", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/fresh",
  });
  const sender = { tab: { id: 2 } };
  const facts = {
    willingToRelocate: true,
    willingToWorkOnsite: true,
    hasRelatedPeopleAtWork: false,
    aiNotes: "Confirmed fixture facts",
  };
  h.cloud.intern.profile.applicationData = facts;
  const result = await h.scope.context(sender, { refresh: true });
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.profile.applicationData)),
    facts,
  );
  assert.equal(result.id, "intern");
  assert.equal(result.revision, h.cloud.intern.last_sync);
  const readsBeforeFields = [...h.reads];
  for (let i = 0; i < 5; i++)
    assert.equal((await h.scope.context(sender)).id, "intern");
  assert.deepEqual(
    h.reads,
    readsBeforeFields,
    "ordinary field reads reuse the round, not the network",
  );
  assert.equal(
    h.data.jobsTabProfileRecoveryV2[2].profile,
    undefined,
    "durable recovery stores no old content",
  );
  assert.equal(h.reloaded.length, 0);
});

test("legacy same-URL journals with different content restore one identity and fetch new cloud facts", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/legacy",
  });
  const old = h.data.jobsTabProfileRecoveryV2[2];
  old.profile = { profileName: "Intern" };
  h.data.jobsTabProfileRecoveryV2[3] = {
    ...structuredClone(old),
    profile: {
      profileName: "Intern",
      applicationData: { aiNotes: "outdated" },
    },
  };
  const restart = setup(h.data, {}, h.server);
  restart.tabs.set(80, { id: 80, url: "https://jobs.example/legacy" });
  restart.cloud.intern.profile.applicationData = {
    aiNotes: "Current complete notes",
  };
  const result = await restart.scope.context(
    { tab: { id: 80 } },
    { refresh: true },
  );
  assert.equal(result.id, "intern");
  assert.equal(
    result.profile.applicationData.aiNotes,
    "Current complete notes",
  );
  assert(
    Object.values(restart.data.jobsTabProfileRecoveryV2).every(
      (row) => !("profile" in row),
    ),
  );
  assert.equal(restart.reloaded.length, 0);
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

test("new round checks cannot overwrite a concurrent manual Profile identity change", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/race",
  });
  let release, entered;
  const started = new Promise((r) => (entered = r)),
    waiting = new Promise((r) => (release = r));
  const original = h.sync.profileRequest;
  h.sync.profileRequest = async (args) => {
    entered();
    await waiting;
    return original(args);
  };
  const fresh = h.scope.context({ tab: { id: 2 } }, { refresh: true });
  await started;
  const override = h.scope.select(2, h.cloud.ng);
  release();
  assert.equal((await fresh).id, "intern");
  await override;
  assert.equal(h.session.profile_2.id, "ng");
  assert.equal(h.data.jobsTabProfileRecoveryV2[2].id, "ng");
});
test("ordinary browsing is not pinned; missing mapping stops autofill but never native navigation", async () => {
  const h = setup({ jobsProfilesList: [{ id: "ng", profileName: "Renamed" }] });
  await h.scope.ensure({ tab: { id: 1 } }, false);
  assert.equal(h.session.profile_1, undefined);
  assert.equal(h.data.jobsTabProfileRecoveryV2, undefined);
  const result = await h.launch({
    jobId: "c".repeat(24),
    kind: "intern",
    url: "https://jobs.example/1",
  });
  assert.match(result.error, /请先在侧栏选择资料/);
  assert.equal(h.tabs.size, 2);
  assert.equal(h.tabs.get(2).url, "https://jobs.example/1");
  assert.equal(h.session.profile_2, undefined);
});

test("website list refresh cannot mutate an active tab; a failed list refresh preserves native links and fresh tab reads", async () => {
  const h = setup();
  await h.launch({
    jobId: "d".repeat(24),
    kind: "intern",
    url: "https://jobs.example/1",
  });
  h.refresh.profiles = async () => {
    h.cloud.intern.profile.employmentData.sponsorship = true;
    return h.session.jobsProfilesList;
  };
  await h.launch({
    jobId: "e".repeat(24),
    kind: "intern",
    url: "https://jobs.example/2",
  });
  assert.equal(h.session.profile_2.profile.employmentData.sponsorship, false);
  assert.equal(h.session.profile_3.profile.employmentData.sponsorship, true);
  h.refresh.profiles = async () => {
    throw Error("Server unavailable");
  };
  const result = await h.launch({
    jobId: "f".repeat(24),
    kind: "intern",
    url: "https://jobs.example/3",
  });
  assert.equal(result.data.ok, true);
  assert.equal(h.tabs.size, 4);
  assert.equal(h.session.profile_4.profile.employmentData.sponsorship, true);
});

test("browser shutdown retains recovery and an explicit tab override updates it immediately", async () => {
  const h = setup();
  await h.launch({
    jobId: "d".repeat(24),
    kind: "intern",
    url: "https://jobs.example/restore",
  });
  await h.scope.select(2, {
    id: "ng",
    profile: h.cloud.ng.profile,
  });
  await h.removed[0](2, { isWindowClosing: true });
  const restart = setup(h.data, {}, h.server);
  restart.tabs.set(50, { id: 50, url: "https://jobs.example/restore" });
  assert.equal((await restart.scope.ensure({ tab: { id: 50 } })).id, "ng");
  assert.equal(
    restart.session["jobsTabBinding:50"].websiteJobId,
    "d".repeat(24),
  );
  await restart.removed[0](50, { isWindowClosing: false });
  assert.equal(restart.data.jobsTabProfileRecoveryV2[50], undefined);
});

test("restoration distinguishes job query and hash routes, while ignoring tracking tags and retaining no raw tokens", async () => {
  for (const [internUrl, ngUrl] of [
    [
      "https://ats.example/careers?job=intern&token=PRIVATE_LOGIN",
      "https://ats.example/careers?job=ng&token=PRIVATE_LOGIN",
    ],
    ["https://ats.example/careers#/intern", "https://ats.example/careers#/ng"],
  ]) {
    const h = setup();
    await h.launch({ kind: "intern", jobId: "a".repeat(24), url: internUrl });
    await h.launch({ kind: "newgrad", jobId: "b".repeat(24), url: ngUrl });
    const restart = setup(h.data, {}, h.server);
    const tracked = new URL(internUrl);
    tracked.searchParams.set("utm_source", "test");
    restart.tabs.set(80, { id: 80, url: tracked.href });
    restart.tabs.set(81, { id: 81, url: ngUrl });
    assert.equal(
      (await restart.scope.ensure({ tab: { id: 80 } })).id,
      "intern",
    );
    assert.equal((await restart.scope.ensure({ tab: { id: 81 } })).id, "ng");
    assert(
      !JSON.stringify(h.data.jobsTabProfileRecoveryV2).includes(
        "PRIVATE_LOGIN",
      ),
    );
  }
});

test("Apply child captures its parent before first fill even when the parent closes, and an explicit website launch wins", async () => {
  const h = setup();
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: "https://jobs.example/1",
  });
  const child = { id: 90, openerTabId: 2, url: "about:blank" };
  h.tabs.set(90, child);
  const capture = h.created[0](child);
  h.tabs.delete(2);
  await h.removed[0](2, { isWindowClosing: false });
  await capture;
  child.url = "https://ats.example/application";
  assert.equal((await h.scope.ensure({ tab: { id: 90 } })).id, "intern");
  assert.equal(h.session["jobsTabBinding:90"].websiteJobId, "a".repeat(24));
  await h.scope.select(1, h.cloud.ng);
  await h.launch({
    kind: "intern",
    jobId: "b".repeat(24),
    url: "https://jobs.example/2",
  });
  assert.equal(h.session.profile_3.id, "intern");
});

test("website links survive an extension reload and cover later steps of the same posting", async () => {
  const h = setup(),
    job = "e".repeat(24);
  await h.request({
    type: "jobs:site-links",
    links: [
      {
        kind: "intern",
        jobId: job,
        url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Seattle/Engineer_R-55555",
      },
    ],
  });
  // Reloading the extension clears session storage, never the website links.
  for (const key of Object.keys(h.session)) delete h.session[key];
  const tab = {
    id: 70,
    url: "https://acme.wd5.myworkdayjobs.com/Careers/job/Seattle-WA/Engineer_R-55555/apply/applyManually",
    active: true,
  };
  h.tabs.set(70, tab);
  const value = await h.scope.ensure({ tab });
  assert.equal(value.id, "intern");
  assert.equal(value.selectionSource, "resolved");
  assert.equal(h.session["jobsTabBinding:70"].websiteJobId, job);
});

test("a page opened outside the website asks the server once and binds that job pool", async () => {
  const h = setup(),
    job = "f".repeat(24),
    calls = [];
  h.sync.resolveJob = async (url, hint) => {
    calls.push([url, hint]);
    return { state: "matched", job_id: job, kinds: ["intern"] };
  };
  const tab = {
    id: 71,
    url: "https://job-boards.greenhouse.io/acme/jobs/4455667",
    active: false,
  };
  h.tabs.set(71, tab);
  const value = await h.scope.ensure({ tab }, false);
  assert.equal(
    calls.length,
    1,
    "an identified application asks the server once",
  );
  assert.equal(value.id, "intern");
  assert.equal(value.selectionSource, "resolved");
  assert.equal(h.session["jobsTabBinding:71"].websiteJobId, job);
  const other = {
    id: 72,
    url: "https://job-boards.greenhouse.io/acme/jobs/4455667?gh_src=agent",
  };
  h.tabs.set(72, other);
  await h.scope.ensure({ tab: other });
  assert.equal(calls.length, 1, "one lookup per job identity");
});

test("a job listed as both kinds uses its own choice or waits; unknown pages use the only tag in use", async () => {
  const a = "a".repeat(24),
    c = "c".repeat(24);
  const h = setup({ jobsProfileChoices: { [a]: "intern" } });
  let job = a;
  h.sync.resolveJob = async () => ({
    state: "matched",
    job_id: job,
    kinds: ["intern", "newgrad"],
  });
  const tab = { id: 73, url: "https://careers.example.com/jobs/1234567" };
  h.tabs.set(73, tab);
  assert.equal((await h.scope.ensure({ tab })).id, "intern");
  job = c;
  const other = { id: 74, url: "https://careers.example.com/jobs/2222222" };
  h.tabs.set(74, other);
  await assert.rejects(h.scope.ensure({ tab: other }), /请先在侧栏选择资料/);
  assert.equal(await h.scope.ensure({ tab: other }, false), null);
  assert.equal(await h.scope.needsChoice({ tab: other }), true);
  h.sync.resolveJob = async () => {
    throw Error("offline");
  };
  const offline = { id: 75, url: "https://careers.example.com/jobs/7654321" };
  h.tabs.set(75, offline);
  await assert.rejects(h.scope.ensure({ tab: offline }), /请先在侧栏选择资料/);
  assert.equal(await h.scope.needsChoice({ tab: offline }), true);
  const single = setup(newgradOnly());
  single.sync.resolveJob = h.sync.resolveJob;
  single.tabs.set(75, offline);
  assert.equal(await single.scope.needsChoice({ tab: offline }), false);
  const value = await single.scope.ensure({ tab: offline });
  assert.equal(value.id, "ng");
  assert.equal(value.selectionSource, "default");
});

test("a job in both pools keeps the Profile of the board it was opened from when the other board republishes it", async () => {
  const job = "d".repeat(24),
    url = "https://jobs.lever.co/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const h = setup({}, {}, [{ url, jobId: job, kinds: ["newgrad", "intern"] }]);
  // Opened from the internship board, whose row shows the Intern Profile.
  await h.request({
    type: "jobs:site-links",
    links: [
      { jobId: job, kind: "intern", url, profileId: "intern", launched: true },
    ],
  });
  h.tabs.set(7, { id: 7, url, active: true });
  assert.equal((await h.scope.ensure({ tab: h.tabs.get(7) })).id, "intern");
  // The full-time board renders later and publishes the same posting.
  await h.request({
    type: "jobs:site-links",
    links: [{ jobId: job, kind: "newgrad", url, profileId: "ng" }],
  });
  const rows = Object.values(h.data.jobsWebsiteLinksV2).filter(
    (row) => row.jobId === job,
  );
  assert(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.profileId, "intern");
    assert.equal(row.launchedKind, "intern");
    assert.equal(row.launched, true);
  }
  h.tabs.set(8, { id: 8, url, active: true });
  assert.equal((await h.scope.ensure({ tab: h.tabs.get(8) })).id, "intern");
  // 改用资料 on the board it was opened from still follows.
  h.cloud.intern2 = {
    ...structuredClone(h.cloud.intern),
    id: "intern2",
    profile: {
      ...structuredClone(h.cloud.intern.profile),
      profileName: "Intern 2",
    },
  };
  h.session.jobsProfilesList.push({
    id: "intern2",
    profileName: "Intern 2",
    tag: "internship",
    isDefault: false,
  });
  await h.request({
    type: "jobs:site-links",
    links: [{ jobId: job, kind: "intern", url, profileId: "intern2" }],
  });
  for (const row of Object.values(h.data.jobsWebsiteLinksV2).filter(
    (row) => row.jobId === job,
  ))
    assert.equal(row.profileId, "intern2");
});

test("the choice gate ignores the binding of the tab's previous job and reads the cached Profile list", async () => {
  const h = setup({
    jobsProfilesList: [
      { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
      { id: "intern", profileName: "Intern", tag: null, isDefault: false },
    ],
  });
  let refreshes = 0;
  const refresh = h.refresh.profiles;
  h.refresh.profiles = async () => {
    refreshes++;
    return refresh();
  };
  await h.launch({
    kind: "newgrad",
    jobId: "a".repeat(24),
    url: "https://job-boards.greenhouse.io/acme/jobs/1111111",
  });
  assert.equal(h.session.profile_2.id, "ng");
  const url = "https://job-boards.greenhouse.io/acme/jobs/2222222";
  await h.request({
    type: "jobs:site-links",
    links: [{ kind: "intern", jobId: "c".repeat(24), url }],
  });
  const tab = h.tabs.get(2);
  tab.url = url;
  refreshes = 0;
  // The same employer's other job: the newgrad binding is about to be dropped.
  assert.equal(await h.scope.needsChoice({ tab, url }), true);
  assert.equal(refreshes, 0, "a cached list answers without the network");
  // A login step of the bound job keeps it.
  const login = h.tabs.get(2);
  login.url = "https://job-boards.greenhouse.io/acme/jobs/1111111";
  assert.equal(
    await h.scope.needsChoice({ tab: login, url: login.url }),
    false,
  );
});

test("an unbound opener whose job has a Profile spares its Apply child the choice", async () => {
  const h = setup();
  const parent = "https://job-boards.greenhouse.io/acme/jobs/3333333";
  await h.request({
    type: "jobs:site-links",
    links: [{ kind: "newgrad", jobId: "e".repeat(24), url: parent }],
  });
  h.tabs.set(30, { id: 30, url: parent });
  const child = {
    id: 31,
    url: "https://login.example.test/sso",
    openerTabId: 30,
  };
  h.tabs.set(31, child);
  assert.equal(
    await h.scope.needsChoice({ tab: child, url: child.url }),
    false,
  );
  const orphan = { id: 32, url: "https://login.example.test/sso" };
  h.tabs.set(32, orphan);
  assert.equal(
    await h.scope.needsChoice({ tab: orphan, url: orphan.url }),
    true,
  );
});

test("a choice gate that cannot decide in time waits for the choice; a later decision needing none wakes the page", async () => {
  for (const [seed, wakes] of [
    [newgradOnly(), true],
    [{}, false],
  ]) {
    const h = setup(seed);
    let answer;
    h.sync.resolveJob = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const tab = { id: 40, url: "https://careers.example.com/jobs/4444444" };
    h.tabs.set(40, tab);
    const started = Date.now();
    // Never a start that filling would then stop: the page waits.
    assert.equal(await h.scope.needsChoice({ tab, url: tab.url }), true);
    assert(Date.now() - started < 5000);
    assert.deepEqual(h.tabMessages, []);
    answer({ state: "unmatched" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Only the tag in use applies: the waiting page is told, as after a choice.
    assert.deepEqual(
      JSON.parse(JSON.stringify(h.tabMessages)),
      wakes ? [[40, { type: "jobs:profile-chosen" }]] : [],
    );
  }
});

test("another posting of the same employer the website does not list starts its own choice; one tag in use keeps the tab's Profile", async () => {
  const first = "https://job-boards.greenhouse.io/acme/jobs/1111111",
    other = "https://job-boards.greenhouse.io/acme/jobs/2222222";
  const resolve = async (url) =>
    url.includes("1111111")
      ? { state: "matched", job_id: "a".repeat(24), kinds: ["intern"] }
      : { state: "unmatched" };
  // Both tags in use: the intern posting's Profile never carries over.
  const h = setup();
  h.sync.resolveJob = resolve;
  await h.launch({
    kind: "intern",
    jobId: "a".repeat(24),
    url: first,
    profileId: "intern",
    launched: true,
  });
  assert.equal(h.session.profile_2.id, "intern");
  const tab = h.tabs.get(2);
  tab.url = other;
  await h.updates[0](2, { url: other }, tab);
  assert.equal(await h.scope.needsChoice({ tab, url: other }), true);
  await assert.rejects(
    h.scope.context({ tab, url: other }, { refresh: true }),
    /请先在侧栏选择资料/,
  );
  assert.equal(h.session.profile_2, undefined);
  // Nothing journaled the other posting under the intern Profile.
  h.tabs.set(30, { id: 30, url: other });
  assert.equal(
    await h.scope.needsChoice({ tab: h.tabs.get(30), url: other }),
    true,
  );
  // An Apply child on another unlisted posting asks too; on its own
  // posting's next step it shares the opener's Profile.
  tab.url = first;
  await h.scope.ensure({ tab });
  const child = { id: 40, url: other, openerTabId: 2 };
  h.tabs.set(40, child);
  assert.equal(await h.scope.needsChoice({ tab: child, url: other }), true);
  await assert.rejects(
    h.scope.context({ tab: child, url: other }, { refresh: true }),
    /请先在侧栏选择资料/,
  );
  const step = { id: 41, url: first + "/apply", openerTabId: 2 };
  h.tabs.set(41, step);
  assert.equal(await h.scope.needsChoice({ tab: step, url: step.url }), false);
  assert.equal((await h.scope.ensure({ tab: step })).id, "intern");
  // Only the full-time tag in use: a chosen non-default Profile stays with
  // the tab (and its Apply children) on another unlisted posting.
  const single = setup({
    jobsProfilesList: [
      { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
      { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
      { id: "intern", profileName: "Intern", tag: null, isDefault: false },
    ],
  });
  single.cloud.ng2 = {
    ...structuredClone(single.cloud.ng),
    id: "ng2",
    profile: {
      ...structuredClone(single.cloud.ng.profile),
      profileName: "Backend",
    },
  };
  single.sync.resolveJob = async () => ({ state: "unmatched" });
  single.tabs.set(50, { id: 50, url: first });
  await single.scope.select(50, single.cloud.ng2);
  single.tabs.get(50).url = other;
  assert.equal(
    await single.scope.needsChoice({ tab: single.tabs.get(50), url: other }),
    false,
  );
  assert.equal(
    (await single.scope.ensure({ tab: single.tabs.get(50) })).id,
    "ng2",
  );
  single.tabs.set(51, { id: 51, url: other, openerTabId: 50 });
  assert.equal(
    (await single.scope.ensure({ tab: single.tabs.get(51) })).id,
    "ng2",
  );
});

test("a choice made before the page's job resolves stays the application's choice once it does", async () => {
  const job = "e".repeat(24),
    top = "https://careers.acme.example/open-roles",
    frame = "https://www.comeet.com/jobs/acme/AB.CDE/software-engineer/FG.HIJ";
  // Listed in both pools while both tags are in use: only the person chooses.
  const h = setup();
  h.sync.resolveJob = async (url) =>
    url.includes("comeet.com")
      ? { state: "matched", job_id: job, kinds: ["newgrad", "intern"] }
      : { state: "unmatched" };
  h.tabs.set(11, { id: 11, url: top, active: true });
  h.chrome.scripting = {
    executeScript: async () => [
      { frameId: 0, documentId: "top", result: { url: top, direct: false } },
      { frameId: 3, documentId: "doc-3", result: { url: frame, direct: true } },
    ],
  };
  const sender = {
    tab: { id: 11, url: top },
    url: frame,
    frameId: 3,
    documentId: "doc-3",
  };
  assert.equal(await h.scope.needsChoice(sender), true);
  // The side panel reads the top page, whose own lookup finds no job.
  const chosen = await h.popup({
    action: "select",
    tabId: 11,
    profileId: "ng",
    url: top,
  });
  assert.equal(chosen.data.profileId, "ng");
  assert.equal(await h.scope.needsChoice(sender), false);
  assert.equal((await h.scope.context(sender, { refresh: true })).id, "ng");
  assert.equal(h.session["jobsTabBinding:11"].websiteJobId, job);
  assert.equal(h.data.jobsTabProfileRecoveryV2[11].websiteJobId, job);
  // A lookup that failed when the person chose and succeeds later.
  const later = setup();
  let online = false;
  later.sync.resolveJob = async () => {
    if (!online) throw Error("offline");
    return {
      state: "matched",
      job_id: "d".repeat(24),
      kinds: ["newgrad", "intern"],
    };
  };
  const url = "https://jobs.lever.co/acme/cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee";
  later.tabs.set(9, { id: 9, url, active: true });
  const page = { tab: { id: 9 }, url };
  assert.equal(await later.scope.needsChoice(page), true);
  await later.popup({ action: "select", tabId: 9, profileId: "intern", url });
  online = true;
  assert.equal(await later.scope.needsChoice(page), false);
  assert.equal((await later.scope.ensure(page)).id, "intern");
  assert.equal(later.session["jobsTabBinding:9"].websiteJobId, "d".repeat(24));
});

test("a row opened from the full-time board keeps its Profile when the server's title rule calls the job an internship", async () => {
  const job = "b".repeat(24),
    url = "https://jobs.lever.co/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const h = setup(
    {
      jobsProfilesList: [
        { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
        { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
        {
          id: "intern",
          profileName: "Intern",
          tag: "internship",
          isDefault: true,
        },
      ],
      jobsProfileChoices: { [job + ":newgrad"]: "ng2" },
    },
    {},
    [],
  );
  h.cloud.ng2 = {
    ...structuredClone(h.cloud.ng),
    id: "ng2",
    profile: { ...structuredClone(h.cloud.ng.profile), profileName: "Backend" },
  };
  h.sync.resolveJob = async () => ({
    state: "matched",
    job_id: job,
    kinds: ["intern"],
  });
  await h.request({
    type: "jobs:site-links",
    links: [
      { jobId: job, kind: "newgrad", url, profileId: "ng2", launched: true },
    ],
  });
  h.tabs.set(7, { id: 7, url, active: true });
  assert.equal((await h.scope.ensure({ tab: h.tabs.get(7) })).id, "ng2");
  const view = (await h.popup({ action: "read", tabId: 7 })).data;
  assert.equal(view.jobKind, "intern", "the job keeps its own kind");
  assert.equal(view.profileId, "ng2");
});

test("choosing on a page whose started run stopped for the choice restarts it without the stop confirmation or a pause", async () => {
  const h = setup();
  const url = "https://job-boards.greenhouse.io/acme/jobs/6666666";
  h.sync.resolveJob = async () => ({
    state: "matched",
    job_id: "f".repeat(24),
    kinds: ["newgrad", "intern"],
  });
  h.tabs.set(60, { id: 60, url });
  const calls = [];
  h.context.applicationActive = async () => true;
  h.context.applicationRun = async (...args) => calls.push(args);
  h.context.readPanelRecord = async (tabId, kind) =>
    tabId === 60 && kind === "status" ? { phase: "choose-profile" } : null;
  const view = (await h.popup({ action: "read", tabId: 60 })).data;
  assert.equal(view.running, false);
  assert.equal(view.needsChoice, true);
  const chosen = await h.popup({
    action: "select",
    tabId: 60,
    profileId: "intern",
    url,
  });
  assert.equal(chosen.data.profileId, "intern");
  assert.deepEqual(calls, [], "nothing to stop or pause");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.tabMessages)), [
    [60, { type: "jobs:profile-chosen" }],
  ]);
});

test("another listed posting opened in the same tab is rebound when filling starts", async () => {
  const h = setup(),
    first = "a".repeat(24),
    second = "c".repeat(24);
  await h.launch({
    kind: "newgrad",
    jobId: first,
    url: "https://job-boards.greenhouse.io/acme/jobs/1111111",
  });
  h.sync.resolveJob = async (url) =>
    url.includes("2222222")
      ? { state: "matched", job_id: second, kinds: ["intern"] }
      : { state: "unmatched" };
  const tab = h.tabs.get(2);
  tab.url = "https://accounts.example.com/login";
  await h.updates[0](2, { url: tab.url }, tab);
  assert.equal(
    (await h.scope.ensure({ tab })).id,
    "ng",
    "a login page keeps the bound job",
  );
  tab.url = "https://job-boards.greenhouse.io/acme/jobs/2222222";
  await h.updates[0](2, { url: tab.url }, tab);
  const value = await h.scope.ensure({ tab });
  assert.equal(value.id, "intern");
  assert.equal(h.session["jobsTabBinding:2"].websiteJobId, second);
});

test("a first filling round binds once and a later round still fetches fresh facts", async () => {
  const h = setup();
  const tab = {
    id: 91,
    url: "https://job-boards.greenhouse.io/acme/jobs/1111111",
  };
  h.tabs.set(tab.id, tab);
  let lookups = 0,
    syncs = 0;
  h.sync.resolveJob = async () => {
    lookups++;
    return { state: "matched", job_id: "b".repeat(24), kinds: ["newgrad"] };
  };
  h.refresh.forProfile = async () => {
    syncs++;
    return { ok: true };
  };
  const first = await h.scope.context({ tab }, { refresh: true });
  assert.equal(h.reads.length, 1);
  assert.equal(syncs, 1);
  assert.equal(lookups, 1);
  assert.equal(first.revision, h.cloud.ng.last_sync);
  h.cloud.ng.profile.profileName = "Updated synthetic profile";
  h.cloud.ng.last_sync = "2026-09-20T02:00:00Z";
  const second = await h.scope.context({ tab }, { refresh: true });
  assert.equal(h.reads.length, 2);
  assert.equal(syncs, 2);
  assert.equal(second.revision, h.cloud.ng.last_sync);
  assert.equal(h.session.profile_91.profileName, "Updated synthetic profile");
});

test("concurrent filling rounds each verify their own Profile record in order", async () => {
  const h = setup(newgradOnly());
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

test("current status resolution feeds binding without another network lookup", async () => {
  const h = setup(),
    tab = { id: 92, url: "https://job-boards.greenhouse.io/acme/jobs/1111111" };
  h.tabs.set(tab.id, tab);
  await h.scope.rememberResolution(
    tab.url,
    { state: "matched", job_id: "d".repeat(24), kinds: ["newgrad"] },
    h.privateSession.epoch,
  );
  h.sync.resolveJob = async () => {
    throw Error("must reuse the just-verified job identity");
  };
  assert.equal((await h.scope.context({ tab }, { refresh: true })).id, "ng");
  await h.privateSession.clear();
  await assert.rejects(
    h.scope.rememberResolution(
      tab.url,
      { state: "matched", job_id: "d".repeat(24), kinds: ["newgrad"] },
      h.privateSession.epoch - 1,
    ),
    /连接|session|会话/i,
  );
});

test("popup exposes only bound attachment metadata and the same effective settings as filling", async () => {
  const h = setup({
    settings: {
      autofillSettings: { autoSubmit: true, autoClickNextPage: false },
    },
    autofillEnabled: false,
  });
  h.cloud.ng.profile.resumeData = {
    fileName: "synthetic.pdf",
    resumeBase64: "PRIVATE-BINARY",
    dateUploaded: "2026-10-01",
  };
  h.tabs.set(2, { id: 2, url: "https://jobs.example/role/2" });
  await h.scope.select(2, h.cloud.ng);
  const reply = await h.popup({ action: "read", tabId: 2 });
  assert.equal(reply.data.resume.fileName, "synthetic.pdf");
  assert.equal(reply.data.profileUpdatedAt, h.cloud.ng.last_sync);
  assert.equal(reply.data.settings.enabled, false);
  assert.equal(reply.data.settings.autofillSettings.autoSubmit, true);
  assert(!JSON.stringify(reply).includes("PRIVATE-BINARY"));
});

// Both tags in use, with a second full-time Profile the person can choose.
function withBackend() {
  const h = setup(
    {
      jobsProfilesList: [
        { id: "ng", profileName: "Newgrad", tag: "newgrad", isDefault: true },
        { id: "ng2", profileName: "Backend", tag: "newgrad", isDefault: false },
        {
          id: "intern",
          profileName: "Intern",
          tag: "internship",
          isDefault: true,
        },
      ],
    },
    {},
    [],
  );
  h.cloud.ng2 = {
    ...structuredClone(h.cloud.ng),
    id: "ng2",
    profile: { ...structuredClone(h.cloud.ng.profile), profileName: "Backend" },
  };
  return h;
}

test("an Apply child the website lists under its opener's job keeps the opener's chosen or launched Profile", async () => {
  // Regression: a listed child decided from its job alone, so the person's
  // choice and the launched row's Profile gave way to a title rule's default.
  const job = "b".repeat(24),
    hub = "https://careers.acme.example/jobs/123",
    ats = "https://job-boards.greenhouse.io/acme/jobs/123";
  // (2) The row the person launched from the full-time board; the server's
  // title rule calls the job an internship.
  const launched = withBackend();
  launched.sync.resolveJob = async () => ({
    state: "matched",
    job_id: job,
    kinds: ["intern"],
  });
  await launched.request({
    type: "jobs:site-links",
    links: [
      {
        jobId: job,
        kind: "newgrad",
        url: hub,
        profileId: "ng2",
        launched: true,
      },
    ],
  });
  launched.tabs.set(7, { id: 7, url: hub, active: true });
  assert.equal(
    (await launched.scope.ensure({ tab: launched.tabs.get(7) })).id,
    "ng2",
  );
  // Apply opens a new tab (target=_blank) straight on the ATS posting.
  const child = { id: 8, url: ats, openerTabId: 7 };
  launched.tabs.set(8, child);
  assert.equal(
    await launched.scope.needsChoice({ tab: child, url: ats }),
    false,
  );
  assert.equal((await launched.scope.ensure({ tab: child })).id, "ng2");
  // (1) The person's side-panel choice on the hub.
  const manual = withBackend();
  manual.sync.resolveJob = async () => ({
    state: "matched",
    job_id: job,
    kinds: ["newgrad"],
  });
  manual.tabs.set(7, { id: 7, url: hub, active: true });
  const chosen = await manual.popup({
    action: "select",
    tabId: 7,
    profileId: "ng2",
    url: hub,
  });
  assert.equal(chosen.data.profileId, "ng2");
  manual.tabs.set(8, { id: 8, url: ats, openerTabId: 7 });
  const kept = await manual.scope.ensure({ tab: manual.tabs.get(8) });
  assert.equal(kept.id, "ng2");
  assert.equal(kept.selectionSource, "manual");
  // A child listed under another job is that job's own application.
  const other = withBackend();
  other.sync.resolveJob = async (url) => ({
    state: "matched",
    job_id: url === hub ? job : "c".repeat(24),
    kinds: url === hub ? ["newgrad"] : ["intern"],
  });
  other.tabs.set(7, { id: 7, url: hub, active: true });
  await other.popup({ action: "select", tabId: 7, profileId: "ng2", url: hub });
  other.tabs.set(8, { id: 8, url: ats, openerTabId: 7 });
  assert.equal(
    (await other.scope.ensure({ tab: other.tabs.get(8) })).id,
    "intern",
  );
});

test("a careers-page choice holds on the listed posting its tab reaches next, and the posting after that is evaluated anew", async () => {
  // Regression: a choice made on a careers page that names no employer,
  // posting or listed job was replaced by the job's default when the same
  // tab's Apply reached the employer's listed ATS posting.
  const careers = "https://careers.acme.example/jobs/engineer-123",
    ats = "https://job-boards.greenhouse.io/acme/jobs/4012345",
    other = "https://jobs.lever.co/beta/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    job = "a".repeat(24),
    next = "9".repeat(24);
  const h = withBackend();
  h.sync.resolveJob = async (url) =>
    url === ats
      ? { state: "matched", job_id: job, kinds: ["newgrad"] }
      : url === other
        ? { state: "matched", job_id: next, kinds: ["intern"] }
        : { state: "unmatched" };
  h.tabs.set(4, { id: 4, url: careers, active: true });
  assert.equal(
    await h.scope.needsChoice({ tab: h.tabs.get(4), url: careers }),
    true,
  );
  await h.popup({ action: "select", tabId: 4, profileId: "ng2", url: careers });
  const tab = h.tabs.get(4);
  tab.url = ats;
  await h.updates[0](4, { url: ats }, tab);
  assert.equal(await h.scope.needsChoice({ tab, url: ats }), false);
  const kept = await h.scope.ensure({ tab });
  assert.equal(kept.id, "ng2");
  assert.equal(kept.selectionSource, "manual");
  assert.equal(h.session["jobsTabBinding:4"].websiteJobId, job);
  assert.ok(h.session["jobsTabBinding:4"].posting, "bound to that posting");
  // Another posting in the same tab is its own application.
  tab.url = other;
  await h.updates[0](4, { url: other }, tab);
  const bound = await h.scope.ensure({ tab });
  assert.equal(bound.id, "intern");
  assert.equal(bound.selectionSource, "resolved");
  assert.equal(h.session["jobsTabBinding:4"].websiteJobId, next);
  // A choice made on a posting the website does not list stays with that
  // posting: another employer's listed job is evaluated anew.
  const unlisted = withBackend();
  const alpha =
    "https://jobs.lever.co/alpha/11111111-2222-3333-4444-555555555555";
  unlisted.sync.resolveJob = async (url) =>
    url === other
      ? { state: "matched", job_id: next, kinds: ["intern"] }
      : { state: "unmatched" };
  unlisted.tabs.set(5, { id: 5, url: alpha, active: true });
  await unlisted.popup({
    action: "select",
    tabId: 5,
    profileId: "ng2",
    url: alpha,
  });
  const second = unlisted.tabs.get(5);
  second.url = other;
  await unlisted.updates[0](5, { url: other }, second);
  assert.equal((await unlisted.scope.ensure({ tab: second })).id, "intern");
});

test("a launched Dayforce posting keeps its Profile on its own application form", async () => {
  // Regression: every candidate-portal path named its own posting, so the
  // /apply/manualApplication form of the launched posting dropped the
  // binding and waited for a choice.
  const page =
      "https://jobs.dayforcehcm.com/en-US/acme/candidateportal/jobs/123",
    form = page + "/apply/manualApplication?applicationSource=Manual",
    job = "b".repeat(24);
  const h = withBackend();
  const posting = h.context.JobsJobMatch.posting;
  assert.equal(posting(form), posting(page));
  assert.equal(
    posting(page.replace("candidateportal", "CANDIDATEPORTAL")),
    posting(page),
  );
  assert.notEqual(posting(page.replace("/123", "/124")), posting(page));
  assert.equal(
    posting("https://jobs.dayforcehcm.com/en-US/acme/candidateportal/profile"),
    null,
  );
  h.sync.resolveJob = async (url) =>
    url === page
      ? { state: "matched", job_id: job, kinds: ["newgrad"] }
      : { state: "unmatched" };
  await h.launch({
    kind: "newgrad",
    jobId: job,
    url: page,
    profileId: "ng2",
    launched: true,
  });
  assert.equal(h.session.profile_2?.id, "ng2");
  const tab = h.tabs.get(2);
  tab.url = form;
  await h.updates[0](2, { url: form }, tab);
  assert.equal(await h.scope.needsChoice({ tab, url: form }), false);
  assert.equal((await h.scope.ensure({ tab })).id, "ng2");
  assert.equal(h.session["jobsTabBinding:2"].websiteJobId, job);
});

test("a remembered lookup without a hint never moves a page off the job its opener or launched link names", async () => {
  // Regression: jobs:application-status remembered the server's reply for a
  // posting listed under jobs [A, B] without a hint (A), and the cache gave
  // it to the hinted lookup, so job B's Apply child and B's own launched
  // page took A's default.
  const hub = "https://careers.acme.example/jobs/123",
    ats = "https://job-boards.greenhouse.io/acme/jobs/4012345",
    A = "a".repeat(24),
    B = "b".repeat(24);
  const server = (h) => {
    // The server picks the hint when the posting is listed under it.
    h.sync.resolveJob = async (url, hint) =>
      url === ats
        ? {
            state: "matched",
            job_id: [A, B].includes(hint) ? hint : A,
            job_ids: [A, B],
            kinds: ["newgrad"],
            matched_by: "url",
          }
        : url === hub
          ? { state: "matched", job_id: B, kinds: ["newgrad"] }
          : { state: "unmatched" };
    // The page's status check (shell.js) resolves it without a hint.
    return async () =>
      h.scope.rememberResolution(
        ats,
        await h.sync.resolveJob(ats),
        h.privateSession.epoch,
      );
  };
  for (const order of ["before", "after"]) {
    const h = withBackend();
    const status = server(h);
    await h.request({
      type: "jobs:site-links",
      links: [
        {
          jobId: B,
          kind: "newgrad",
          url: hub,
          profileId: "ng2",
          launched: true,
        },
      ],
    });
    h.tabs.set(7, { id: 7, url: hub, active: true });
    assert.equal((await h.scope.ensure({ tab: h.tabs.get(7) })).id, "ng2");
    const child = { id: 8, url: ats, openerTabId: 7 };
    h.tabs.set(8, child);
    if (order === "before") await status();
    assert.equal(await h.scope.needsChoice({ tab: child, url: ats }), false);
    if (order === "after") await status();
    assert.equal((await h.scope.ensure({ tab: child })).id, "ng2", order);
    assert.equal(h.session["jobsTabBinding:8"].websiteJobId, B, order);
    await status();
    assert.equal((await h.scope.ensure({ tab: child })).id, "ng2", order);
  }
  // A page launched straight from B's row keeps B and its Profile.
  const direct = withBackend();
  const status = server(direct);
  await direct.launch({
    kind: "newgrad",
    jobId: B,
    url: ats,
    profileId: "ng2",
    launched: true,
  });
  await status();
  assert.equal(
    (await direct.scope.ensure({ tab: direct.tabs.get(2) })).id,
    "ng2",
  );
  assert.equal(direct.session["jobsTabBinding:2"].websiteJobId, B);
});

test("a shared sign-in page journaled under one posting never binds that Profile to another posting while both tags are in use", async () => {
  // Regression: the recovery journal matched the tenant's shared sign-in URL
  // that posting A's binding had visited and bound A's choice to posting B.
  const a =
      "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=111&lang=en",
    login =
      "https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en",
    b = "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=222&lang=en",
    apply =
      "https://acme.taleo.net/careersection/2/jobapply.ftl?job=222&lang=en";
  const h = setup();
  h.sync.resolveJob = async () => ({ state: "unmatched" });
  h.tabs.set(5, { id: 5, url: a, active: true });
  await h.popup({ action: "select", tabId: 5, profileId: "intern", url: a });
  const tab = h.tabs.get(5);
  for (const url of [login, b, login, apply]) {
    tab.url = url;
    await h.updates[0](5, { url }, tab);
    if (url === login && h.session["jobsTabBinding:5"]) continue;
    assert.equal(await h.scope.needsChoice({ tab, url }), true, url);
    await assert.rejects(
      h.scope.context({ tab, url }, { refresh: true }),
      /请先在侧栏选择资料/,
    );
  }
  // A restored page that names its posting is still recovered.
  delete h.session.profile_5;
  delete h.session["jobsTabBinding:5"];
  tab.url = a;
  assert.equal((await h.scope.ensure({ tab })).id, "intern");
});

test("a live application on an unlisted page that names no posting keeps its Profile across an extension reload", async () => {
  // Regression: with the session cleared, the recovery journal answered only
  // a page that names its posting, so the live form asked for a Profile
  // again while both tags were in use.
  const form = "https://jobs.jobvite.com/acme/job/oAbCdEf/apply",
    step = form + "?step=2";
  const h = setup();
  h.sync.resolveJob = async () => ({ state: "unmatched" });
  assert.equal(h.context.JobsJobMatch.posting(form), null);
  h.tabs.set(5, { id: 5, url: form, active: true });
  await h.popup({ action: "select", tabId: 5, profileId: "intern", url: form });
  const tab = h.tabs.get(5);
  tab.url = step;
  await h.updates[0](5, { url: step }, tab);
  // The extension reload clears session storage; the local journal stays.
  for (const key of Object.keys(h.session))
    if (key !== "jobsProfilesList") delete h.session[key];
  assert.equal(await h.scope.needsChoice({ tab, url: step }), false);
  assert.equal((await h.scope.ensure({ tab })).id, "intern");
  // Such a page is recovered only from its own tab's journal.
  const other = { id: 6, url: step, active: false };
  h.tabs.set(6, other);
  assert.equal(await h.scope.needsChoice({ tab: other, url: step }), true);
});

test("a careers-page choice an Apply child inherits before its posting never decides a listed posting the child reaches", async () => {
  // Regression: the inherited copy counted as a choice made in the child's
  // own tab, so every child the careers page opened at about:blank or on a
  // sign-in page kept it on any employer's listed posting, while a child
  // opened straight on its posting was evaluated anew.
  const careers = "https://careers.acme.example/jobs",
    signin = "https://login.example-sso.com/account/login",
    postings = [
      "https://job-boards.greenhouse.io/acme/jobs/4012345",
      "https://jobs.lever.co/other/2b1e7c9a-1111-2222-3333-444455556666",
    ],
    jobs = ["1".repeat(24), "2".repeat(24)];
  const h = setup();
  h.sync.resolveJob = async (url) => {
    const index = postings.indexOf(url);
    return index < 0
      ? { state: "unmatched" }
      : {
          state: "matched",
          job_id: jobs[index],
          job_ids: [jobs[index]],
          kinds: ["newgrad"],
          matched_by: "url",
        };
  };
  h.tabs.set(5, { id: 5, url: careers, active: true });
  await h.popup({
    action: "select",
    tabId: 5,
    profileId: "intern",
    url: careers,
  });
  const open = async (id, url) => {
    const tab = { id, url, openerTabId: 5 };
    h.tabs.set(id, tab);
    await h.created[0](tab);
    return tab;
  };
  const reach = async (tab, url) => {
    tab.url = url;
    await h.updates[0](tab.id, { url }, tab);
    assert.equal(await h.scope.needsChoice({ tab, url }), false, url);
    return h.scope.ensure({ tab });
  };
  // Opened at about:blank: the child shares the choice until its posting.
  for (const [index, url] of postings.entries()) {
    const tab = await open(20 + index, "about:blank");
    assert.equal(h.session[`profile_${tab.id}`]?.id, "intern");
    assert.equal((await reach(tab, url)).id, "ng", url);
    assert.equal(
      h.session[`jobsTabBinding:${tab.id}`].websiteJobId,
      jobs[index],
    );
  }
  // Opened on a sign-in page that names no posting, then the posting.
  const signedIn = await open(30, signin);
  assert.equal((await h.scope.ensure({ tab: signedIn })).id, "intern");
  assert.equal((await reach(signedIn, postings[1])).id, "ng");
  // As a child opened straight on its posting.
  const direct = await open(9, postings[0]);
  assert.equal((await h.scope.ensure({ tab: direct })).id, "ng");
});

test("a person's choice decides the run gate without waiting for a slow job lookup, and a late decision is not asked again", async () => {
  // Regression: the gate awaited the server even for a page the person had
  // chosen for; every restart timed out again and woke the page again.
  const url = "https://job-boards.greenhouse.io/acme/jobs/7777777";
  const slowly = (h) => {
    let calls = 0;
    h.sync.resolveJob = () =>
      new Promise((resolve) => {
        calls++;
        setTimeout(() => resolve({ state: "unmatched" }), 1700);
      });
    return () => calls;
  };
  const h = setup();
  const lookups = slowly(h);
  h.tabs.set(70, { id: 70, url, active: true });
  await h.popup({ action: "select", tabId: 70, profileId: "ng", url });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The choice itself wakes the page once.
  const woken = h.tabMessages.length;
  const before = lookups();
  for (let round = 0; round < 3; round++) {
    const started = Date.now();
    assert.equal(
      await h.scope.needsChoice({ tab: h.tabs.get(70), url }),
      false,
    );
    assert(Date.now() - started < 1000, "decided without the lookup");
  }
  assert.equal(lookups(), before, "no lookup per restart");
  await new Promise((resolve) => setTimeout(resolve, 1800));
  assert.equal(h.tabMessages.length, woken, "no further wake");
  // Without a choice: one tag in use decides after the gate gave up. The
  // page is woken once, and its restarted gate passes at once.
  const late = setup(newgradOnly());
  const asked = slowly(late);
  const tab = { id: 71, url: "https://careers.example.com/jobs/7171717" };
  late.tabs.set(71, tab);
  assert.equal(await late.scope.needsChoice({ tab, url: tab.url }), true);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(JSON.parse(JSON.stringify(late.tabMessages)), [
    [71, { type: "jobs:profile-chosen" }],
  ]);
  const count = asked();
  const started = Date.now();
  assert.equal(await late.scope.needsChoice({ tab, url: tab.url }), false);
  assert(Date.now() - started < 1000);
  assert.equal(asked(), count);
  assert.equal(late.tabMessages.length, 1, "woken once");
});

test("re-choosing on a sign-in page keeps the application's posting, so another posting still asks", async () => {
  // Regression: the re-choice recorded only the sign-in URL, so the binding
  // forgot its posting and employer and carried to posting B.
  const a =
      "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=111&lang=en",
    login =
      "https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en",
    b = "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=222&lang=en";
  const h = setup();
  h.sync.resolveJob = async () => ({ state: "unmatched" });
  h.tabs.set(5, { id: 5, url: a, active: true });
  await h.popup({ action: "select", tabId: 5, profileId: "intern", url: a });
  const { companyKey, posting } = h.session["jobsTabBinding:5"];
  assert.ok(companyKey && posting);
  const tab = h.tabs.get(5);
  tab.url = login;
  await h.updates[0](5, { url: login }, tab);
  const again = await h.popup({
    action: "select",
    tabId: 5,
    profileId: "ng",
    url: login,
  });
  assert.equal(again.data.profileId, "ng");
  assert.equal(h.session["jobsTabBinding:5"].companyKey, companyKey);
  assert.equal(h.session["jobsTabBinding:5"].posting, posting);
  tab.url = b;
  await h.updates[0](5, { url: b }, tab);
  assert.equal(await h.scope.needsChoice({ tab, url: b }), true);
});

test("the receipt page of the bound posting keeps the binding and its website job", async () => {
  // Regression: a receipt with its own path (Lever /thanks, JazzHR
  // /apply/confirm) counted as another posting and dropped the binding.
  for (const [posting, steps] of [
    [
      "https://jobs.lever.co/acme/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      ["/apply", "/thanks"],
    ],
    [
      "https://acme.applytojob.com/apply/AbCdEf1234/Software-Engineer",
      ["", "https://acme.applytojob.com/apply/confirm/AbCdEf1234"],
    ],
  ]) {
    const job = "a".repeat(24);
    const h = setup();
    h.sync.resolveJob = async (url) =>
      url === posting
        ? { state: "matched", job_id: job, kinds: ["newgrad", "intern"] }
        : { state: "unmatched" };
    await h.launch({
      kind: "newgrad",
      jobId: job,
      url: posting,
      profileId: "ng",
      launched: true,
    });
    const tab = h.tabs.get(2);
    for (const step of steps) {
      tab.url = step.startsWith("https:") ? step : posting + step;
      await h.updates[0](2, { url: tab.url }, tab);
    }
    assert.equal(h.session.profile_2?.id, "ng", tab.url);
    assert.equal(h.session["jobsTabBinding:2"].websiteJobId, job);
    const view = (await h.popup({ action: "read", tabId: 2 })).data;
    assert.equal(view.needsChoice, false);
    assert.equal(view.profileId, "ng");
  }
});
