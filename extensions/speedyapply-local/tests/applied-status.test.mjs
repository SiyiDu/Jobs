import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";

import { JobsJobMatch } from "../src/custom/job-match.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";

const content = await fixtureSource(["applied-status"], {
  start: ["initializeAppliedStatus"],
  doubles: {
    "control-content": ["JobsPageSession"],
    diagnostics: ["JobsDiagnostics"],
    "automatic-fill": ["JobsAutomatic"],
  },
});
const worker = await fixtureSource(["source/applied-status-background.js"], {
  doubles: {
    sync: ["JobsSync"],
    "sync-requests": ["JobsRequests"],
    "tab-profiles": ["JobsTabProfiles"],
  },
});
const url =
  "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/job/Test/Engineer_01879030";
const quote = "You already applied to this job.";
const tick = () => new Promise((r) => setTimeout(r, 0));
const ashbyUrl =
  "https://jobs.ashbyhq.com/fixture/12345678-1234-1234-1234-123456789abc/application";
const ashbyDuplicate =
  "We’ve already received your application for this role, so there’s no need to apply again.";
const ashbyNotice = `<div class="ashby-application-form-blocked-application-container"><div role="alert"><h2>We couldn't submit your application</h2><div><strong>Thank you for your interest!</strong><br>${ashbyDuplicate}<br>Your application is on file.</div></div></div>`;
const oracleCareers = "https://careers.oracle.com/en/sites/jobsearch/job/123";
const oracleCloud =
  "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/123";
const oracleStep = "/apply/section/1";
const oracleQuote = "You already applied for this job.";
const amazonUrl =
  "https://account.amazon.jobs/en-US/applicant/jobs/12345678/summary?result=success";
const amazonReceipt =
  "Thank you for applying! Your application for Example Engineer (Job ID: 12345678) has been submitted. Please take a look at the following steps to complete your application.";
const amazonHtml = `<h1 class="submission-complete">Next steps of your application</h1><div class="col-sm-8"><p>${amazonReceipt}</p></div>`;
const dayforceUrl =
  "https://jobs.dayforcehcm.com/fixture/candidateportal/jobs/123/apply/success?canUpdateProfile=yes";
const dayforceHtml =
  '<main><div test-id="success-dayforce-jobs"><h4>Merci !</h4></div></main>';
const smartUrl =
  "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/12345678/success";
const smartQuote =
  "Your application for Example Engineer at Fixture has been submitted successfully.";
const smartHtml = `<oc-success-page-content><div data-test="success-page"><h2 data-test="success-page-confirmation">Application submitted!</h2><p>${smartQuote} You’ll receive a confirmation email shortly.</p></div></oc-success-page-content>`;

