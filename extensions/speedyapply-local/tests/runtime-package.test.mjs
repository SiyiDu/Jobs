import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { canReadAccount } from "../source/account-access.js";
import { careerPostingHint } from "../source/configuration.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";
initializeJobMatchRules();
initializeJobMatch();
const worker = await readModule(
  new URL("../source/background-api.js", import.meta.url),
  "utf8",
);
const platformConfig = await readModule(
  new URL("../src/custom/platform-config.js", import.meta.url),
  "utf8",
);
const shell = await readModule(
  new URL("../source/content/shell.js", import.meta.url),
  "utf8",
);
const titleMessages = await readModule(
  new URL("../source/content/shared/runtime-messages.js", import.meta.url),
  "utf8",
);
const profileReader = await readModule(
  new URL("../source/content/shared/profiles.js", import.meta.url),
  "utf8",
);
const profileContract = await readModule(
  new URL("../src/custom/profile-contract.js", import.meta.url),
  "utf8",
);
const registration = await readModule(
  new URL("../source/runtime-registration.js", import.meta.url),
  "utf8",
);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("only the extension account popup can clear login memory", async () => {
  const h = fixture();
  let clears = 0;
  try {
    h.w.chrome.runtime.getURL = (path) => "chrome-extension://jobs/" + path;
    h.w.chrome.runtime.onConnect = { addListener() {} };
    h.w.signInMemory = () => ({
      clear: async () => {
        clears++;
        return { ok: true };
      },
    });
    h.w.eval(worker);
    const popup = { id: "jobs", url: "chrome-extension://jobs/popup.html" };
    const message = { type: "jobs:sign-in-memory-clear" };
    for (const sender of [
      { ...popup, id: "other" },
      { ...popup, tab: { id: 1 } },
      { ...popup, url: "https://example.myworkdayjobs.com/login" },
      { ...popup, url: "chrome-extension://jobs/panel.html" },
    ])
      await assert.rejects(
        h.w.handle(message, sender),
        /Account settings required/,
      );
    assert.equal(clears, 0);
    assert.equal((await h.w.handle(message, popup)).ok, true);
    assert.equal(clears, 1);
  } finally {
    h.close();
  }
});

test("UKG hosted account configuration works before URL.parse and limits credential access to the bound top document", async () => {
  const h = fixture();
  const shared = "https://signin-us.ultipro.com/u/signup?state=synthetic-url";
  const posting =
    "https://recruiting2.ultipro.com/fixture/JobBoard/12345678-abcd-1234-abcd-123456789abc/OpportunityDetail?opportunityId=12345678-0000-1234-abcd-123456789abc";
  const sender = {
    id: "jobs",
    tab: { id: 42, url: shared },
    url: shared,
    frameId: 0,
    documentId: "active",
  };
  let accountSource,
    liveDocument = sender.documentId,
    profile = null,
    reads = 0;
  try {
    h.w.URL.parse = undefined;
    Object.assign(h.w.chrome.runtime, {
      id: "jobs",
      onMessage: { addListener() {}, removeListener() {} },
      onConnect: { addListener() {} },
    });
    h.w.canReadAccount = canReadAccount;
    h.w.applicationRun = async () => ({ state: "started", accountSource });
    h.w.chrome.tabs = {
      get: async () => ({ url: shared }),
      sendMessage: async (_id, _msg, { documentId }) =>
        documentId === liveDocument ? { url: shared } : null,
    };
    h.w.chrome.storage = {
      local: {
        get: async (keys) => {
          if (keys.includes("autofillAccount")) reads++;
          return { autofillAccount: { useProfileEmail: true } };
        },
      },
    };
    h.w.JobsTabProfiles = {
      ensure: async (_sender, fallback, source) => {
        assert.equal(fallback, false);
        assert.equal(source, posting);
        return profile;
      },
    };
    h.w.eval(worker);
    const config = (from = sender) =>
      h.w.handle({ type: "getAutofillConfig" }, from);
    assert.equal((await config()).accountSettings.canReadLocal, false);
    assert.equal(reads, 0);
    accountSource = posting;
    assert.equal((await config()).accountSettings.canReadLocal, false);
    profile = { profile: { contactData: { email: "bound@example.invalid" } } };
    assert.deepEqual(
      JSON.parse(JSON.stringify((await config()).accountSettings)),
      {
        canReadLocal: true,
        useProfileEmail: true,
        accountEmail: "bound@example.invalid",
      },
    );
    assert.equal(
      (await config({ ...sender, frameId: 1 })).accountSettings.canReadLocal,
      false,
    );
    liveDocument = "replacement";
    assert.equal((await config()).accountSettings.canReadLocal, false);
  } finally {
    h.close();
  }
});

