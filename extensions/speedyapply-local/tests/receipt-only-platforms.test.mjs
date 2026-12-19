import { storage as memoryStorage } from "./helpers/account-memory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import {
  receiptPosting,
  receiptSite,
  receiptScope,
  sameReceiptPosting,
} from "../src/custom/receipt-sites.js";
import { detectApplicationReceipt } from "../src/custom/application-receipts.js";
import { detectReceiptEvidence } from "../src/custom/receipt-evidence.js";
import { observeReceiptAttempts } from "../src/custom/receipt-observation.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { readTestModule } from "./helpers/module-source.mjs";
initializeJobMatchRules();
initializeJobMatch();
const worker = await readTestModule("source/applied-status-background.js");
const contextWorker = await readTestModule(
  "source/receipt-context-background.js",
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
function receiptHtml(name) {
  return name === "Jane Street"
    ? '<div id="thanks-modal" role="dialog"><h4>Thank you for your application.</h4></div>'
    : `<main><h2>${acceptance}</h2></main>`;
}
for (const [name, url, jobUrl] of fixtures) {
  test(
    name + ": only visible acceptance on the identified job produces a receipt",
    (t) => {
      assert.equal(receiptPosting(url)?.jobUrl, jobUrl);
      const doc = page(t, url, receiptHtml(name));
      assert(detectApplicationReceipt(doc));
      doc.body.firstElementChild.hidden = true;
      assert.equal(detectApplicationReceipt(doc), null);
      doc.body.firstElementChild.hidden = false;
      doc.body.firstElementChild.style.display = "none";
      assert.equal(detectApplicationReceipt(doc), null);
      doc.body.innerHTML =
        "<h1>Review your application</h1><button disabled>Submit application</button>";
      assert.equal(detectApplicationReceipt(doc), null);
    },
  );
}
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
test("only named careers hosts are eligible; job identities never come from profile IDs or arbitrary query parameters", (t) => {
  for (const url of [
    "https://avature.net.attacker.test/careers/JobDetail/123",
    "https://fixture.taleo.net.attacker.test/careersection/apply?job=123",
    "https://www.google.com/search?q=application+submitted",
    "https://www.janestreet.com/application-closed/",
    "https://www.metacareers.com.attacker.test/jobs/123",
    "http://fixture.avature.net/careers/JobDetail/123",
    "https://user:pass@fixture.avature.net/careers/JobDetail/123",
  ]) {
    assert.equal(receiptSite(url), "");
    assert.equal(
      detectApplicationReceipt(page(t, url, `<h2>${acceptance}</h2>`)),
      null,
    );
  }
  for (const url of [
    "https://fixture.avature.net/careers/ThankYou?candidateId=123",
    "https://fixture.taleo.net/careersection/external/thankyou.jss?reqNo=123",
    "https://www.metacareers.com/profile/123",
    "https://www.google.com/about/careers/applications/dashboard",
    "https://www.nimbleway.com/open-position?uid=AB.123&uid=AB.456",
    "https://sjobs.brassring.com/TGnewUI/thankyou?jobid=789",
  ])
    assert.equal(receiptPosting(url), null, url);
  assert.notEqual(
    receiptScope("https://one.avature.net/"),
    receiptScope("https://two.avature.net/"),
  );
});
test("a generic thank-you document can report evidence but cannot invent a job identity", (t) => {
  const doc = page(
    t,
    "https://fixture.avature.net/careers/ApplicationComplete",
    `<h2>${acceptance}</h2>`,
  );
  assert(detectReceiptEvidence(doc));
  assert.equal(detectApplicationReceipt(doc), null);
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

test("explicit success containers retain their own visibility scope when receipt helpers are shared", (t) => {
  const doc = page(
    t,
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/1234567/success",
    '<article><oc-success-page-content><h2 data-test="success-page-confirmation">Application submitted!</h2><p>Your application for Engineer at Fixture has been submitted successfully.</p></oc-success-page-content></article>',
  );
  assert(
    detectApplicationReceipt(doc),
    "an article can contain the platform's explicit success page",
  );
  doc.querySelector("article").hidden = true;
  assert.equal(detectApplicationReceipt(doc), null);
  doc.querySelector("article").hidden = false;
  doc.querySelector("article").style.visibility = "collapse";
  assert.equal(detectApplicationReceipt(doc), null);
  const generic = page(
    t,
    fixtures[0][1],
    `<article><h2>${acceptance}</h2></article>`,
  );
  assert.equal(
    detectApplicationReceipt(generic),
    null,
    "generic text still excludes other job cards",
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
  vm.runInContext(worker + "\n" + contextWorker, ctx);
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
test("a Meta submit gesture cannot confirm a missing posting even before context cleanup", async () => {
  const h = background();
  const posting = "https://www.metacareers.com/jobs/12345678";
  const url = "https://www.metacareers.com/jobs/position-not-available/";
  await observe(h, posting);
  await observe(
    h,
    "https://www.metacareers.com/profile/create_application/12345678/",
    "jobs:receipt-submit-observed",
  );
  assert.equal(h.local["jobsTabSubmit:7"].jobUrl, posting);
  h.setLive({ url, quote: acceptance });
  const result = await h.ctx.recordSubmittedNotice(
    { url, quote: acceptance },
    sender(url),
  );
  assert.equal(result.state, "unattributed");
  await observe(h, url);
  assert.equal(h.local["jobsTabSubmit:7"], undefined);
  assert.equal(h.records.length, 0);
});

test("navigating to another posting or a listing clears the previous pending association", async () => {
  const h = background(),
    posting = "https://fixture.avature.net/careers/JobDetail/123";
  await observe(h, posting, "jobs:receipt-submit-observed");
  await h.ctx.observeReceiptContext(
    {
      type: "jobs:receipt-link-observed",
      url: posting,
      targetUrl: posting.replace("123", "456"),
    },
    sender(posting),
  );
  assert.equal(
    h.storage["jobsReceiptContext:7"].targetUrl,
    undefined,
    "a related-job link is not an application alias",
  );
  await observe(h, posting.replace("123", "456"));
  assert.equal(h.local["jobsTabSubmit:7"], undefined);
  assert.match(h.storage["jobsReceiptContext:7"].jobUrl, /456$/);
  await observe(h, "https://fixture.avature.net/careers/SearchJobs");
  assert.equal(h.storage["jobsReceiptContext:7"], undefined);
});
test("direct receipts retain the original public URL and recheck the live page after resolution", async () => {
  const h = background(),
    original = "https://jobs.ea.com/en_US/careers/JobDetail/Engineer/123",
    url = "https://jobs.ea.com/en_US/careers/ApplicationComplete?jobId=123";
  await observe(h, original);
  const live = { url, quote: acceptance, jobTitle: "", companyName: "" };
  h.setLive(live);
  await h.ctx.recordAppliedStatus(live, sender(url));
  assert.equal(h.records[0][0].jobLink, original);
  h.onResolve(() => h.setLive({ ...live, quote: "Review application" }));
  await assert.rejects(
    () => h.ctx.recordAppliedStatus(live, sender(url)),
    /changed/,
  );
  assert.equal(h.records.length, 1);
});
test("an observed Intuit apply link keeps its original board identity across the Avature redirect", async () => {
  const h = background(),
    original = "https://jobs.intuit.com/job/location/engineer/123/987654",
    target =
      "https://intuit.avature.net/externalCareers/JobApplication?pipelineId=456";
  await observe(h, original);
  await h.ctx.observeReceiptContext(
    { type: "jobs:receipt-link-observed", url: original, targetUrl: target },
    sender(original),
  );
  await observe(h, target, "jobs:receipt-submit-observed");
  assert.equal(h.local["jobsTabSubmit:7"].jobUrl, original);
  const live = {
    url: target,
    quote: acceptance,
    jobTitle: "",
    companyName: "",
  };
  h.setLive(live);
  await h.ctx.recordAppliedStatus(live, sender(target));
  assert.equal(h.records[0][0].jobLink, original);
  const unrelated =
    "https://another.avature.net/externalCareers/JobApplication?pipelineId=456";
  for (const targetUrl of [
    unrelated,
    target.replace("JobApplication", "JobDetail/789"),
    target + "&pipelineId=789",
  ])
    await h.ctx.observeReceiptContext(
      { type: "jobs:receipt-link-observed", url: original, targetUrl },
      sender(original),
    );
  assert.equal(
    h.storage["jobsReceiptContext:7"].targetUrl,
    "https://intuit.avature.net/externalCareers/JobDetail/456",
  );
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
