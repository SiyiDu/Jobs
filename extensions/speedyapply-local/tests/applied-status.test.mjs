import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { readTestModule } from "./helpers/module-source.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";
initializeJobMatchRules();
initializeJobMatch();
const config = await readTestModule("src/custom/platform-config.js");
const content = await readTestModule("src/custom/applied-status.js");
const worker = await readTestModule("source/applied-status-background.js");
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
const dayforceReceipt = "Congratulations, your application has been submitted.";
const dayforceHtml = `<h1>Example Engineer</h1><h2>${dayforceReceipt} The confirmation number is EXAMPLE123. You must save this confirmation number now.</h2>`;
const smartUrl =
  "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/12345678/success";
const smartQuote =
  "Your application for Example Engineer at Fixture has been submitted successfully.";
const smartHtml = `<oc-success-page-content><div data-test="success-page"><h2 data-test="success-page-confirmation">Application submitted!</h2><p>${smartQuote} You’ll receive a confirmation email shortly.</p></div></oc-success-page-content>`;
const breezyJob = "https://fixture.breezy.hr/p/abc123-example-engineer";
const breezyUrl = breezyJob + "/apply/submitted";
const breezyQuote = "Your application has been submitted successfully.";
const breezyHtml = `<div class="application-confirmed"><h1>Application Submitted</h1><p>${breezyQuote} Good luck!</p></div>`;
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
  w.eval(config);
  w.eval(content);
  w.JobsAppliedStatus.attach((m) => messages.push(m));
  return {
    w,
    sent,
    events,
    messages,
    confirmations: () => confirmations,
    change: () => listeners.forEach((fn) => fn({ jobsSyncV1: {} }, "local")),
  };
}
test("Ashby duplicate stops the page on mount and shares the posting receipt observer", async (t) => {
  for (const late of [true, false]) {
    const h = page(t, late ? "<main></main>" : ashbyNotice, ashbyUrl);
    if (late) h.w.document.querySelector("main").innerHTML = ashbyNotice;
    await until(() => h.messages.at(-1) === "applied-synced");
    assert.equal(h.w.detectAppliedStatus().url, ashbyUrl);
    assert.equal(h.w.detectSubmittedNotice(), null);
    assert.deepEqual(
      h.sent.map((m) => m.type),
      ["jobs:applied-status-observed"],
    );
    assert(
      h.events.some(
        ([kind, phase]) => kind === "outcome" && phase === "already-applied",
      ),
    );
    h.w.dispatchEvent(new h.w.Event("focus"));
    await tick();
    assert.equal(h.confirmations(), 1);
  }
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

test("Lever's visible already-received warning uses the same receipt observer", async (t) => {
  const posting = "https://jobs.eu.lever.co/fixture/123";
  const duplicate = posting + "/already-received?ms=1700000000000";
  const quote = "Your application was already submitted.";
  const warning = `<div class="message message-warning"><strong>${quote}</strong></div>`;
  const html = (body) => `<div class="posting-page">${body}</div>`;
  for (const [href, body] of [
    [duplicate, "<h1>Application already received</h1>"],
    [duplicate, `<div hidden>${warning}</div>`],
    [duplicate, `<div class="job-description">${warning}</div>`],
    [duplicate, `<p>${quote}</p>`],
    [posting + "/apply", warning],
    [posting + "/thanks", warning],
    [duplicate.replace("lever.co", "example.test"), warning],
  ]) {
    const h = page(t, html(body), href);
    await tick();
    assert.deepEqual(h.messages, [], href);
    assert.deepEqual(h.sent, [], href);
  }
  const h = page(t, html(""), duplicate);
  h.w.document.querySelector(".posting-page").innerHTML = warning;
  await until(() => h.messages.at(-1) === "applied-synced");
  assert.equal(
    h.w.JobsPlatformConfig.appliedStatus(h.w.document)?.quote,
    quote,
  );
  assert.deepEqual(
    h.sent.map((m) => m.type),
    ["jobs:applied-status-observed"],
  );
  assert.equal(h.confirmations(), 1);
});

test("direct Workday, Ashby and Lever pages reconcile the same personal outcome for listed and external postings", async (t) => {
  const lever = "https://jobs.lever.co/example/123";
  for (const [pageUrl, html, posting] of [
    [url, `<p>${quote}</p>`, url],
    [ashbyUrl, ashbyNotice, ashbyUrl.replace(/\/application$/, "")],
    [
      lever + "/already-received?ms=123",
      '<div class="posting-page"><div class="message message-warning"><strong>Your application was already submitted.</strong></div></div>',
      lever,
    ],
  ]) {
    for (const state of ["matched", "unmatched"]) {
      for (const existing of [
        null,
        { confirmed: false },
        { confirmed: true },
      ]) {
        const writes = [],
          lookups = [];
        let h,
          application = existing;
        const ctx = vm.createContext({
          URL,
          JobsJobMatch,
          publicJobUrl,
          chrome: {
            tabs: { sendMessage: async () => h.w.detectAppliedStatus() },
          },
          JobsRequests: {
            resolveJob: async (link) => {
              lookups.push(link);
              return { state, application };
            },
          },
          JobsSync: {
            record: async (record, source) => {
              writes.push([record.jobLink, source.proof]);
              application = { confirmed: true };
            },
          },
        });
        vm.runInContext(worker, ctx);
        h = page(t, html, pageUrl, async (message) => {
          await tick();
          return {
            data: await ctx.recordAppliedStatus(message, {
              documentId: "current",
              frameId: 0,
              url: pageUrl,
              tab: { id: 4 },
            }),
          };
        });
        assert.equal(
          h.confirmations(),
          1,
          "stop locally before the asynchronous lookup",
        );
        await until(
          () =>
            h.messages.at(-1) ===
            (existing?.confirmed ? "applied-synced" : "applied-recorded"),
        );
        h.change();
        await until(() => h.messages.at(-1) === "applied-synced");
        assert(lookups.length && lookups.every((link) => link === posting));
        assert.deepEqual(
          writes,
          existing?.confirmed ? [] : [[posting, "ats_confirmation"]],
        );
        assert.equal(h.confirmations(), 1);
      }
    }
  }
});

test("Oracle's already-applied step confirms the existing tenant posting after the form disappears", async (t) => {
  const writes = [],
    lookups = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: {
      storage: {
        session: {
          get: async (key) => ({
            [key]: { jobUrl: oracleCareers, at: Date.now() },
          }),
        },
      },
      tabs: {
        sendMessage: async (_tab, message, target) => {
          assert.equal(message.type, "jobs:applied-status-check");
          assert.equal(target.documentId, "oracle-document");
          return h.w.detectAppliedStatus();
        },
      },
    },
    JobsRequests: {
      resolveJob: async (url) => {
        lookups.push(url);
        return {
          state: "matched",
          application: { confirmed: writes.length > 0 },
        };
      },
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const h = page(
    t,
    '<main id="main"><h1>Job application form</h1><form><input type="email"></form></main>',
    oracleCareers + "/apply/email",
    async (message) => {
      if (message.type !== "jobs:applied-status-observed") return;
      return {
        data: await context.recordAppliedStatus(message, {
          url: oracleCareers,
          tab: { id: 4 },
          frameId: 0,
          documentId: "oracle-document",
        }),
      };
    },
  );
  const observations = () =>
    h.sent.filter((message) => message.type === "jobs:applied-status-observed");
  h.w.history.replaceState({}, "", oracleCareers + oracleStep);
  await tick();
  assert.equal(
    observations().length,
    0,
    "the section URL alone is not a receipt",
  );
  h.w.document.querySelector("form").outerHTML =
    `<div><h1>${oracleQuote}</h1><a href="/en/sites/jobsearch/jobs">view other jobs</a></div>`;
  await until(() => h.messages.at(-1) === "applied-recorded");
  assert.deepEqual(lookups, [oracleCloud]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0].jobLink, oracleCloud);
  assert.equal(writes[0][1].proof, "ats_confirmation");
  assert.equal(writes[0][1].url, oracleCareers + oracleStep);
  h.change();
  await until(() => lookups.length === 2);
  await tick();
  assert.equal(
    writes.length,
    1,
    "acknowledgement cannot create a second receipt",
  );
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
test("Breezy needs visible acceptance in its confirmation container on the posting's receipt route", async (t) => {
  for (const [url, html] of [
    [breezyJob + "/apply", breezyHtml],
    [breezyUrl + "/review", breezyHtml],
    [breezyUrl.replace(".hr/", ".hr.example.test/"), breezyHtml],
    [breezyUrl, `<h1>Application Submitted</h1><p>${breezyQuote}</p>`],
    [
      breezyUrl,
      breezyHtml.replace(
        breezyQuote,
        "Your application has not been submitted.",
      ),
    ],
    [
      breezyUrl,
      breezyHtml.replace(breezyQuote, `<span hidden>${breezyQuote}</span>`),
    ],
  ]) {
    const h = page(t, html, url);
    assert.equal(h.w.detectAppliedStatus(), null);
    assert.deepEqual(h.sent, []);
  }
});
test("Breezy records the exact posting after direct or same-document navigation", async (t) => {
  const h = page(t, breezyHtml, breezyUrl + "/?source=fixture");
  const live = h.w.detectAppliedStatus();
  assert.equal(live?.quote, breezyQuote);
  const writes = [];
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: { tabs: { sendMessage: async () => live } },
    JobsRequests: {
      resolveJob: async (url) => {
        assert.equal(url, breezyJob);
        return { state: "matched" };
      },
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "fixture-document",
    frameId: 0,
    tab: { id: 1 },
    url: live.url,
  };
  for (const url of [live.url, breezyJob + "/apply"]) {
    await context.recordAppliedStatus(live, { ...sender, url });
    const [application, source] = writes.at(-1);
    assert.equal(application.jobLink, breezyJob);
    assert.equal(source.url, live.url);
    assert.equal(source.proof, "ats_confirmation");
  }
  await assert.rejects(
    context.recordAppliedStatus(live, {
      ...sender,
      url: breezyJob + "-other/apply",
    }),
  );
  assert.equal(writes.length, 2);
});
test("SmartRecruiters' visible success page confirms without starting an adapter or reading a Profile", async (t) => {
  const h = page(t, smartHtml, smartUrl);
  await until(() => h.confirmations() === 1);
  assert.equal(h.sent[0].type, "jobs:applied-status-observed");
  assert.equal(h.sent[0].quote, smartQuote);
  assert.equal(h.sent[0].jobTitle, "Example Engineer");
  assert.equal(h.sent[0].companyName, "Fixture");
  assert(h.sent.every((m) => m.type === "jobs:applied-status-observed"));
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.messages.at(-1), "confirmed");
});
test("a newly attached receipt presenter cannot replay another SPA location's confirmation", async (t) => {
  const h = page(t, smartHtml, smartUrl);
  await until(() => h.confirmations() === 1);
  h.w.history.replaceState({}, "", smartUrl.replace("12345678", "87654321"));
  h.w.document.body.replaceChildren();
  const messages = [];
  h.w.JobsAppliedStatus.attach((message) => messages.push(message));
  assert.deepEqual(messages, []);
});
test("SmartRecruiters receipt needs its success route and both visible acceptance markers", async (t) => {
  for (const [html, href] of [
    [
      smartHtml.replace(
        "has been submitted successfully",
        "has not been submitted",
      ),
      smartUrl,
    ],
    [
      smartHtml.replace("Application submitted!", "Application pending"),
      smartUrl,
    ],
    [`<div hidden>${smartHtml}</div>`, smartUrl],
    [smartHtml.replace("<p>", '<p style="display:none">'), smartUrl],
    [smartHtml, smartUrl.replace("/success", "/screening")],
    [
      smartHtml,
      smartUrl.replace(
        "smartrecruiters.com",
        "smartrecruiters.com.example.test",
      ),
    ],
    ["<h1>Application submitted!</h1>", smartUrl],
  ]) {
    const h = page(t, html, href);
    await tick();
    assert.equal(h.sent.length, 0, href);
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
});
test("Dayforce receipt mounts after SPA navigation, retries delivery and confirms without a form", async (t) => {
  let attempts = 0;
  const h = page(
    t,
    "<main></main>",
    dayforceUrl.replace("success", "manualApplication"),
    async () => {
      if (++attempts === 1) throw Error("offline");
      return { data: { ok: true, state: "confirmed" } };
    },
  );
  await tick();
  assert.equal(attempts, 0);
  h.w.history.replaceState({}, "", dayforceUrl);
  h.w.document.querySelector("main").innerHTML = dayforceHtml;
  await until(() => attempts === 1);
  h.w.dispatchEvent(new h.w.Event("focus"));
  await until(() => h.confirmations() === 1);
  assert.equal(h.sent[1].quote, dayforceReceipt);
  assert.equal(h.sent[1].jobTitle, "Example Engineer");
  assert(!JSON.stringify(h.sent).includes("EXAMPLE123"));
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(attempts, 2);
});
test("Dayforce receipt requires visible acceptance on the job's success route", async (t) => {
  for (const [html, href] of [
    ["<h1>Success | Dayforce Jobs</h1>", dayforceUrl],
    [
      dayforceHtml.replace("has been submitted", "has not been submitted"),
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
test("Dayforce direct success-page visit records the public posting and rechecks the live receipt", async (t) => {
  for (const prefix of ["", "/en-US"]) {
    const href = dayforceUrl.replace("/fixture/", prefix + "/fixture/");
    const h = page(t, dayforceHtml, href);
    const writes = [];
    let live = h.w.detectAppliedStatus();
    const context = vm.createContext({
      URL,
      JobsJobMatch,
      publicJobUrl,
      chrome: { tabs: { sendMessage: async () => live } },
      JobsRequests: {
        resolveJob: async (url) => {
          assert.equal(url, href.split("/apply/")[0]);
          return { state: "unmatched" };
        },
      },
      JobsSync: { record: async (...args) => writes.push(args) },
    });
    vm.runInContext(worker, context);
    const sender = {
      documentId: "dayforce-doc",
      frameId: 0,
      tab: { id: 12 },
      url: href,
    };
    assert.equal(
      (
        await context.recordAppliedStatus(
          { ...live, jobTitle: "Forged" },
          sender,
        )
      ).state,
      "pending",
    );
    assert.equal(writes[0][0].jobLink, href.split("/apply/")[0]);
    assert.equal(writes[0][0].jobTitle, "Example Engineer");
    assert.equal(writes[0][1].proof, "ats_confirmation");
    live = null;
    await assert.rejects(
      context.recordAppliedStatus(
        { url: href, quote: dayforceReceipt },
        sender,
      ),
      /changed/,
    );
    assert.equal(writes.length, 1);
  }
});
test("Amazon confirmation is observed without a filling adapter and retries offline delivery", async (t) => {
  let attempts = 0;
  const h = page(t, "<main></main>", amazonUrl, async () => {
    if (++attempts === 1) throw Error("offline");
    return { data: { ok: true, state: "confirmed" } };
  });
  h.w.document.querySelector("main").innerHTML = amazonHtml;
  await until(() => attempts === 1);
  h.w.dispatchEvent(new h.w.Event("focus"));
  await until(() => h.sent.length === 2);
  assert.equal(h.sent[1].type, "jobs:applied-status-observed");
  assert.equal(h.sent[1].jobTitle, "Example Engineer");
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(attempts, 2);
});
test("Amazon apex, www and account receipt hosts all retain the same job attribution", async (t) => {
  for (const host of [
    "amazon.jobs",
    "www.amazon.jobs",
    "account.amazon.jobs",
  ]) {
    const h = page(
      t,
      amazonHtml,
      amazonUrl.replace("account.amazon.jobs", host),
    );
    await until(() => h.confirmations() === 1);
    assert.equal(h.sent[0].quote, amazonReceipt);
    assert.equal(h.sent[0].jobTitle, "Example Engineer");
  }
  for (const host of ["fake.amazon.jobs", "amazon.jobs.example.test"]) {
    const h = page(
      t,
      amazonHtml,
      amazonUrl.replace("account.amazon.jobs", host),
    );
    await tick();
    assert.equal(h.sent.length, 0);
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
test("Amazon receipt uses public posting identity and live metadata even outside the job board", async (t) => {
  const h = page(t, amazonHtml, amazonUrl);
  const writes = [];
  let live = h.w.detectAppliedStatus(),
    checks = 0;
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: {
      tabs: {
        sendMessage: async () => {
          checks++;
          return live;
        },
      },
    },
    JobsRequests: {
      resolveJob: async (url) => {
        assert.equal(url, "https://amazon.jobs/en/jobs/12345678");
        return { state: "unmatched" };
      },
    },
    JobsSync: { record: async (...args) => writes.push(args) },
  });
  vm.runInContext(worker, context);
  const sender = {
    documentId: "amazon-doc",
    frameId: 0,
    tab: { id: 12 },
    url: amazonUrl,
  };
  const result = await context.recordAppliedStatus(
    { ...live, jobTitle: "Forged" },
    sender,
  );
  assert.equal(result.state, "pending");
  assert.equal(checks, 2);
  assert.equal(writes[0][0].jobTitle, "Example Engineer");
  assert.equal(writes[0][0].companyName, "Amazon");
  assert.equal(writes[0][0].jobLink, "https://amazon.jobs/en/jobs/12345678");
  assert.equal(writes[0][1].proof, "ats_confirmation");
  live = null;
  await assert.rejects(
    context.recordAppliedStatus(
      { url: amazonUrl, quote: amazonReceipt },
      sender,
    ),
    /changed/,
  );
  assert.equal(writes.length, 1);
});
test("already-applied Review error and initial posting badge backfill without clicking or needing a prior attempt", async (t) => {
  for (const html of [
    `<main><ol><li><b>Error - Page Error</b><p>${quote}</p></li></ol><button>Submit</button></main>`,
    `<main><ol><li><b>Error - Page Error</b><div>${quote}</div></li></ol></main>`,
    '<h1 data-automation-id="jobPostingHeader">Engineer</h1><button disabled>Applied</button>',
    "<p>You have already applied for this position.</p>",
  ]) {
    const h = page(t, html);
    let clicks = 0;
    h.w.document.addEventListener("click", () => clicks++);
    await until(() => h.confirmations() === 1);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].type, "jobs:applied-status-observed");
    h.w.dispatchEvent(new h.w.Event("focus"));
    await tick();
    assert.equal(h.sent.length, 1);
    assert.equal(clicks, 0);
  }
});
test("dated posting receipts are observed initially and after mounting without clicking View Application", async (t) => {
  for (const [receipt, late] of [
    ["You applied for this job on October 5, 2026.", false],
    ["You applied for this job on January 31, 2026.", true],
  ]) {
    const html = `<h2 data-automation-id="jobPostingHeader">Engineer</h2><p>${receipt}</p><button>View Application</button>`;
    const h = page(t, late ? "<main></main>" : html);
    let clicks = 0;
    h.w.document.addEventListener("click", () => clicks++);
    if (late) h.w.document.querySelector("main").innerHTML = html;
    await until(() => h.confirmations() === 1);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].quote, receipt);
    h.w.dispatchEvent(new h.w.Event("focus"));
    await tick();
    assert.equal(h.sent.length, 1);
    assert.equal(clicks, 0);
  }
});
test("dated receipt passes live-document verification and reaches the ATS receipt queue once", async (t) => {
  const receipt = "You applied for this job on October 5, 2026.";
  const posting =
    "https://fixture.wd5.myworkdayjobs.com/External/job/Test/Engineer_R-00192469";
  const writes = [];
  let confirmed = false,
    verifies = 0,
    h;
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: {
      storage: { local: { get: async () => ({ settings: {} }) } },
      tabs: {
        sendMessage: async (_tab, _message, target) => {
          await Promise.resolve();
          assert.equal(target.documentId, "dated-doc");
          verifies++;
          return h.w.detectAppliedStatus();
        },
      },
    },
    JobsRequests: {
      resolveJob: async () => ({
        state: "matched",
        application: { confirmed },
      }),
    },
    JobsSync: {
      record: async (...args) => {
        writes.push(args);
        confirmed = true;
      },
    },
  });
  vm.runInContext(worker, context);
  h = page(
    t,
    `<main><p>${receipt}</p><button>View Application</button></main>`,
    posting,
    async (message) => ({
      data: await context.recordAppliedStatus(message, {
        documentId: "dated-doc",
        frameId: 0,
        tab: { id: 1 },
        url: posting,
      }),
    }),
  );
  await until(() => h.messages.at(-1) === "applied-recorded");
  assert.equal(verifies, 2);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0].jobLink, posting);
  assert.equal(writes[0][0].jobTitle, "");
  assert.equal(writes[0][1].proof, "ats_confirmation");
  h.change();
  await until(() => h.messages.at(-1) === "applied-synced");
  assert.equal(writes.length, 1);
});
test("hidden messages, listing descriptions, recommendations, ambiguous badges and non-postings do not mark applied", async (t) => {
  for (const html of [
    `<p hidden>${quote}</p>`,
    `<div style="opacity:0"><p>${quote}</p></div>`,
    `<div data-automation-id="jobPostingDescription"><p>${quote}</p></div>`,
    `<article><p>${quote}</p></article>`,
    "<button>Applied</button>",
    "<p>Applied</p>",
    "<p>If you already applied to this job, sign in.</p>",
    "<p>Your application was not submitted.</p>",
  ]) {
    const h = page(t, html);
    await tick();
    assert.equal(h.sent.length, 0, html);
  }
  for (const href of [
    "https://example.test/job/Engineer_01879030",
    "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/login",
  ]) {
    const h = page(t, `<p>${quote}</p>`, href);
    await tick();
    assert.equal(h.sent.length, 0);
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
test("late message is observed, failed delivery retries on focus, and pending delivery becomes synced on storage acknowledgement", async (t) => {
  let attempts = 0;
  const h = page(t, "<main></main>", url, async () => {
    attempts++;
    if (attempts === 1) throw Error("offline");
    return {
      data: { ok: true, state: attempts === 2 ? "pending" : "confirmed" },
    };
  });
  h.w.document.querySelector("main").innerHTML = `<p>${quote}</p>`;
  await until(() => h.messages.at(-1) === "applied-sync-failed");
  h.w.dispatchEvent(new h.w.Event("focus"));
  await until(() => h.messages.at(-1) === "applied-recorded");
  h.change();
  await until(() => h.messages.at(-1) === "applied-synced");
  assert.equal(attempts, 3);
});
test("iCIMS prioritizes the submission receipt and retains it across a sync failure", async (t) => {
  const posting =
    "https://fixture.icims.com/jobs/123/engineer/job?mode=submit_apply";
  const success = "Your application was submitted successfully.";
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
  assert.equal(h.sent[0].quote, success);
  assert.equal(
    h.confirmations(),
    1,
    "the receipt stops the page while delivery is offline",
  );
  h.w.dispatchEvent(new h.w.Event("focus"));
  await until(() => h.messages.at(-1) === "confirmed");
  assert.equal(h.sent[1].quote, success);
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
test("auto-closing a verified site receipt requires no remote lookup, even offline", async () => {
  const h = background({ resolved: null });
  const result = await h.run({}, { queueOnly: true });
  assert.equal(result.state, "pending");
  assert.equal(result.durable, true);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][1].proof, "ats_confirmation");
  const changed = background({ replace: true, resolved: null });
  await assert.rejects(changed.run({}, { queueOnly: true }), /changed/);
  assert.equal(changed.writes.length, 0);
});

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
test("page changes without a receipt never walk computed styles", async (t) => {
  const rows = Array.from(
    { length: 200 },
    (_, i) => `<div><span>Question ${i}</span><input></div>`,
  ).join("");
  const h = page(t, `<main>${rows}</main>`);
  let styles = 0;
  const original = h.w.getComputedStyle.bind(h.w);
  h.w.getComputedStyle = (...args) => {
    styles++;
    return original(...args);
  };
  const main = h.w.document.querySelector("main");
  main.append(h.w.document.createElement("p"));
  await tick();
  await tick();
  // A question that merely mentions the word still tests text before style.
  main.insertAdjacentHTML(
    "beforeend",
    "<div><label>Have you applied here before?</label></div>",
  );
  await tick();
  await tick();
  assert.equal(styles, 0);
  assert.equal(h.sent.length, 0);
  main.insertAdjacentHTML("beforeend", `<p>${quote}</p>`);
  await until(() => h.confirmations() === 1);
  assert(styles > 0);
});

test("Ashby stops on an explicit application receipt, then retries only its record on reconnect", async (t) => {
  let online = false;
  const h = page(
    t,
    '<h1>Example Engineer</h1><a><img alt="Example"></a><button>Submit</button><main></main>',
    ashbyUrl,
    async () => {
      if (!online) throw Error("offline");
      return { data: { ok: true, state: "confirmed" } };
    },
  );
  let clicks = 0;
  h.w.document.querySelector("button").onclick = () => clicks++;
  h.w.rememberAshbyForm(h.w.document);
  const result = h.w.document.querySelector("main");
  for (const markup of [
    "<h2>Application unsuccessful</h2>",
    "<h2>Resume upload successful</h2>",
    "<h2>Success!</h2>",
    "<h2>Your application was not submitted.</h2>",
    "<h2>Your application was submitted. Example only.</h2>",
    "<article><h2>Application submitted!</h2></article>",
    "<h2 hidden>Application submitted!</h2>",
  ]) {
    result.innerHTML = markup;
    await tick();
    assert.equal(h.w.detectAppliedStatus(), null, markup);
  }
  assert.equal(h.sent.length, 0);
  result.innerHTML = "<h2>Success! Your application was received.</h2>";
  await until(() => h.messages.includes("receipt-unsaved"));
  assert.equal(h.sent[0].type, "jobs:applied-status-observed");
  assert.equal(h.sent[0].jobTitle, "Example Engineer");
  assert.equal(h.sent[0].companyName, "Example");
  assert.equal(h.confirmations(), 1);
  online = true;
  h.w.dispatchEvent(new h.w.Event("online"));
  await until(() => h.sent.length === 2 && h.messages.at(-1) === "confirmed");
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.equal(h.sent.length, 2);
  assert.equal(clicks, 0);
  assert.equal(h.confirmations(), 1);
});

test("Ashby recognizes an explicit acceptance sentence in a visible custom success message", async (t) => {
  const accepted = "Your application was successfully submitted.";
  const message = `Congratulations on taking the first step! ${accepted} Our team will be in touch.`;
  const success = "ashby-application-form-success-container";
  const h = page(t, "<main></main>", ashbyUrl);
  const result = h.w.document.querySelector("main");

  for (const markup of [
    `<h2>${message}</h2>`,
    `<div class="${success}" hidden><h2>Success</h2><p>${message}</p></div>`,
    `<div class="${success}"><h2>Success</h2><div hidden>${message}</div></div>`,
    `<div class="${success}"><h2>Success</h2><div class="ashby-application-form-failure-container">${message}</div></div>`,
    `<div class="${success}"><h2>Success</h2><p>If your application was successfully submitted, you'll receive an email.</p></div>`,
    `<div class="${success}"><h2>Success</h2><p>Your application was not submitted.</p></div>`,
  ]) {
    result.innerHTML = markup;
    await tick();
    assert.equal(h.w.ashbySubmissionReceipt(h.w.document), null, markup);
    assert.equal(
      h.w.JobsPlatformConfig.confirmation(h.w.document, "ashby"),
      null,
    );
  }
  assert.equal(h.sent.length, 0);

  for (const body of [`<p>${message}</p>`, `<div>${message}</div>`, message]) {
    result.innerHTML = `<div class="${success}"><h2>Success</h2>${body}</div>`;
    assert.equal(h.w.ashbySubmissionReceipt(h.w.document)?.quote, accepted);
    assert(h.w.JobsPlatformConfig.confirmation(h.w.document, "ashby"));
  }
});

test("fresh Ashby receipt preserves the original posting and bound profile and skips an existing confirmation", async (t) => {
  const h = page(t, "<h2>Application submitted!</h2>", ashbyUrl);
  h.w.rememberAshbyForm(h.w.document);
  const live = h.w.detectAppliedStatus();
  const writes = [];
  let confirmed = false;
  const ctx = vm.createContext({
    URL,
    JobsJobMatch,
    publicJobUrl,
    chrome: { tabs: { sendMessage: async () => live } },
    JobsTabProfiles: {
      ensure: async () => ({
        id: "profile-1",
        profileName: "Fixture",
        lastSync: 17,
      }),
    },
    JobsRequests: {
      resolveJob: async () => ({
        state: "unmatched",
        application: { confirmed },
      }),
    },
    JobsSync: {
      record: async (record, source) => {
        writes.push([record, source]);
        confirmed = true;
      },
    },
  });
  vm.runInContext(worker, ctx);
  const sender = {
    documentId: "same",
    frameId: 0,
    url: ashbyUrl,
    tab: { id: 4 },
  };
  await ctx.recordAppliedStatus(live, sender);
  await ctx.recordAppliedStatus(live, sender);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0].jobLink, ashbyUrl.replace(/\/application$/, ""));
  assert.equal(writes[0][1].profileId, "profile-1");
});