test("account credentials stay within supported same-origin documents, including trusted child frames", async () => {
  const h = fixture();
  const good = "https://fixture.myworkdayjobs.com/apply";
  try {
    h.w.chrome.runtime.onConnect = { addListener() {} };
    const reads = [];
    h.w.chrome.storage = {
      local: {
        get: async (keys) => {
          reads.push(keys);
          return {
            autofillAccount: {
              accountEmail: "fixture@example.invalid",
              accountPassword: "synthetic-only",
              useProfileEmail: true,
            },
          };
        },
      },
    };
    h.w.JobsTabProfiles = {
      selected: async () => null,
      ensure: async () => ({
        profile: { contactData: { email: "fixture@example.invalid" } },
      }),
    };
    h.w.canReadAccount = canReadAccount;
    h.w.eval(worker);
    for (const [url, tabUrl, frameId, allowed, origin] of [
      [good, good, 0, true],
      [good, good, 1, false],
      [good, good, 1, true, new URL(good).origin],
      [good, good, 1, false, "null"],
      [good, good, 1, false, "https://unrelated.invalid"],
      [good, good, 0, false, "null"],
      [good, good, -1, false, new URL(good).origin],
      [good, good, undefined, false, new URL(good).origin],
      [good, good, 1.5, false, new URL(good).origin],
      [
        good,
        "https://other.myworkdayjobs.com/apply",
        1,
        false,
        new URL(good).origin,
      ],
      [good, good, 1, false, ""],
      [good, "https://other.myworkdayjobs.com/apply", 0, false],
      [
        "https://fixture.invalid/a.myworkdayjobs.com/",
        "https://fixture.invalid/a.myworkdayjobs.com/",
        0,
        false,
      ],
      [
        "https://fixture.myworkdayjobs.com.invalid/",
        "https://fixture.myworkdayjobs.com.invalid/",
        0,
        false,
      ],
      [
        "https://jobs.ashbyhq.com/example",
        "https://jobs.ashbyhq.com/example",
        0,
        false,
      ],
      [
        good.replace("https:", "http:"),
        good.replace("https:", "http:"),
        0,
        false,
      ],
    ]) {
      const config = await h.w.handle(
        { type: "getAutofillConfig" },
        { id: "jobs", tab: { id: 1, url: tabUrl }, url, frameId, origin },
      );
      assert.equal(config.accountSettings.canReadLocal, allowed, url);
      assert.equal(reads.at(-1).includes("autofillAccount"), allowed);
      assert.equal(config.accountSettings.accountPassword, undefined);
      assert(!JSON.stringify(config).includes("synthetic-only"));
    }
    for (const host of [
      "jobs.icims.com",
      "jobs.successfactors.eu",
      "recruiting.ultipro.com",
      "careers.tiktok.com",
      "jobs.dayforcehcm.com",
    ]) {
      const url = `https://${host}/`;
      assert.equal(
        canReadAccount({ url, tab: { url }, frameId: 0 }),
        true,
        host,
      );
    }
  } finally {
    h.close();
  }
});
function fixture(
  url = "https://jobs.ashbyhq.com/example/job/application",
  html = "",
  fromJobs = true,
) {
  const w = new JSDOM("<!doctype html>" + html, {
      url,
      runScripts: "outside-only",
    }).window,
    sent = [],
    runs = [];
  w.jobsAdapterRoutes = [
    {
      id: "ashby",
      script: async () => {},
      pattern: /jobs\.ashbyhq\.com\/example\/job\/application/,
    },
    { id: "phenom", script: async () => {}, selector: "head[data-ph-id]" },
  ];
  w.jobsRunAdapter = async (route, options) => {
    assert(w.jobsAdapterRoutes.includes(route));
    runs.push(options);
  };
  const profile = {
    profileName: "Intern",
    nameData: {},
    addressData: {},
    contactData: {},
    jobData: [],
    educationData: [],
    languageData: [],
    resumeData: {},
    websiteData: {},
    employmentData: {},
  };
  w.chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener() {}, removeListener() {} },
      sendMessage: async (message) => {
        sent.push(message);
        if (message.type === "getAutofillConfig")
          return {
            data: {
              enabled: true,
              autofillSettings: { saveResponses: true },
              accountSettings: {},
            },
          };
        if (message.type === "jobs:application-run")
          return {
            data: {
              state: message.action === "read" ? "" : "started",
              fromJobs,
            },
          };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "profile-id", profile } };
        if (
          ["storeJobDetails", "jobs:job-title-observed"].includes(message.type)
        )
          return { ok: true };
        return { data: { applied: false } };
      },
    },
  };
  w.TextEncoder = TextEncoder;
  w.JobsJobMatch = JobsJobMatch;
  w.eval(titleMessages);
  w.eval(profileContract);
  w.eval(profileReader);
  w.eval(platformConfig);
  w.eval(shell);
  return {
    w,
    sent,
    runs,
    close: () => {
      w.dispatchEvent(new w.Event("pagehide"));
      w.close();
    },
  };
}
test("metadata lookup cannot hide preparation or delay starting the current form", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  const gate = Promise.withResolvers();
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (message) =>
    message.type === "jobs:job-title-observed" ? gate.promise : send(message);
  const task = h.w.startPage(h.w.lifecycle());
  for (let i = 0; i < 80 && !h.runs.length; i++) await tick();
  assert.equal(h.runs.length, 1);
  assert(
    h.sent.some(
      (m) => m.type === "jobs:panel-status" && m.phase === "preparing",
    ),
  );
  gate.resolve({ ok: true });
  await task;
});
for (const confirmed of [false, true])
  test(`a late prior-attempt lookup cannot replace the current form's real filling progress (confirmed=${confirmed})`, async (t) => {
    const h = fixture();
    t.after(() => h.close());
    const gate = Promise.withResolvers();
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) =>
      message.type === "jobs:application-status" ? gate.promise : send(message);
    h.w.jobsRunAdapter = async (_route, options) => {
      await options.setMessage("ai-filling");
    };
    await h.w.startPage(h.w.lifecycle());
    gate.resolve({ data: { applied: true, confirmed } });
    await tick();
    await tick();
    assert.equal(
      h.sent.filter((m) => m.type === "jobs:panel-status").at(-1).phase,
      "ai-filling",
    );
  });
