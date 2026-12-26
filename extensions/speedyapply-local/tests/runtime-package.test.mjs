import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";

import { JobsJobMatch } from "../src/custom/job-match.js";
import { canReadAccount } from "../source/account-access.js";
import { careerPostingHint } from "../source/configuration.js";

const worker = await fixtureSource(["source/background-api.js"], {
  doubles: {
    "source/sign-in-memory-background.js": ["signInMemory"],
    "tab-profiles": ["JobsTabProfiles"],
  },
});
const shell = await fixtureSource(
  [
    "source/content/shell.js",
    "source/content/shared/runtime-messages.js",
    "source/content/shared/profiles.js",
  ],
  {
    doubles: {
      "source/content/routing.js": ["jobsAdapterRoutes", "jobsRunAdapter"],
      "control-content": ["JobsPageSession"],
    },
  },
);
const registration = await fixtureSource(["source/runtime-registration.js"], {
  doubles: { "tab-profiles": ["JobsTabProfiles"] },
});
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

test("account credentials stay within supported same-origin documents, including trusted child frames", async () => {
  const h = fixture();
  const good = "https://fixture.myworkdayjobs.com/apply";
  const registration =
    "https://fixture.avature.net/careers/Register?jobId=17794";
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
      ...[
        registration,
        registration.replace("fixture.", "other-company."),
        "https://careers.mantech.com/en_US/careers/Register?jobId=123",
        "https://another.avature.net/en_US/externalCareers/Register?pipelineId=123",
        "https://another.avature.net/externaljobs/Register?folderId=123",
      ].map((url) => [url, url, 0, true]),
      [registration, registration.replace("fixture.", "other."), 0, false],
      [registration, registration + "&ste_sid=fixture#main", 0, true],
      [registration, registration.replace("17794", "17462"), 0, false],
      [registration, registration, 1, false, new URL(registration).origin],
      ...[
        "https://careers.mantech.com/en_US/careers/JobApplication?jobId=123",
        registration.replace("Register", "Login"),
        registration.replace("Register", "ApplicationMethods"),
        registration.replace("fixture.avature.net", "other-company.invalid"),
        registration.replace("jobId", "pipelineId"),
        registration.replace(
          "fixture.avature.net",
          "careers.mantech.com.invalid",
        ),
        registration.replace(".net/", ".net.invalid/"),
        registration.replace(".net/", ".net:8443/"),
        registration.replace("https:", "http:"),
        registration.split("?")[0],
        registration + "&jobId=17462",
        registration + "&folderId=17462",
      ].map((url) => [url, url, 0, false]),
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
    const qualcomm =
      "https://careers.qualcomm.com/careers/apply?pid=446721162271";
    const candidate = {
      id: "jobs",
      tab: { id: 1, url: qualcomm },
      url: qualcomm,
      frameId: 0,
      documentId: "qualcomm-top",
      origin: "https://careers.qualcomm.com",
    };
    for (const [sender, allowed] of [
      [candidate, true],
      [{ ...candidate, frameId: 1 }, false],
      [{ ...candidate, documentLifecycle: "prerender" }, false],
      [{ ...candidate, origin: "null" }, false],
      [{ ...candidate, tab: { id: 1, url: qualcomm + "&pid=1" } }, false],
      [{ ...candidate, url: qualcomm.replace("apply", "apply-other") }, false],
    ]) {
      const { accountSettings } = await h.w.handle(
        { type: "getAutofillConfig" },
        sender,
      );
      assert.equal(
        accountSettings.accountEmail,
        allowed ? "fixture@example.invalid" : "",
      );
      assert.equal(accountSettings.canReadLocal, false);
      assert.equal(accountSettings.accountPassword, undefined);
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
  w.JobsPageSession = {};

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
test("a worker wakeup retries failed startup once, without focus or a second injection", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  const { w } = h;
  const send = w.chrome.runtime.sendMessage;
  const timeout = w.setTimeout.bind(w);
  let backoff,
    online = false,
    reads = 0;
  w.setTimeout = (fn, ms, ...args) => {
    if (ms !== 1000) return timeout(fn, ms, ...args);
    backoff = fn;
  };
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "getAutofillConfig") {
      reads++;
      if (!online) {
        if (reads === 2) return undefined;
        throw Error("Offline");
      }
    }
    return send(message);
  };
  w.watchPage();
  await tick();
  backoff();
  await tick();
  assert.equal(reads, 2);
  assert.equal(await w.__jobsReconnectPage(), "waiting");
  assert.equal(h.runs.length, 0);
  online = true;
  const wake = w.__jobsReconnectPage();
  w.dispatchEvent(new w.Event("online"));
  assert.equal(await w.__jobsReconnectPage(), "starting");
  assert.equal(await wake, "ready");
  assert.equal(await w.__jobsReconnectPage(), "ready");
  assert.equal(reads, 4);
  assert.equal(h.runs.length, 1);
});
test("a failed Profile read can resume in place, but a pause or a deleted Profile stops it", async (t) => {
  for (const expected of ["resume", "pause", "deleted"]) {
    const h = fixture();
    t.after(h.close);
    const { w } = h;
    const send = w.chrome.runtime.sendMessage;
    let reads = 0,
      starts = 0,
      continued = 0;
    w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:tab-profile" && !reads++)
        return {
          error:
            expected === "deleted"
              ? "本页 Profile 已删除"
              : "无法获取最新 Profile",
        };
      return send(message);
    };
    w.jobsRunAdapter = async (route, options) => {
      starts++;
      const data = await options.getProfile();
      if (data.profileName === "Intern") continued++;
    };
    const context = w.watchPage();
    await tick();
    assert.deepEqual([reads, starts, continued], [1, 1, 0]);
    if (expected === "pause") context.abort("pause");
    else {
      void w.__jobsReconnectPage();
      w.dispatchEvent(new w.Event("online"));
    }
    await tick();
    assert.deepEqual(
      [reads, starts, continued],
      expected === "resume" ? [2, 1, 1] : [1, 1, 0],
      expected,
    );
  }
});
test("continue rechecks a held section once, rejecting working and stale requests", async (t) => {
  const h = fixture();
  t.after(h.close);
  const listeners = new Set();
  h.w.chrome.runtime.onMessage = {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
  };
  h.w.watchPage();
  await tick();
  const previous = h.runs[0];
  const command = {
    type: "jobs:status-command",
    id: h.sent.findLast((message) => message.type === "jobs:panel-status").id,
    action: "resume",
  };
  const resume = () =>
    new Promise((resolve) => {
      for (const fn of listeners)
        if (fn(command, { id: "jobs" }, resolve)) return;
    });
  await previous.setMessage("in-progress", {
    sections: [{ name: "employment", state: "running" }],
  });
  assert.ok((await resume()).error);
  assert.equal(h.runs.length, 1);
  await previous.setMessage("complete-manually", {
    reason: "history_review_experience",
    sections: [{ name: "employment", state: "held" }],
  });
  assert.equal((await resume()).ok, true);
  assert.ok(previous.ctx.isInvalid);
  assert.equal(h.runs.length, 2);
  assert.equal(h.runs[1].jobsRecovery, true);
  assert.ok((await resume()).error);
  assert.equal(h.runs.length, 2);
});
test("an adapter exception cannot trigger automatic replay of potentially completed writes", async (t) => {
  const h = fixture();
  t.after(() => h.close());
  let attempts = 0;
  h.w.jobsRunAdapter = async () => {
    attempts++;
    throw Error("Synthetic failure after adapter entry");
  };
  h.w.__jobsRecoveryStart = true;
  h.w.watchPage();
  await tick();
  h.w.dispatchEvent(new h.w.Event("focus"));
  h.w.document.body.append(h.w.document.createElement("div"));
  await tick();
  assert.equal(await h.w.__jobsReconnectPage(), "blocked");
  assert.equal(attempts, 1);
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
  const localized = "https://seagatecareers.com/job/City-Role/15480-en_US/";
  updated(23, { status: "complete" }, { id: 23, url: localized });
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
    localized + "apply",
    localized + "?ats=other",
    localized.replace("-en_US", "-engineer"),
  ];
  for (const [index, url] of other.entries())
    updated(30 + index, { status: "complete" }, { id: 30 + index, url });
  await tick();
  assert.equal(calls.length, 7);
  const target = (id) =>
    JSON.parse(JSON.stringify(calls.find((call) => call.target.tabId === id)));
  assert.deepEqual(target(7), {
    target: { tabId: 7, allFrames: true },
    files: ["startup/load-content.js"],
  });
  for (const tabId of [9, 10, 20, 21, 22, 23])
    assert.deepEqual(target(tabId), {
      target: { tabId, allFrames: false },
      files: ["startup/load-content.js"],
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
