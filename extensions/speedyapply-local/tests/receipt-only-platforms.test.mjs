import { fixtureSource } from "./helpers/fixture.mjs";
import { storage as memoryStorage } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import {
  receiptPosting,
  receiptScope,
  sameReceiptPosting,
} from "../src/custom/receipt-sites.js";
import { detectApplicationReceipt } from "../src/custom/application-receipts.js";

import { observeReceiptAttempts } from "../src/custom/receipt-observation.js";

import { JobsJobMatch } from "../src/custom/job-match.js";

const worker = await fixtureSource(
  [
    "source/applied-status-background.js",
    "source/receipt-context-background.js",
  ],
  {
    doubles: {
      sync: ["JobsSync"],
      "private-session": ["JobsPrivateSession"],
      "sync-requests": ["JobsRequests"],
    },
  },
);
const acceptance = "Your application has been submitted successfully.";
const fixtures = [
  [
    "Avature",
    "https://fixture.avature.net/en_US/careers/ApplicationComplete?jobId=123",
    "https://fixture.avature.net/en_US/careers/JobDetail/123",
  ],
  [
    "EA Avature",
    "https://jobs.ea.com/en_US/careers/ApplicationComplete?jobId=123",
    "https://jobs.ea.com/en_US/careers/JobDetail/123",
  ],
  [
    "Intuit Avature",
    "https://intuit.avature.net/externalCareers/JobApplication?pipelineId=123",
    "https://intuit.avature.net/externalCareers/JobDetail/123",
  ],
  [
    "Taleo",
    "https://fixture.taleo.net/careersection/external/application.jss?job=ABC123",
    "https://fixture.taleo.net/careersection/external/jobdetail.ftl?job=ABC123",
  ],
  [
    "Jane Street",
    "https://www.janestreet.com/join-jane-street/apply/123/",
    "https://www.janestreet.com/join-jane-street/position/123",
  ],
  [
    "ByteDance",
    "https://joinbytedance.com/search/123",
    "https://jobs.bytedance.com/en/position/123/detail",
  ],
  [
    "Yello",
    "https://fixture.yello.co/jobs/abc123",
    "https://fixture.yello.co/jobs/abc123",
  ],
  [
    "Meta",
    "https://www.metacareers.com/profile/job_details/123/",
    "https://www.metacareers.com/jobs/123",
  ],
  [
    "BrassRing",
    "https://sjobs.brassring.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=123&siteid=456&PageType=JobDetails&jobid=789",
    "https://sjobs.brassring.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=123&siteid=456&PageType=JobDetails&jobid=789",
  ],
  [
    "Google",
    "https://www.google.com/about/careers/applications/jobs/apply/123",
    "https://www.google.com/about/careers/applications/jobs/results/123",
  ],
  [
    "Microsoft Eightfold",
    "https://apply.careers.microsoft.com/careers/job/123",
    "https://apply.careers.microsoft.com/careers/job/123",
  ],
  [
    "Wolverine Pinpoint",
    "https://careers.wolve.com/en/postings/abc123/applications/new",
    "https://careers.wolve.com/en/postings/abc123",
  ],
  [
    "Innovative JazzHR",
    "https://career.innovativesystems.com/apply/abc123/Engineer",
    "https://career.innovativesystems.com/apply/abc123/Engineer",
  ],
  [
    "Nimble Comeet",
    "https://www.nimbleway.com/open-position?uid=AB.123",
    "https://www.nimbleway.com/open-position?uid=AB.123",
  ],
  [
    "Oracle Careers",
    "https://careers.oracle.com/en/sites/jobsearch/job/123/apply",
    "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/123",
  ],
  [
    "Oracle Cloud",
    "https://fixture.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/fixture/job/123/apply/section/3",
    "https://fixture.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/fixture/job/123",
  ],
];
function page(t, url, html) {
  const dom = new JSDOM(html, { url });
  t.after(() => dom.window.close());
  return dom.window.document;
}