test("Workday account startup survives standalone login while posting status checks remain enforced", async () => {
  const posting =
    "https://cae.wd3.myworkdayjobs.com/en-US/career/job/Arlington%2C-TX/Weapons-Simulation-Software-Co-Op_123873/apply/applyManually";
  const login =
    "https://aero.wd5.myworkdayjobs.com/en-US/external/login?redirect=%2Fen-US%2Fexternal%2Fjob%2FEl-Segundo%252C-CA%2FXMLNAME-2027-Software-Systems-Engineer-and-Acquisition-Intern_R016431%2Fapply%2FapplyManually";
  for (const scenario of [
    { url: login, lookups: 0, runs: 1 },
    { url: login.split("?")[0], lookups: 0, runs: 1 },
    { url: posting, lookups: 1, runs: 1 },
    { url: posting, lookups: 1, runs: 1, fail: true },
  ]) {
    const h = fixture(scenario.url);
    let lookups = 0;
    const account = {
      accountEmail: "fixture@example.invalid",
      accountPassword: "synthetic-fixture-only",
    };
    try {
      h.w.jobsAdapterRoutes = [
        { script: async () => {}, pattern: /\.myworkdayjobs\.com\// },
      ];
      h.w.JobsJobMatch = JobsJobMatch;
      h.w.JobsRequests = {
        resolveJob: async (url) => {
          lookups++;
          publicJobUrl(url); // Real identity guard which originally blocked login.
          if (scenario.fail) throw Error("Status unavailable");
          return {
            application: {
              submitted: true,
              confirmed: true,
              label: "Already applied",
            },
          };
        },
      };
      h.w.JobsTabProfiles = {
        ensure: async () => null,
        selected: async () => null,
      };
      Object.assign(h.w.chrome.runtime, {
        id: "jobs",
        onMessage: { addListener() {}, removeListener() {} },
        onConnect: { addListener() {} },
      });
      h.w.chrome.storage = {
        local: { get: async () => ({ autofillAccount: account }) },
        session: { get: async () => ({}), set: async () => {} },
      };
      h.w.canReadAccount = canReadAccount;
      h.w.chrome.tabs = { get: async () => ({ id: 1, url: scenario.url }) };
      h.w.applicationRun = async () => ({
        state: "started",
        id: "fixture-application",
      });
      h.w.endConfirmedApplication = async () => false;
      h.w.eval(worker);
      const sender = {
        id: "jobs",
        tab: { id: 1, url: scenario.url },
        url: scenario.url,
        frameId: 0,
      };
      h.w.chrome.runtime.sendMessage = async (message) => {
        h.sent.push(message);
        try {
          return { data: await h.w.handle(message, sender) };
        } catch (error) {
          return { error: error.message };
        }
      };
      await h.w.startPage();
      assert.equal(lookups, scenario.lookups, scenario.url);
      assert.equal(h.runs.length, scenario.runs, scenario.url);
      if (scenario.runs) {
        assert.equal(
          h.runs[0].accountSettings.accountEmail,
          account.accountEmail,
        );
        assert.equal(
          h.runs[0].accountSettings.accountPassword,
          account.accountPassword,
        );
        if (scenario.fail) continue;
        const status = await h.w.handle(
          { type: "jobs:application-status", url: scenario.url },
          sender,
        );
        assert.equal(status.applied, scenario.url === posting);
        if (scenario.url !== posting) assert.equal(status.unknown, true);
      }
      assert(!h.sent.some((message) => message.type === "saveApplication"));
    } finally {
      h.close();
    }
  }
});
test("native shell extracts job details, publishes side-panel status and obtains a fresh tab Profile", async () => {
  const h = fixture(
    undefined,
    '<script type="application/ld+json">{"@type":"JobPosting","title":"Fixture engineer","description":"<p>Build instruments</p>"}</script>',
  );
  try {
    assert.equal(await h.w.startPage(), true);
    assert.equal(h.runs.length, 1);
    for (
      let i = 0;
      i < 80 && !h.sent.some((message) => message.type === "storeJobDetails");
      i++
    )
      await tick();
    const details = h.sent.find(
      (message) => message.type === "storeJobDetails",
    );
    assert.equal(details.title, "Fixture engineer");
    assert.equal(details.description, "Build instruments");
    assert(!h.w.document.querySelector('[data-jobs-ui="status"]'));
    h.runs[0].setMessage("ai-review");
    await tick();
    assert(
      h.sent.some(
        (message) =>
          message.type === "jobs:panel-status" &&
          message.text === "有答案待你确认",
      ),
    );
    assert.equal((await h.runs[0].getProfile()).profileName, "Intern");
    assert.equal(h.sent.at(-1).refresh, true);
    h.runs[0].ctx.abort();
    assert(!h.w.document.querySelector('[data-jobs-ui="status"]'));
  } finally {
    h.close();
  }
});
test("a blocked configuration is presented once without an unhandled startup rejection or adapter run", async () => {
  const h = fixture();
  let requests = 0;
  h.w.chrome.runtime.sendMessage = async (message) => {
    h.sent.push(message);
    if (message.type === "getAutofillConfig") {
      requests++;
      return { error: "旧版插件的本地资料尚未完成受控迁移，自动填写已暂停" };
    }
    return { data: { applied: false } };
  };
  try {
    h.w.watchPage();
    await tick();
    assert(
      h.sent.some(
        (message) =>
          message.type === "jobs:panel-status" && /受控迁移/.test(message.text),
      ),
    );
    assert.equal(h.runs.length, 0);
    h.w.document.body.append(h.w.document.createElement("div"));
    await tick();
    assert.equal(requests, 1);
    assert.equal(
      h.w.document.querySelectorAll('[data-jobs-ui="status"]').length,
      0,
    );
  } finally {
    h.close();
  }
});
test("startup retries once before any adapter starts, then waits for recovery activity without a mutation retry loop", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  const send = h.w.chrome.runtime.sendMessage;
  const retries = new Map();
  let timer = 0,
    requests = 0,
    unavailable = true;
  h.w.setTimeout = (callback) => {
    retries.set(++timer, callback);
    return timer;
  };
  h.w.clearTimeout = (id) => retries.delete(id);
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "getAutofillConfig") {
      requests++;
      if (unavailable) return { error: "Synthetic startup unavailable" };
    }
    return send(message);
  };
  h.w.watchPage();
  await tick();
  assert.equal(h.runs.length, 0);
  assert.equal(retries.size, 1, "failed startup schedules bounded recovery");
  const retry = retries.values().next().value;
  retries.clear();
  retry();
  await tick();
  assert.equal(requests, 2);
  assert.equal(retries.size, 0, "persistent errors do not retry forever");
  h.w.document.body.append(h.w.document.createElement("div"));
  await tick();
  assert.equal(requests, 2, "rendering the failure cannot restart itself");
  unavailable = false;
  h.w.dispatchEvent(new h.w.Event("online"));
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(requests, 3, "simultaneous recovery events share one attempt");
  assert.equal(h.runs.length, 1);
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(h.runs.length, 1, "a recovered adapter is never replayed");
});
test("a transient startup failure recovers automatically and page exit cancels a scheduled retry", async (t) => {
  for (const leave of [false, true]) {
    const h = fixture();
    t.after(() => h.close());
    const send = h.w.chrome.runtime.sendMessage;
    const retries = new Map();
    let requests = 0;
    h.w.setTimeout = (callback) => {
      retries.set(1, callback);
      return 1;
    };
    h.w.clearTimeout = (id) => retries.delete(id);
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "getAutofillConfig" && ++requests === 1)
        return { error: "Synthetic interrupted startup" };
      return send(message);
    };
    h.w.watchPage();
    await tick();
    assert.equal(retries.size, 1);
    const retry = retries.get(1);
    if (leave) {
      h.w.dispatchEvent(new h.w.Event("pagehide"));
      assert.equal(retries.size, 0);
    }
    retry();
    await tick();
    assert.equal(requests, leave ? 1 : 2);
    assert.equal(h.runs.length, leave ? 0 : 1);
  }
});
test("an adapter exception cannot trigger automatic replay of potentially completed writes", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  let attempts = 0;
  h.w.jobsRunAdapter = async () => {
    attempts++;
    throw Error("Synthetic failure after adapter entry");
  };
  h.w.watchPage();
  await tick();
  h.w.dispatchEvent(new h.w.Event("focus"));
  h.w.document.body.append(h.w.document.createElement("div"));
  await tick();
  assert.equal(attempts, 1);
});
test("a superseded startup error cannot overwrite the recovered document or its started state", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  const send = h.w.chrome.runtime.sendMessage;
  const old = Promise.withResolvers();
  let requests = 0;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "getAutofillConfig" && ++requests === 1
      ? old.promise
      : send(message);
  const context = h.w.watchPage();
  await tick();
  context.abort("connection changed");
  await h.w.__jobsReconnectPage();
  assert.equal(h.runs.length, 1);
  await h.runs[0].setMessage("ai-filling");
  old.resolve({ error: "Synthetic obsolete startup error" });
  await tick();
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(h.runs.length, 1);
  assert(!h.sent.some((message) => /obsolete/.test(message.text || "")));
  assert.equal(
    h.sent.filter((message) => message.type === "jobs:panel-status").at(-1)
      .phase,
    "ai-filling",
  );
});
test("startup recovery still honors auto-start off and an already paused application", async (t) => {
  for (const state of ["ready", "paused"]) {
    const h = fixture();
    t.after(() => h.close());
    const send = h.w.chrome.runtime.sendMessage;
    let requests = 0,
      retry;
    h.w.setTimeout = (callback) => {
      retry = callback;
      return 1;
    };
    h.w.clearTimeout = () => {};
    h.w.chrome.runtime.sendMessage = (message) => {
      if (message.type === "getAutofillConfig") {
        if (++requests === 1)
          return Promise.resolve({ error: "Synthetic transient config" });
        return Promise.resolve({
          data: {
            enabled: true,
            autofillSettings: { autoStart: false },
            accountSettings: {},
          },
        });
      }
      if (message.type === "jobs:application-run") {
        assert.equal(message.action, "read");
        return Promise.resolve({ data: state === "paused" ? { state } : {} });
      }
      return send(message);
    };
    h.w.watchPage();
    await tick();
    retry();
    await tick();
    assert.equal(h.runs.length, 0);
    assert.equal(
      h.sent.filter((message) => message.type === "jobs:panel-status").at(-1)
        .phase,
      state === "paused" ? "paused" : "ready-to-start",
    );
  }
});
test("custom job domains wait for framework markers without uploading unrelated page contents", async () => {
  const h = fixture("https://custom-careers.example/job/fixture");
  try {
    h.w.watchPage();
    await tick();
    assert.equal(h.sent.length, 0);
    h.w.document.head.dataset.phId = "career";
    await tick();
    await tick();
    assert.equal(h.runs.length, 1);
    for (let i = 0; i < 10; i++)
      h.w.document.body.append(h.w.document.createElement("span"));
    await tick();
    assert.equal(h.runs.length, 1);
  } finally {
    h.close();
  }
});
test("SPA routing observes the actual URL and emits one location event without polling", async () => {
  const h = fixture("https://jobs.ashbyhq.com/example/job/overview");
  let observed;
  try {
    const context = h.w.watchPage();
    context.addEventListener(
      h.w,
      "jobs:locationchange",
      (event) => (observed = event.newUrl.href),
    );
    await tick();
    assert.equal(h.sent.length, 0);
    h.w.history.pushState({}, "", "/example/job/application");
    h.w.document.body.append(h.w.document.createElement("div"));
    await tick();
    await tick();
    assert.equal(h.runs.length, 1);
    assert.equal(observed, h.w.location.href);
  } finally {
    h.close();
  }
});
test("LinkedIn records only an observed completion for the current job", async () => {
  const h = fixture("https://www.linkedin.com/jobs/view/12345/");
  try {
    await h.w.startPage();
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      "<h2>Review application</h2>",
    );
    await tick();
    assert(!h.sent.some((x) => x.type === "saveApplication"));
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      "<h2>Application submitted</h2>",
    );
    await tick();
    assert.equal(h.sent.filter((x) => x.type === "saveApplication").length, 1);
    assert.equal(h.sent.at(-1).jobsSyncProof, "ats_confirmation");
    h.w.document.body.append(h.w.document.createElement("span"));
    await tick();
    assert.equal(h.sent.filter((x) => x.type === "saveApplication").length, 1);
  } finally {
    h.close();
  }
});
test("custom-domain injection checks branded iCIMS, Greenhouse and SuccessFactors postings without a local job binding", async () => {
  const calls = [],
    checked = [];
  let updated;
  vm.runInNewContext(registration, {
    URL,
    chrome: {
      tabs: { onUpdated: { addListener: (fn) => (updated = fn) } },
      scripting: { executeScript: async (options) => calls.push(options) },
    },
    JobsTabProfiles: {
      candidate: async (tab) => {
        checked.push(tab.url);
        return tab.id === 7;
      },
    },
    careerPostingHint,
  });
  updated(
    3,
    { status: "complete" },
    { id: 3, url: "https://example.test/news" },
  );
  updated(
    7,
    { status: "complete" },
    { id: 7, url: "https://custom-careers.example/job/fixture" },
  );
  updated(8, { status: "complete" }, { id: 8, url: "chrome://settings" });
  const icims = "https://careers.fixture.test/jobs/123?lang=en-us&icims=1";
  updated(9, { status: "complete" }, { id: 9, url: icims });
  const greenhouse = "https://careers.fixture.test/roles/456?gh_jid=456";
  updated(10, { status: "complete" }, { id: 10, url: greenhouse });
  const nested = "https://jobs.fixture.test/careers-home/jobs/123";
  updated(20, { status: "complete" }, { id: 20, url: nested });
  const successFactors =
    "https://work.fixture.test/job/City-Role/123/?ats=successfactors";
  updated(21, { status: "complete" }, { id: 21, url: successFactors });
  updated(
    22,
    { status: "complete" },
    {
      id: 22,
      url: "https://careers.fixture.test/job/City-Role/123?locale=fr_FR",
    },
  );
  const other = [
    nested + "/apply",
    nested + "?icims=0",
    nested.replace("jobs.fixture", "docs.fixture"),
    icims.replace("/123?", "/search?"),
    icims.replace("icims=1", "icims=0"),
    icims.replace("icims=1", "ref=icims%3D1"),
    greenhouse.replace("gh_jid=456", "gh_jid=non-numeric"),
    greenhouse + "&gh_jid=789",
    successFactors.replace("ats=successfactors", "ref=ats%3Dsuccessfactors"),
    successFactors.replace("/123/", "/other/"),
    successFactors.replace("/job/", "/talentcommunity/apply/"),
    successFactors + "&ats=other",
    "https://jobs.fixture.test/job/Role/123?ats=other",
    "https://docs.fixture.test/job/Role/123",
  ];
  for (const [index, url] of other.entries())
    updated(30 + index, { status: "complete" }, { id: 30 + index, url });
  await tick();
  assert.equal(calls.length, 6);
  const target = (id) =>
    JSON.parse(JSON.stringify(calls.find((call) => call.target.tabId === id)));
  assert.deepEqual(target(7), {
    target: { tabId: 7, allFrames: true },
    files: ["custom/runtime-bundle.js"],
  });
  for (const tabId of [9, 10, 20, 21, 22])
    assert.deepEqual(target(tabId), {
      target: { tabId, allFrames: false },
      files: ["custom/runtime-bundle.js"],
    });
  assert.deepEqual(checked, [
    "https://example.test/news",
    "https://custom-careers.example/job/fixture",
    ...other,
  ]);
});