async function until(check) {
  for (let i = 0; i < 80 && !check(); i++) await tick();
  assert(check());
}
function page(
  t,
  html,
  href = url,
  respond = async () => ({ data: { ok: true, state: "confirmed" } }),
) {
  const w = new JSDOM(html, { url: href, runScripts: "outside-only" }).window;
  t.after(() => {
    w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
    w.close();
  });
  const sent = [],
    events = [],
    messages = [],
    listeners = new Set();
  let confirmations = 0;
  w.JobsJobMatch = JobsJobMatch;
  w.JobsDiagnostics = { note: (...args) => events.push(args) };
  w.JobsAutomatic = { cancel: () => {} };
  w.JobsPageSession = {
    root: () => w.document.body,
    confirmed: (outcome) => {
      confirmations++;
      events.push(["outcome", outcome]);
    },
  };
  w.chrome = {
    runtime: {
      id: "jobs",
      onMessage: { addListener() {} },
      sendMessage: async (m) => {
        if (m.type === "jobs:receipt-window") return { data: null };
        sent.push(m);
        return respond(m);
      },
    },
    storage: {
      onChanged: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
    },
  };

  w.eval(content);
  w.JobsAppliedStatus.attach((m) => messages.push(m));
  return {
    w,
    sent,
    events,
    messages,
    confirmations: () => confirmations,
    change: (changes) => listeners.forEach((fn) => fn(changes, "local")),
  };
}
test("Ashby records receipts from its success component regardless of message text", async (t) => {
  const receipt =
    "We’ve received your application and will contact you if there are next steps.";
  const result = (heading, message) =>
    `<div class="ashby-application-form-success-container"><h2>${heading}</h2><p>${message}</p><div>https://example.test/conversion</div></div>`;
  const success = result(
    "Success",
    `Thank you for your interest in Example. ${receipt}`,
  );
  const h = page(t, "<main><form></form></main>", ashbyUrl);
  const region = h.w.document.querySelector("main");
  assert.equal(h.w.detectAppliedStatus(), null);
  region.innerHTML = success;
  assert.equal(h.w.detectAppliedStatus()?.quote, "Success");
  await until(() => h.messages.at(-1) === "confirmed");
  const observation = h.sent.find(
    (message) => message.type === "jobs:applied-status-observed",
  );
  assert.equal(observation.url, ashbyUrl);
  assert.equal(observation.quote, "Success");
  assert.equal(observation.previouslyApplied, false);

  region.innerHTML = result("提交成功", "感谢关注！");
  assert.equal(h.w.detectAppliedStatus()?.quote, "提交成功");
  for (const html of [
    `<div hidden>${success}</div>`,
    `<div class="ashby-job-posting-description">${success}</div>`,
    `<div class="ashby-application-form-failure-container">${success}</div>`,
    "<h2>Success! Your application was received.</h2>",
  ]) {
    region.innerHTML = html;
    assert.equal(h.w.detectAppliedStatus(), null, html);
  }
});
test("an Ashby receipt is picked up when its parent finishes fading in", async (t) => {
  const h = page(
    t,
    '<main><div class="posting-pane"><form></form></div></main>',
    ashbyUrl,
  );
  const pane = h.w.document.querySelector(".posting-pane");
  const getComputedStyle = h.w.getComputedStyle.bind(h.w);
  let opacity = "0";
  h.w.getComputedStyle = (element) =>
    element === pane ? { opacity } : getComputedStyle(element);
  pane.innerHTML =
    '<div class="ashby-application-form-success-container"><p>感谢申请！</p></div>';
  await tick();
  assert.equal(h.sent.length, 0);

  opacity = "1";
  pane.dispatchEvent(new h.w.Event("animationend", { bubbles: true }));
  await until(() => h.messages.at(-1) === "confirmed");
  assert.equal(h.confirmations(), 1);
});
test("BambooHR's inline Chinese receipt confirms the posting when it replaces the form", async (t) => {
  const posting = "https://fixture.bamboohr.com/careers/123";
  const quote = "您的申请已成功提交。";
  const receipt = `<div><h2 data-fabric-component="Headline">谢谢</h2><p data-fabric-component="BodyText">${quote}</p></div>`;
  const form = '<form id="job-application-form"></form>';
  const h = page(t, "<h1>Example Engineer</h1><main></main>", posting);
  const region = h.w.document.querySelector("main");
  for (const html of [
    form + receipt,
    `<div hidden>${receipt}</div>`,
    receipt.replace(quote, "您的申请未成功提交。"),
    "<h2>谢谢</h2>",
    `<p>${quote}</p>`,
  ]) {
    region.innerHTML = html;
    assert.equal(h.w.detectAppliedStatus(), null);
    await tick();
  }
  assert(!h.sent.some((m) => m.type === "jobs:applied-status-observed"));
  region.innerHTML = receipt;
  await until(() => h.messages.at(-1) === "confirmed");
  const live = h.w.detectAppliedStatus();
  assert.equal(live.url, posting);
  assert.equal(live.quote, quote);
  assert.equal(live.jobTitle, "Example Engineer");
  assert.equal(h.confirmations(), 1);

  const writes = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: { tabs: { sendMessage: async () => h.w.detectAppliedStatus() } },
    JobsTabProfiles: {
      selectedForPosting: async (tabId, url) => {
        assert.equal(tabId, 1);
        assert.equal(url, posting);
        return { id: "intern-profile", profileName: "Intern" };
      },
    },
    JobsRequests: {
      resolveJob: async () => ({
        state: "matched",
        application: { confirmed: false },
      }),
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "doc",
    frameId: 0,
    tab: { id: 1 },
    url: posting,
  };
  await context.recordAppliedStatus(live, sender);
  assert.equal(writes[0][0].jobLink, posting);
  assert.equal(writes[0][1].proof, "ats_confirmation");
  assert.equal(writes[0][1].profileId, "intern-profile");
  region.innerHTML = form;
  await assert.rejects(context.recordAppliedStatus(live, sender), /changed/i);
  assert.equal(writes.length, 1);
});
test("Ashby duplicate requires an explicit visible result on the application route", async (t) => {
  for (const [html, href] of [
    [
      ashbyNotice.replace(ashbyDuplicate, "The application limit was reached."),
      ashbyUrl,
    ],
    [
      ashbyNotice.replace(
        ashbyDuplicate,
        `<span hidden>${ashbyDuplicate}</span>`,
      ),
      ashbyUrl,
    ],
    [`<div style="display:none">${ashbyNotice}</div>`, ashbyUrl],
    [`<p>${ashbyDuplicate}</p>`, ashbyUrl],
    [ashbyNotice, ashbyUrl.replace(/\/application$/, "")],
    [ashbyNotice, ashbyUrl.replace("ashbyhq.com", "example.test")],
  ]) {
    const h = page(t, html, href);
    await tick();
    assert.deepEqual(h.messages, []);
    assert.deepEqual(h.sent, []);
    assert.equal(h.confirmations(), 0);
  }
});