test("receipt routes identify the original posting on each supported host", () => {
  for (const [name, url, jobUrl] of fixtures)
    assert.equal(receiptPosting(url)?.jobUrl, jobUrl, name);
});
test("receipt statements exclude instructions, templates, failures, other job cards and private form values", (t) => {
  const url = fixtures[0][1];
  for (const html of [
    "<h2>Application submitted after you click Submit</h2>",
    "<h2>Your application has been submitted?</h2>",
    "<h2>Your application has not been submitted.</h2>",
    "<h2>Your application will be submitted.</h2>",
    "<p>Once you see Your application has been submitted, you can close this page.</p>",
    "<h2>Thank you!</h2>",
    "<h2>Thank you for applying!</h2>",
    '<div role="status">Application successfully withdrawn.</div>',
    "<p>One or more jobs expired. Your application has been submitted for the remaining open position(s).</p>",
    ...[
      "nav",
      "footer",
      "aside",
      "blockquote",
      "article",
      "li",
      "textarea",
      "template",
    ].map((tag) => `<${tag}><p>${acceptance}</p></${tag}>`),
    `<div class="job-description"><p>${acceptance}</p></div>`,
    `<div role="row"><h2>${acceptance}</h2></div>`,
    `<div role="status"><span hidden>${acceptance}</span></div>`,
    `<div inert><p>${acceptance}</p></div>`,
    `<div aria-hidden="true"><p>${acceptance}</p></div>`,
    `<div data-jobs-ui><p>${acceptance}</p></div>`,
  ])
    assert.equal(detectApplicationReceipt(page(t, url, html)), null, html);
});

test("BrassRing tenants sharing one host and job number never share receipt identity", async () => {
  const posting = fixtures.find(([name]) => name === "BrassRing")[1];
  for (const other of [
    posting.replace("partnerid=123", "partnerid=321"),
    posting.replace("siteid=456", "siteid=654"),
  ]) {
    assert.equal(sameReceiptPosting(posting, other), false);
    assert.notEqual(receiptScope(posting), receiptScope(other));
    const h = background();
    await observe(h, posting, "jobs:receipt-submit-observed");
    h.setLive({ url: other, quote: acceptance });
    assert.equal(
      (
        await h.ctx.recordSubmittedNotice(
          { url: other, quote: acceptance },
          sender(other),
        )
      ).state,
      "unattributed",
    );
    assert.equal(h.records.length, 0);
  }
  assert.equal(
    receiptScope("https://sjobs.brassring.com/TGnewUI/thankyou"),
    "",
  );
});

test("Google application UUIDs cannot be truncated into numeric posting IDs", () => {
  for (const id of ["12345678-abcd-1234-abcd-123456789abc", "12345678abc"]) {
    assert.equal(
      receiptPosting(
        "https://www.google.com/about/careers/applications/apply/" +
          id +
          "/review",
      ),
      null,
    );
  }
  assert.equal(
    receiptPosting(
      "https://www.google.com/about/careers/applications/jobs/results/12345678-software-engineer",
    )?.id,
    "12345678",
  );
});