const postingUrl =
  "https://pacificlife.wd1.myworkdayjobs.com/en-US/PacificLifeCareers/job/Newport-Beach-CA-700/Summer-2027-Data-Engineering-Internship_R17828";
const fullTitle = "Summer 2027 Data Engineering Internship";
const waymoPostingUrl =
  "https://careers.withwaymo.com/jobs/2027-summer-intern-ms-phd-software-engineer-mountain-view-california-united-states-20d2d61e-755a-483f-80df-2c1c196c2743?gh_jid=8250220";
const waymoTitle = "2027 Summer Intern, MS, PhD, Software Engineer";

test("a recognized custom posting reports its heading without an autofill adapter", async () => {
  const h = fixture(
    waymoPostingUrl,
    `<h1>${waymoTitle}</h1><div class="job-description">Build simulations</div>`,
  );
  try {
    h.w.watchPage();
    await tick();
    assert.deepEqual(
      structuredClone(
        h.sent.filter((message) => message.type === "jobs:job-title-observed"),
      ),
      [
        {
          type: "jobs:job-title-observed",
          title: waymoTitle,
          url: waymoPostingUrl,
        },
      ],
    );
    assert.equal(h.runs.length, 0);
    assert(
      h.sent.every((message) =>
        ["storeJobDetails", "jobs:job-title-observed"].includes(message.type),
      ),
    );
    h.w.dispatchEvent(new h.w.Event("focus"));
    await tick();
    assert.equal(h.sent.length, 2, "acknowledged metadata is deduplicated");

    h.w.document.head.dataset.phId = "career";
    await tick();
    assert.equal(
      h.runs.length,
      1,
      "metadata must not consume late adapter startup",
    );
  } finally {
    h.close();
  }
});