test("Oracle's already-applied title requires the visible application section on an identified Oracle posting", async (t) => {
  const header = `<h1>${oracleQuote}</h1>`;
  const main = (body) => `<main id="main">${body}</main>`;
  for (const [html, href] of [
    [main(header), oracleCareers],
    [
      main(header),
      oracleCareers.replace("oracle.com", "example.test") + oracleStep,
    ],
    [main(`<div hidden>${header}</div>`), oracleCareers + oracleStep],
    [
      main(`<div class="job-description">${header}</div>`),
      oracleCareers + oracleStep,
    ],
    [
      main(`<h1>If ${oracleQuote} Check your email.</h1>`),
      oracleCareers + oracleStep,
    ],
    [header, oracleCareers + oracleStep],
  ]) {
    const h = page(t, html, href);
    assert.equal(h.w.detectAppliedStatus(), null, href);
    assert(
      !h.sent.some(
        (message) => message.type === "jobs:applied-status-observed",
      ),
    );
  }
  const otherTenant = oracleCloud.replace("eeho.fa.us2", "fixture.fa.us2");
  for (const posting of [oracleCloud, otherTenant]) {
    const h = page(t, main(header), posting + oracleStep);
    await until(() => h.messages.at(-1) === "applied-synced");
    const observation = h.sent.find(
      (message) => message.type === "jobs:applied-status-observed",
    );
    assert.equal(observation.url, posting + oracleStep);
    assert.equal(observation.quote, oracleQuote);
  }
});
test("SmartRecruiters success attribution rechecks the current receipt and records its posting identity", async (t) => {
  const h = page(t, smartHtml, smartUrl);
  const live = h.w.detectAppliedStatus();
  const writes = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: { tabs: { sendMessage: async () => live } },
    JobsRequests: {
      resolveJob: async () => ({
        state: "matched",
        application: { confirmed: false },
      }),
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "doc",
    frameId: 0,
    tab: { id: 1 },
    url: smartUrl,
  };
  await context.recordAppliedStatus(live, sender);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0].jobLink, smartUrl.replace("/success", ""));
  assert.equal(writes[0][0].jobTitle, "Example Engineer");
  assert.equal(writes[0][1].proof, "ats_confirmation");
  live.quote = "Changed receipt";
  await assert.rejects(
    context.recordAppliedStatus({ ...live, quote: smartQuote }, sender),
    /changed/i,
  );
  assert.equal(writes.length, 1);
  const translated = page(
    t,
    '<oc-success-page-content><h2 data-test="success-page-confirmation">Merci !</h2></oc-success-page-content>',
    smartUrl,
  );
  assert.equal(translated.w.detectAppliedStatus().url, smartUrl);
});
test("Workable records its visible receipt independently of the fill adapter", async (t) => {
  const posting = "https://apply.workable.com/fixture/j/123456/";
  const application = posting + "apply/";
  const success = application + "?success";
  const form = '<form data-ui="application-form"></form>';
  const receipt = `<div data-ui="successful-submit"><h3>Thank you!</h3><div role="status"><h3>Your application has been submitted successfully.</h3><p>A copy will be sent to applicant@example.test.</p></div></div>`;
  const h = page(
    t,
    `<h1 data-ui="job-title">Engineer</h1><main>${form}</main>`,
    application,
  );
  const main = h.w.document.querySelector("main");
  h.w.history.replaceState({}, "", success);
  for (const html of [form, form + receipt, `<div hidden>${receipt}</div>`]) {
    main.innerHTML = html;
    assert.equal(h.w.detectAppliedStatus(), null);
  }
  main.innerHTML = receipt;
  await until(() =>
    h.sent.some(({ type }) => type === "jobs:applied-status-observed"),
  );
  const live = h.w.detectAppliedStatus();
  assert.equal(live.jobTitle, "Engineer");
  assert.equal(live.url, success);
  assert.equal(live.quote, "");

  const writes = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    chrome: { tabs: { sendMessage: async () => h.w.detectAppliedStatus() } },
    JobsTabProfiles: {
      selectedForPosting: async (_tab, url) => {
        assert.equal(url, posting);
        return { id: "profile", profileName: "New Grad" };
      },
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "doc",
    frameId: 0,
    tab: { id: 1 },
    url: application,
  };
  await context.recordAppliedStatus(live, sender, { queueOnly: true });
  assert.equal(writes[0][0].jobLink, posting);
  assert.equal(writes[0][1].proof, "ats_confirmation");
  assert.equal(writes[0][1].profileId, "profile");
  await assert.rejects(
    context.recordAppliedStatus(live, {
      ...sender,
      url: application.replace("123456", "234567"),
    }),
    /current posting/i,
  );
  h.w.history.replaceState({}, "", application);
  assert.equal(h.w.detectAppliedStatus()?.url, application);
  h.w.history.replaceState({}, "", posting);
  assert.equal(h.w.detectAppliedStatus(), null);
});
test("Dayforce receipt requires the visible success component on the job's result route", async (t) => {
  for (const [html, href] of [
    [
      "<h1>Congratulations, your application has been submitted.</h1>",
      dayforceUrl,
    ],
    [`<div hidden>${dayforceHtml}</div>`, dayforceUrl],
    [`<div style="display:none">${dayforceHtml}</div>`, dayforceUrl],
    [dayforceHtml, dayforceUrl.replace("success", "manualApplication")],
    [dayforceHtml, dayforceUrl.replace("jobs/123", "jobs")],
    [
      dayforceHtml,
      dayforceUrl.replace("dayforcehcm.com", "dayforcehcm.com.example.test"),
    ],
  ]) {
    const h = page(t, html, href);
    await tick();
    assert.equal(h.sent.length, 0, href);
  }
});
test("public success components wake attempt attribution without directly confirming the page", async (t) => {
  const h = page(t, dayforceHtml, dayforceUrl, async () => ({
    data: { ok: true, state: "unattributed" },
  }));
  await until(() => h.sent.length > 0);
  const [notice] = h.sent;
  assert.equal(notice.type, "jobs:submitted-notice-observed");
  assert.equal(notice.quote, "");
  assert.equal(h.w.detectAppliedStatus(), null);
  assert.equal(h.confirmations(), 0);

  const posting = dayforceUrl
    .replace(".com/", ".com/en-US/")
    .split("/apply/")[0];
  const attributed = page(t, dayforceHtml, dayforceUrl, async () => ({
    data: { ok: true, state: "pending", jobUrl: posting },
  }));
  await until(() => attributed.messages.at(-1) === "confirmed");
  assert.equal(attributed.confirmations(), 1);
});
test("Breezy distinguishes the success checkmark from the closed and declined states", async (t) => {
  const url = "https://fixture.breezy.hr/p/abc123-engineer/apply/submitted";
  const markup = (icon, extra = "") =>
    `<div class="application-confirmed ${extra}"><i class="fa ${icon}"></i><p>Merci !</p></div>`;
  for (const html of [
    markup("fa-frown-o"),
    markup("fa-ban", "red"),
    `<div hidden>${markup("fa-check")}</div>`,
  ]) {
    const h = page(t, html, url);
    assert.equal(h.w.detectSubmittedNotice(), null);
  }
  const h = page(t, markup("fa-check"), url);
  await until(() => h.messages.at(-1) === "confirmed");
  assert.equal(h.sent[0].type, "jobs:submitted-notice-observed");
});
test("Jane Street and Eightfold confirm their rendered success components with localized copy", async (t) => {
  for (const [url, html] of [
    [
      "https://www.janestreet.com/join-jane-street/apply/123/",
      '<div id="thanks-modal"><h4>Merci !</h4></div>',
    ],
    [
      "https://apply.careers.microsoft.com/careers/job/123",
      '<div data-test-id="success-form">接下来不需要再填写表单。</div>',
    ],
  ]) {
    const h = page(t, html, url);
    await until(() => h.messages.at(-1) === "confirmed");
    assert.equal(
      h.sent.find((message) => message.type === "jobs:applied-status-observed")
        ?.quote,
      "",
    );
    const hidden = page(t, `<div hidden>${html}</div>`, url);
    await tick();
    assert(
      !hidden.sent.some(
        (message) => message.type === "jobs:applied-status-observed",
      ),
    );
  }
});
test("Amazon needs the visible receipt and matching job ID, not a success URL, draft or hidden template", async (t) => {
  for (const [html, href] of [
    ["<h1 class='submission-complete'>Next steps</h1>", amazonUrl],
    [amazonHtml.replace("12345678", "12345679"), amazonUrl],
    [
      amazonHtml.replace("has been submitted", "has not been submitted"),
      amazonUrl,
    ],
    [`<div hidden>${amazonHtml}</div>`, amazonUrl],
    [`<div style="opacity:0">${amazonHtml}</div>`, amazonUrl],
    [amazonHtml, amazonUrl.replace("account.amazon.jobs", "example.test")],
    [amazonHtml, amazonUrl.replace("summary?result=success", "apply")],
    [amazonHtml, amazonUrl.replace("success", "error")],
  ]) {
    const h = page(t, html, href);
    await tick();
    assert.equal(h.sent.length, 0, href + " " + html);
  }
});
test("dated wording in hidden content, descriptions, other job cards and non-receipts never backfills", async (t) => {
  const receipt = "You applied for this job on October 5, 2026.";
  for (const html of [
    `<p hidden>${receipt}</p>`,
    `<p style="opacity:0">${receipt}</p>`,
    `<div data-automation-id="jobPostingDescription"><p>${receipt}</p></div>`,
    `<article><p>${receipt}</p></article>`,
    `<div data-automation-id="similarJob"><p>${receipt}</p></div>`,
    "<button>View Application</button>",
    `<p>If ${receipt} please contact us.</p>`,
    "<p>You applied for another job on October 5, 2026.</p>",
    "<p>You have not applied for this job on October 5, 2026.</p>",
    "<p>You applied for this job on a previous date.</p>",
  ]) {
    const h = page(t, html);
    await tick();
    assert.equal(h.sent.length, 0, html);
  }
  const h = page(
    t,
    `<p>${receipt}</p>`,
    "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/login",
  );
  await tick();
  assert.equal(h.sent.length, 0);
});
test("iCIMS prioritizes the submission receipt and retains it across a sync failure", async (t) => {
  const posting =
    "https://fixture.icims.com/jobs/123/engineer/job?mode=submit_apply";
  const success = "Candidature envoyée.";
  const already = "You are currently submitted to this job.";
  const pageHtml = (hidden = "") => `
    <div class="iCIMS_JobContent">
      <div class="iCIMS_SystemMessage">${already}</div>
      <div class="iCIMS_SuccessMessage" ${hidden}><font>${success} Thank you for applying.</font></div>
    </div>`;
  let attempts = 0;
  const h = page(t, pageHtml(), posting, async () => {
    attempts++;
    if (attempts === 1) return { error: "Delivery unavailable" };
    return { data: { ok: true, state: "confirmed" } };
  });
  await until(() => h.messages.at(-1) === "receipt-unsaved");
  assert.equal(h.sent[0].quote, "");
  assert.equal(
    h.confirmations(),
    1,
    "the receipt stops the page while delivery is offline",
  );
  h.change({
    jobsSyncV1: { oldValue: { outbox: [] }, newValue: { outbox: [{}] } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    attempts,
    1,
    "unrelated outbox activity cannot replay a refused receipt",
  );
  h.w.dispatchEvent(new h.w.Event("focus"));
  await until(() => h.messages.at(-1) === "confirmed");
  assert.equal(h.sent[1].quote, "");
  assert.equal(h.confirmations(), 1);

  const historical = page(t, pageHtml("hidden"), posting);
  await until(() => historical.messages.at(-1) === "applied-synced");
  assert.equal(historical.sent[0].quote, already);
});
test("navigation during asynchronous response does not confirm a replacement posting", async (t) => {
  let resolve;
  const h = page(
    t,
    `<p>${quote}</p>`,
    url,
    () => new Promise((r) => (resolve = r)),
  );
  assert.equal(
    h.confirmations(),
    1,
    "stop on the original posting before waiting for the worker",
  );
  h.w.history.replaceState({}, "", url.replace("01879030", "01879031"));
  resolve({ data: { ok: true, state: "confirmed" } });
  await tick();
  assert.equal(
    h.confirmations(),
    1,
    "the old reply never confirms the replacement posting",
  );
});
function background({
  disabled = false,
  resolved = { state: "matched" },
  replace = false,
} = {}) {
  const writes = [];
  let verifies = 0;
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: {
      storage: {
        local: {
          get: async () => ({
            settings: { autofillSettings: { saveApplications: !disabled } },
          }),
        },
      },
      tabs: {
        sendMessage: async (_tab, _msg, target) => {
          assert.equal(target.documentId, "doc");
          verifies++;
          return {
            url:
              replace && verifies === 2
                ? url.replace("01879030", "01879031")
                : url,
            quote,
          };
        },
      },
    },
    JobsRequests: { resolveJob: async () => resolved },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = { documentId: "doc", frameId: 0, tab: { id: 1 }, url };
  return {
    writes,
    run: (change = {}, options) =>
      context.recordAppliedStatus(
        { url, quote },
        { ...sender, ...change },
        options,
      ),
  };
}

test("background verifies the live document and uses durable ATS receipt transport without new personal metadata", async () => {
  const h = background();
  assert.equal((await h.run()).state, "pending");
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0].jobLink, url);
  assert.equal(h.writes[0][1].proof, "ats_confirmation");
  assert.equal(h.writes[0][0].profileName, undefined);
  const legacyDisabled = background({ disabled: true });
  await legacyDisabled.run();
  assert.equal(legacyDisabled.writes.length, 1, "recording is always enabled");
  const external = background({ resolved: { state: "unmatched" } });
  assert.equal((await external.run()).state, "pending");
  assert.equal(external.writes[0][1].proof, "ats_confirmation");
  for (const options of [
    { resolved: { state: "unmatched", application: { confirmed: true } } },
    { resolved: { state: "matched", application: { confirmed: true } } },
  ]) {
    const h = background(options);
    await h.run();
    assert.equal(h.writes.length, 0);
  }
  const changed = background({ replace: true });
  await assert.rejects(changed.run(), /changed/);
  assert.equal(changed.writes.length, 0);
  await assert.rejects(background().run({ frameId: 2 }), /current posting/);
  await assert.rejects(
    background().run({ url: url.replace("01879030", "01879031") }),
    /current posting/,
  );
  await assert.rejects(background({ resolved: null }).run(), /unavailable/);
});