function background() {
  const local = memoryStorage();
  const storage = {},
    records = [];
  let live,
    duringResolve = () => {};
  const session = {
    get: async (key) => ({ [key]: storage[key] }),
    set: async (data) => Object.assign(storage, structuredClone(data)),
    remove: async (keys) => {
      for (const key of [keys].flat()) delete storage[key];
    },
  };
  const ctx = vm.createContext({
    URL,
    crypto: webcrypto,
    Date,
    JobsJobMatch,
    JobsPrivateSession: {
      epoch: 0,
      assertCurrent() {},
      commit: async (_epoch, data) => session.set(data),
    },
    chrome: {
      storage: { session, local },
      tabs: { sendMessage: async () => live },
    },
    JobsRequests: {
      resolveJob: async () => {
        duringResolve();
        return { state: "matched", application: { confirmed: false } };
      },
    },
    JobsSync: { record: async (...args) => records.push(args) },
  });
  vm.runInContext(worker, ctx);
  return {
    ctx,
    storage,
    local: local.values,
    records,
    setLive: (value) => {
      live = value;
    },
    onResolve: (fn) => {
      duringResolve = fn;
    },
  };
}
const sender = (url) => ({
  documentId: "doc-one",
  frameId: 0,
  tab: { id: 7 },
  url,
});
async function observe(
  h,
  url,
  type = "jobs:receipt-context-observed",
  tabId = 7,
) {
  return h.ctx.observeReceiptContext(
    { type, url },
    { ...sender(url), tab: { id: tabId } },
  );
}
test("public result components require this tab's recent submit for the same posting", async (t) => {
  for (const [receipt, posting, other, html] of [
    [
      "https://fixture.breezy.hr/p/abc123-engineer/apply/submitted",
      "https://fixture.breezy.hr/p/abc123-engineer/apply",
      "https://fixture.breezy.hr/p/xyz123-engineer",
      '<div class="application-confirmed"><i class="fa fa-check"></i></div>',
    ],
    [
      "https://jobs.dayforcehcm.com/fixture/candidateportal/jobs/123/apply/success",
      "https://jobs.dayforcehcm.com/en-US/fixture/candidateportal/jobs/123",
      "https://jobs.dayforcehcm.com/en-US/other/candidateportal/jobs/123",
      '<div test-id="success-dayforce-jobs">Merci !</div>',
    ],
    [
      "https://fixture.pinpointhq.com/en/postings/example/applications/thanks",
      "https://fixture.pinpointhq.com/postings/example/applications/new",
      "https://other.pinpointhq.com/en/postings/example",
      '<section id="application-thanks">Merci !</section>',
    ],
    [
      "https://recruiting.paylocity.com/Recruiting/Jobs/Success/123",
      "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/123",
      "https://recruiting.paylocity.com/Recruiting/Jobs/Details/456",
      '<div class="success-form-subheading"><img src="/Recruiting/Content/Images/ApplicationSuccess.png"></div>',
    ],
    [
      "https://fixture.applytojob.com/apply/confirm/abc123",
      "https://fixture.applytojob.com/apply/abc123/Engineer",
      "https://fixture.applytojob.com/apply/xyz123/Engineer",
      '<div class="page-body success"><h2>Merci !</h2></div>',
    ],
  ]) {
    const live = detectApplicationReceipt(page(t, receipt, html));
    assert.equal(live?.url, receipt);
    assert.equal(
      detectApplicationReceipt(page(t, receipt, `<div hidden>${html}</div>`)),
      null,
    );
    const h = background();
    h.setLive(live);
    const submit = () => h.ctx.recordSubmittedNotice(live, sender(receipt));
    assert.equal((await submit()).state, "unattributed");
    await assert.rejects(h.ctx.recordAppliedStatus(live, sender(receipt)));
    h.local["jobsTabSubmit:8"] = {
      jobUrl: posting,
      at: Date.now(),
      id: "different-tab",
    };
    assert.equal((await submit()).state, "unattributed");
    h.local["jobsTabSubmit:7"] = {
      jobUrl: other,
      at: Date.now(),
      id: "other-job",
    };
    assert.equal((await submit()).state, "unattributed");
    h.local["jobsTabSubmit:7"] = {
      jobUrl: posting,
      at: Date.now() - 31 * 60_000,
      id: "expired",
    };
    assert.equal((await submit()).state, "unattributed");
    assert.equal(h.records.length, 0);

    h.local["jobsTabSubmit:7"] = {
      jobUrl: posting,
      at: Date.now(),
      id: "matching",
    };
    h.setLive(null);
    await assert.rejects(submit(), /changed/i);
    h.setLive(live);
    const postedJob = posting.replace(
      "/Recruiting/Jobs/Apply/",
      "/Recruiting/Jobs/Details/",
    );
    assert.equal((await submit()).jobUrl, postedJob);
    assert.equal(h.records[0][0].jobLink, postedJob);
    assert.equal(h.records[0][1].proof, "ats_confirmation");
    assert.equal((await submit()).state, "confirmed");
    assert.equal(h.records.length, 1);
  }
});
test("visiting a posting and clicking submit never writes applied; a later live receipt confirms the same tab's job", async () => {
  const h = background(),
    posting = "https://fixture.avature.net/careers/JobDetail/Engineer/123",
    receipt = "https://fixture.avature.net/careers/ApplicationComplete";
  await observe(h, posting);
  await observe(
    h,
    "https://fixture.avature.net/careers/JobApplication?jobId=123",
    "jobs:receipt-submit-observed",
  );
  assert.equal(h.records.length, 0);
  assert.equal(h.local["jobsTabSubmit:7"].jobUrl, posting);
  h.setLive({ url: receipt, quote: acceptance });
  await h.ctx.recordSubmittedNotice(
    { url: receipt, quote: acceptance },
    sender(receipt),
  );
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0][0].jobLink, posting);
  assert.equal(h.records[0][1].proof, "ats_confirmation");
  await h.ctx.recordSubmittedNotice(
    { url: receipt, quote: acceptance },
    sender(receipt),
  );
  assert.equal(h.records.length, 1);
});
test("unattributed, old, other-tenant, other-tab and different-job notices never write", async () => {
  const posting = "https://fixture.avature.net/careers/JobDetail/123",
    receipt = "https://fixture.avature.net/careers/ApplicationComplete";
  for (const variant of [
    "no-attempt",
    "expired",
    "other-tenant",
    "other-tab",
    "other-job",
    "changed-document",
  ]) {
    const h = background();
    await observe(h, posting);
    if (variant !== "no-attempt")
      await observe(h, posting, "jobs:receipt-submit-observed");
    if (variant === "expired") h.local["jobsTabSubmit:7"].at -= 31 * 60 * 1000;
    const url =
      variant === "other-tenant"
        ? receipt.replace("fixture.", "other.")
        : variant === "other-job"
          ? receipt + "?jobId=456"
          : receipt;
    h.setLive({
      url: variant === "changed-document" ? url + "/changed" : url,
      quote: acceptance,
    });
    const call = () =>
      h.ctx.recordSubmittedNotice(
        { url, quote: acceptance },
        { ...sender(url), tab: { id: variant === "other-tab" ? 8 : 7 } },
      );
    if (variant === "changed-document") await assert.rejects(call, /changed/);
    else assert.equal((await call()).state, "unattributed");
    assert.equal(h.records.length, 0, variant);
  }
});

test("receipt gesture observation ignores synthetic clicks and does not modify the form", async (t) => {
  const doc = page(
    t,
    fixtures[0][1],
    '<form><input value="untouched"><button type="button">Submit application</button></form>',
  );
  const sent = [];
  const previous = {
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver,
  };
  globalThis.chrome = {
    runtime: {
      sendMessage: async (message) => {
        sent.push(message);
        return { ok: true };
      },
    },
  };
  globalThis.MutationObserver = doc.defaultView.MutationObserver;
  t.after(() => Object.assign(globalThis, previous));
  observeReceiptAttempts(doc);
  doc.querySelector("button").click();
  assert.equal(
    sent.filter((m) => m.type === "jobs:receipt-submit-observed").length,
    0,
  );
  assert.equal(
    sent.filter((m) => m.type === "jobs:receipt-context-observed").length,
    1,
  );
  assert.equal(doc.querySelector("input").value, "untouched");
  doc.defaultView.dispatchEvent(new doc.defaultView.Event("pagehide"));
});