test("custom posting metadata retries late headings and failed acknowledgements without stale SPA titles", async () => {
  const h = fixture(
    waymoPostingUrl,
    '<title>Careers</title><div class="job-description">Build simulations</div>',
  );
  const send = h.w.chrome.runtime.sendMessage;
  let accepted = false;
  h.w.chrome.runtime.sendMessage = async (message) => {
    const response = await send(message);
    return message.type === "jobs:job-title-observed"
      ? { ok: accepted }
      : response;
  };
  const reports = () =>
    h.sent.filter((message) => message.type === "jobs:job-title-observed");
  try {
    h.w.watchPage();
    await tick();
    assert.equal(h.sent.length, 0);
    h.w.document.body.insertAdjacentHTML("beforeend", `<h1>${waymoTitle}</h1>`);
    await tick();
    assert.equal(reports().length, 1);
    accepted = true;
    h.w.dispatchEvent(new h.w.Event("online"));
    await tick();
    assert.equal(reports().length, 2);
    const next = waymoPostingUrl.replace("8250220", "8250221");
    h.w.history.pushState({}, "", next);
    h.w.dispatchEvent(new h.w.Event("popstate"));
    await tick();
    assert.equal(
      reports().length,
      2,
      "old heading must not rename a different posting",
    );
    h.w.document.querySelector("h1").textContent =
      "Simulation Engineering Intern";
    await tick();
    assert.equal(reports().at(-1).title, "Simulation Engineering Intern");
    assert.equal(reports().at(-1).url, next);
    assert.equal(h.runs.length, 0);
  } finally {
    h.close();
  }
});

test("metadata-only observation ignores non-job pages and document titles alone", async () => {
  for (const [url, html] of [
    ["https://custom-careers.example/news", "<h1>Company update</h1>"],
    ["https://careers.withwaymo.com/jobs", `<h1>${waymoTitle}</h1>`],
    [waymoPostingUrl, `<title>${waymoTitle}</title><h1>Apply now</h1>`],
  ]) {
    const h = fixture(url, html);
    try {
      h.w.watchPage();
      await tick();
      assert.equal(h.sent.length, 0, url);
      assert.equal(h.runs.length, 0);
    } finally {
      h.close();
    }
  }
});

function postingFixture(html = "") {
  const h = fixture(postingUrl, html);
  h.w.jobsAdapterRoutes = [{ pattern: /\.myworkdayjobs\.com\// }];
  h.w.chrome.runtime.sendMessage = async (message) => {
    h.sent.push(structuredClone(message));
    if (message.type === "getAutofillConfig")
      return { data: { enabled: false } };
    return { ok: true };
  };
  h.reports = () =>
    h.sent.filter((message) => message.type === "jobs:job-title-observed");
  return h;
}

test("JSON-LD posting title and employer are read as text, not as escaped HTML", async () => {
  const posting = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: "Graduate &ndash; Data &amp; AI &lt;b&gt;Engineer&lt;/b&gt;",
    hiringOrganization: { name: "Synthetic &amp; Partners" },
    description: "<p>Posting description</p>",
  };
  const h = postingFixture(
    `<script type="application/ld+json">${JSON.stringify(posting)}</script>`,
  );
  try {
    const details = h.w.extractJob();
    assert.equal(details.title, "Graduate – Data & AI <b>Engineer</b>");
    assert.equal(details.company, "Synthetic & Partners");
    assert.equal(h.w.document.querySelector("b"), null);
  } finally {
    h.close();
  }
});

test("generic headings wait for posting content and stop reporting after entering account steps", async () => {
  const url = "https://fixture.icims.com/jobs/123/research-engineer/job";
  const h = fixture(url, '<h1 class="iCIMS_Header">Research Engineer</h1>');
  h.w.jobsAdapterRoutes = [{ pattern: /\.icims\.com\// }];
  const reports = () =>
    h.sent.filter((message) => message.type === "jobs:job-title-observed");
  try {
    h.w.watchPage();
    await tick();
    assert.equal(reports().length, 0, "a heading alone is not a posting");
    const description = h.w.document.createElement("div");
    description.className = "iCIMS_JobContent";
    h.w.document.body.append(description);
    await tick();
    assert.equal(
      reports().length,
      0,
      "an empty loading container is insufficient",
    );
    description.textContent = "Build research tools";
    await tick();
    assert.equal(reports().at(-1).title, "Research Engineer");
    description.remove();
    h.w.history.pushState({}, "", url.replace(/\/job$/, "/login"));
    for (const title of [
      "Let's get started",
      "Welcome aboard",
      "Set up your profile",
    ]) {
      h.w.document.querySelector("h1").textContent = title;
      h.w.document.title = `Login | ${title}`;
      h.w.dispatchEvent(new h.w.Event("focus"));
      await tick();
      assert.equal(reports().length, 1, title);
      assert.equal(
        h.w.extractJob().title,
        "",
        "document titles cannot reintroduce step labels",
      );
    }
    h.w.history.pushState({}, "", url);
    h.w.document.querySelector("h1").textContent = "Updated Research Engineer";
    h.w.document.body.append(description);
    await tick();
    assert.equal(
      reports().at(-1).title,
      "Updated Research Engineer",
      "genuine corrections still backfill",
    );
    assert(!h.sent.some((message) => message.type === "saveApplication"));
  } finally {
    h.close();
  }
});

test("structured posting title wins over a step heading, including without visible description", async () => {
  const h = postingFixture(
    '<h1>Welcome aboard</h1><script type="application/ld+json">{"@type":"JobPosting","title":"Research Engineer"}</script>',
  );
  try {
    h.w.watchPage();
    await tick();
    assert.equal(h.reports().at(-1).title, "Research Engineer");
  } finally {
    h.close();
  }
});

test("opening a posting reports its full h2 title without autofill, Profile or application records", async () => {
  const h = postingFixture(
    `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2><h3>Similar Jobs (2)</h3>`,
  );
  try {
    h.w.watchPage();
    await tick();
    assert.deepEqual(h.reports(), [
      { type: "jobs:job-title-observed", title: fullTitle, url: postingUrl },
    ]);
    assert.equal(
      h.sent.find((message) => message.type === "storeJobDetails").title,
      fullTitle,
    );
    assert.equal(h.runs.length, 0);
    assert(
      !h.sent.some((message) =>
        /Profile|saveApplication|saveResponses/i.test(message.type),
      ),
    );
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      "<input><div>Form changed</div>",
    );
    h.w.dispatchEvent(new h.w.Event("focus"));
    await tick();
    assert.equal(h.reports().length, 1, "acknowledged titles are deduplicated");
  } finally {
    h.close();
  }
});

test("late heading and text updates feed both existing metadata paths", async () => {
  const h = postingFixture("<title>Careers</title><h3>Similar Jobs (2)</h3>");
  try {
    h.w.watchPage();
    await tick();
    assert.equal(h.reports().length, 0);
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2>`,
    );
    await tick();
    assert.equal(h.reports()[0].title, fullTitle);
    h.w.document.querySelector("h2").firstChild.data =
      "Updated Engineering Internship";
    await tick();
    assert.equal(h.reports().at(-1).title, "Updated Engineering Internship");
    assert.equal(
      h.sent.filter((message) => message.type === "storeJobDetails").at(-1)
        .title,
      "Updated Engineering Internship",
    );
  } finally {
    h.close();
  }
});

test("metadata mounting during account startup is observed after startup settles", async () => {
  const h = postingFixture();
  let release;
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "getAutofillConfig"
      ? new Promise((resolve) => {
          release = resolve;
        })
      : send(message);
  try {
    h.w.watchPage();
    await tick();
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2>`,
    );
    await tick();
    release({ data: { enabled: false } });
    await tick();
    assert.equal(h.reports().at(-1).title, fullTitle);
  } finally {
    h.close();
  }
});

test("SPA job navigation never sends the previous posting title with the new URL", async () => {
  const h = postingFixture(
    `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2>`,
  );
  try {
    h.w.watchPage();
    await tick();
    const next = postingUrl.replace("R17828", "R17829");
    h.w.history.pushState({}, "", next);
    h.w.document.body.insertAdjacentHTML(
      "beforeend",
      '<div data-automation-id="jobPostingDescription">Next job description</div>',
    );
    await tick();
    assert.equal(h.reports().length, 1);
    h.w.document.querySelector("h2").textContent =
      "Summer 2027 Actuarial Internship";
    await tick();
    assert.deepEqual(h.reports().at(-1), {
      type: "jobs:job-title-observed",
      title: "Summer 2027 Actuarial Internship",
      url: next,
    });
    assert(
      !h.sent.some(
        (message) => message.appUrl === next && message.title === fullTitle,
      ),
    );
  } finally {
    h.close();
  }
});

test("a failed title upload retries on reconnect without blocking page startup", async () => {
  const h = postingFixture(
    `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2>`,
  );
  const send = h.w.chrome.runtime.sendMessage;
  let release;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "jobs:job-title-observed"
      ? new Promise((resolve) => {
          h.sent.push(structuredClone(message));
          release = resolve;
        })
      : send(message);
  try {
    h.w.watchPage();
    await tick();
    assert(
      h.sent.some((message) => message.type === "getAutofillConfig"),
      "upload does not block startup",
    );
    release({ ok: false });
    await tick();
    h.w.chrome.runtime.sendMessage = send;
    h.w.dispatchEvent(new h.w.Event("online"));
    await tick();
    assert.equal(h.reports().length, 2);
    h.w.dispatchEvent(new h.w.Event("online"));
    await tick();
    assert.equal(h.reports().length, 2);
  } finally {
    h.close();
  }
});

test("closing a document during metadata storage prevents a delayed title report", async () => {
  const h = postingFixture(
    `<h2 data-automation-id="jobPostingHeader">${fullTitle}</h2>`,
  );
  const send = h.w.chrome.runtime.sendMessage;
  let release;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "storeJobDetails"
      ? new Promise((resolve) => {
          release = resolve;
        })
      : send(message);
  try {
    h.w.watchPage();
    await tick();
    h.w.dispatchEvent(new h.w.Event("pagehide"));
    release({ ok: true });
    await tick();
    assert.equal(h.reports().length, 0);
  } finally {
    h.close();
  }
});

test("temporary job context retains the title through form steps and resets for another job", async () => {
  const session = {};
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener() {}, removeListener() {} },
        onConnect: { addListener() {} },
      },
      storage: {
        local: { get: async () => ({}) },
        session: {
          get: async (key) => ({ [key]: session[key] }),
          set: async (data) => Object.assign(session, data),
        },
      },
    },
  });
  vm.runInContext(worker, context);
  const sender = { id: "jobs", tab: { id: 7 }, url: postingUrl };
  const store = (message) =>
    context.handle({ type: "storeJobDetails", ...message }, sender);
  await store({
    appUrl: postingUrl,
    title: fullTitle,
    observedTitle: fullTitle,
    description: "Posting description",
  });
  const h = postingFixture(
    "<h1>Let's get started</h1><title>Login | Let's get started</title>",
  );
  try {
    h.w.history.replaceState({}, "", postingUrl + "/apply");
    const details = h.w.extractJob();
    assert.equal(details.observedTitle, "");
    await store(details);
    assert.equal(session.job_7.title, fullTitle);
    assert.equal(session.job_7.description, "Posting description");
    await store({
      appUrl: postingUrl.replace("R17828", "R17829"),
      title: "",
      observedTitle: "",
      description: "",
    });
    assert.equal(session.job_7.title, "");
    assert.equal(session.job_7.description, "");
  } finally {
    h.close();
  }
});

test("local account configuration does not bind a Profile, while Profile email still resolves it", async () => {
  const h = fixture();
  let binds = 0,
    useProfileEmail = false;
  try {
    h.w.chrome.runtime.id = "jobs";
    h.w.chrome.runtime.onMessage = { addListener() {} };
    h.w.chrome.runtime.onConnect = { addListener() {} };
    h.w.chrome.storage = {
      local: {
        get: async () => ({
          autofillAccount: {
            useProfileEmail,
            accountEmail: "local@example.invalid",
          },
        }),
      },
    };
    h.w.JobsTabProfiles = {
      selected: async () => null,
      ensure: async () => {
        binds++;
        return {
          profile: { contactData: { email: "profile@example.invalid" } },
        };
      },
    };
    h.w.canReadAccount = canReadAccount;
    h.w.eval(worker);
    const accountUrl = "https://fixture.myworkdayjobs.com/apply";
    const sender = {
      id: "jobs",
      tab: { id: 1, url: accountUrl },
      url: accountUrl,
      frameId: 0,
    };
    let result = await h.w.handle({ type: "getAutofillConfig" }, sender);
    assert.equal(binds, 0);
    assert.equal(result.accountSettings.accountEmail, "local@example.invalid");
    useProfileEmail = true;
    result = await h.w.handle({ type: "getAutofillConfig" }, sender);
    assert.equal(binds, 1);
    assert.equal(
      result.accountSettings.accountEmail,
      "profile@example.invalid",
    );
  } finally {
    h.close();
  }
});

test("slow advisory status cannot block startup and recovery reattaches the application", async () => {
  const h = fixture();
  try {
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = (message) =>
      message.type === "jobs:application-status"
        ? new Promise(() => {})
        : send(message);
    const original = h.w.watchPage();
    await tick();
    assert.equal(h.runs.length, 1);
    assert.equal(h.runs[0].jobsRecovery, false);
    original.abort("connection changed");
    await Promise.all([h.w.__jobsReconnectPage(), h.w.__jobsReconnectPage()]);
    assert.equal(h.runs.length, 2, "concurrent reconnect requests coalesce");
    assert.equal(h.runs[1].jobsRecovery, true);
    assert.equal(h.runs[1].ctx.isInvalid, false);
    await h.w.__jobsReconnectPage();
    assert.equal(h.runs.length, 2, "healthy page never restarts");
  } finally {
    h.close();
  }
});

test("a direct application form needs a Jobs launch to auto-start", async () => {
  for (const fromJobs of [false, true]) {
    const h = fixture(undefined, "", fromJobs);
    try {
      await h.w.startPage();
      assert.equal(h.runs.length, Number(fromJobs));
      assert.equal(
        h.sent.some((m) => m.action === "start"),
        fromJobs,
      );
      if (!fromJobs) {
        assert(h.sent.some((m) => m.phase === "ready-to-start"));
        assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
      }
    } finally {
      h.close();
    }
  }
});

test("an application waits for 开始 when auto start is off, and pause and continue restart its page session in place", async () => {
  const h = fixture();
  const listeners = new Set();
  let stored = "";
  try {
    h.w.chrome.runtime.onMessage = {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    };
    const send = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "getAutofillConfig")
        return {
          data: {
            enabled: true,
            autofillSettings: { autoStart: false, saveResponses: true },
            accountSettings: {},
          },
        };
      if (message.type === "jobs:application-run") {
        h.sent.push(message);
        const state = { start: "started", pause: "paused", resume: "started" }[
          message.action
        ];
        if (state) {
          stored = state;
          // The worker broadcasts a run change to all of the tab's frames.
          for (const fn of [...listeners])
            fn(
              { type: "jobs:application-run-changed", state },
              { id: "jobs" },
              () => {},
            );
        }
        return { data: { state: stored, fromJobs: true } };
      }
      return send(message);
    };
    const status = () =>
      h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
    const settled = async (check) => {
      for (let i = 0; i < 200 && !check(); i++) await tick();
      assert(check());
    };
    const act = (action) =>
      new Promise((resolve) => {
        for (const fn of [...listeners])
          fn(
            { type: "jobs:status-command", id: status().id, action },
            { id: "jobs" },
            resolve,
          );
      });
    h.w.watchPage();
    await settled(() => status()?.phase === "ready-to-start");
    assert.equal(status().run, "ready");
    assert.equal(status().canFill, false, "nothing to prepare before 开始");
    assert.equal(h.runs.length, 0);
    assert.match((await act("pause")).error, /不可用/);
    assert.equal((await act("start")).ok, true);
    await settled(() => h.runs.length === 1 && status()?.run === "started");
    assert.equal(stored, "started");
    assert.equal((await act("pause")).ok, true);
    await settled(() => status()?.phase === "paused");
    assert.equal(h.runs[0].ctx.isInvalid, true, "the paused run stops");
    assert.equal(status().run, "paused");
    assert.equal(h.runs.length, 1);
    assert.equal((await act("resume")).ok, true);
    await settled(() => h.runs.length === 2);
    assert.equal(h.runs[1].ctx.isInvalid, false);
    assert.equal(h.runs[1].jobsRecovery, false, "continue runs the adapter");
    assert.deepEqual(
      h.sent
        .filter((m) => m.type === "jobs:application-run")
        .map((m) => m.action),
      ["read", "start", "read", "pause", "read", "resume", "read"],
    );
  } finally {
    h.close();
  }
});

test("queue promotion arriving before the startup read returns is not lost", async () => {
  const h = fixture();
  const listeners = new Set();
  let promoted = false;
  h.w.chrome.runtime.onMessage = {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
  };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:application-run") {
      if (promoted) return { data: { state: "started" } };
      promoted = true;
      for (const listener of [...listeners])
        listener(
          { type: "jobs:application-run-changed", state: "started" },
          { id: "jobs" },
          () => {},
        );
      return { data: { state: "queued" } };
    }
    return send(message);
  };
  try {
    h.w.watchPage();
    for (let i = 0; i < 100 && !h.runs.length; i++) await tick();
    assert.equal(h.runs.length, 1);
    assert.equal(h.runs[0].ctx.run, "started");
  } finally {
    h.close();
  }
});

test("a failed queue read cannot fall through into autofill", async () => {
  const h = fixture();
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = (message) =>
    message.type === "jobs:application-run"
      ? Promise.resolve({ error: "Queue unavailable" })
      : send(message);
  try {
    await h.w.startPage();
    assert.equal(h.runs.length, 0);
  } finally {
    h.close();
  }
});

test("ManTech registration can read local account settings only on its same HTTPS origin", () => {
  const url = "https://careers.mantech.com/en_US/careers/Register?jobId=67115";
  assert.equal(canReadAccount({ url, tab: { url }, frameId: 0 }), true);
  for (const page of [
    "https://careers.mantech.com.attacker.invalid/en_US/careers/Register?jobId=67115",
    "http://careers.mantech.com/en_US/careers/Register?jobId=67115",
    "https://unrelated.avature.net/careers/Register?jobId=67115",
  ])
    assert.equal(
      canReadAccount({ url: page, tab: { url: page }, frameId: 0 }),
      false,
    );
  assert.equal(
    canReadAccount({
      url,
      tab: { url: "https://unrelated.invalid/" },
      frameId: 1,
      origin: new URL(url).origin,
    }),
    false,
  );
});

test("Avature folder credentials are restricted to the top-level account steps", () => {
  const site = "https://jobs.siemens.com/en_US/externaljobs/";
  for (const step of ["ApplicationMethods", "Register"]) {
    const url = site + step + "?folderId=123";
    assert(canReadAccount({ url, tab: { url }, frameId: 0 }));
    const sender = {
      url,
      tab: { url: url + "&ste_sid=fixture#main" },
      frameId: 0,
    };
    assert(canReadAccount(sender));
    assert(!canReadAccount({ ...sender, documentLifecycle: "prerender" }));
    for (const other of [
      url.replace("123", "456"),
      url + "&folderId=123",
      url + "&view=other",
      site +
        (step === "Register" ? "ApplicationMethods" : "Register") +
        "?folderId=123",
      site + "JobDetail/123",
    ])
      assert(!canReadAccount({ ...sender, tab: { url: other } }));
    assert(
      !canReadAccount({
        url,
        tab: { url },
        frameId: 1,
        origin: new URL(url).origin,
      }),
    );
    for (const invalid of [
      site + "JobDetail/123",
      site + "Login",
      url.replace("https:", "http:"),
      url.replace(".com/", ".com.invalid/"),
      url + "&jobId=333",
    ])
      assert(
        !canReadAccount({ url: invalid, tab: { url: invalid }, frameId: 0 }),
      );
  }
});
