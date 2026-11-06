import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import {
  detectApplicationReceipt,
  receiptJobUrl,
} from "../src/custom/application-receipts.js";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { readModule } from "./helpers/module-source.mjs";

initializeJobMatchRules();
initializeJobMatch();
const posting =
  "https://fixture.applytojob.com/apply/AbC123xyZ9/Example-Engineer";
const receipt = "https://fixture.applytojob.com/apply/confirm/AbC123xyZ9";
const quote = "Your application has been received.";
const html = `<h1>Example Engineer</h1><h2>${quote}</h2><p>Thank you for your interest in this position.</p>`;
const read = (path) =>
  readModule(new URL("../" + path, import.meta.url), "utf8");
const worker = await read("source/applied-status-background.js");

function page(t, url = receipt, content = html) {
  const w = new JSDOM(content, { url }).window;
  t.after(() => w.close());
  return w.document;
}

test("JazzHR confirmation requires its receipt route and visible acceptance heading", (t) => {
  for (const domain of ["applytojob.com", "theresumator.com"]) {
    const url = receipt.replace("applytojob.com", domain);
    const found = detectApplicationReceipt(page(t, url));
    assert.equal(found?.quote, quote);
    assert.equal(found.url, url);
    assert.equal(receiptJobUrl(url), url.replace("/confirm", ""));
  }
  assert.equal(receiptJobUrl(posting), "", "ordinary forms still use autofill");
  for (const [url, content] of [
    [posting, html],
    [receipt, `<div hidden>${html}</div>`],
    [receipt, `<div style="display:none">${html}</div>`],
    [receipt, `<nav><h2>${quote}</h2></nav>`],
    [receipt, `<blockquote><h2>${quote}</h2></blockquote>`],
    [receipt, `<h2>Your application has not been received.</h2>`],
    [receipt, `<p>${quote}</p>`],
    [receipt, `<h2>Your application has been received. Example text.</h2>`],
    [receipt.replace("applytojob.com", "applytojob.com.example.test"), html],
    [receipt.replace("https:", "http:"), html],
    [receipt.replace("https://", "https://user:secret@"), html],
    [receipt + "/another-step", html],
  ])
    assert.equal(detectApplicationReceipt(page(t, url, content)), null, url);
});

function background(attempt = { jobUrl: posting, at: Date.now() }) {
  const session = attempt ? { "jobsTabSubmit:4": attempt } : {};
  const records = [];
  let live = { url: receipt, quote };
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    chrome: {
      storage: {
        session: { get: async () => ({}), remove: async () => {} },
        local: {
          get: async (key) => ({ [key]: session[key] }),
          set: async (data) => Object.assign(session, data),
        },
      },
      tabs: { sendMessage: async () => live },
    },
    JobsSync: { record: async (...args) => records.push(args) },
  });
  vm.runInContext(worker, context);
  return {
    records,
    session,
    changeReceipt: () => (live = null),
    run: (tabId = 4) =>
      context.recordSubmittedNotice(
        { url: receipt, quote },
        {
          documentId: "receipt-doc",
          frameId: 0,
          tab: { id: tabId },
          url: receipt,
        },
      ),
  };
}

test("JazzHR receipt confirms only the original same-tab posting URL and deduplicates", async () => {
  const h = background();
  assert.equal((await h.run()).state, "pending");
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0][0].jobLink, posting, "retain the original slug");
  assert.equal(h.records[0][1].proof, "ats_confirmation");
  assert.equal((await h.run()).state, "confirmed");
  assert.equal(h.records.length, 1);
});

test("JazzHR receipt refuses another posting, tenant, tab, expired attempt or stale document", async () => {
  for (const attempt of [
    null,
    { jobUrl: posting.replace("AbC123xyZ9", "Other98765"), at: Date.now() },
    { jobUrl: posting.replace("AbC123xyZ9", "abc123xyZ9"), at: Date.now() },
    { jobUrl: posting.replace("fixture.", "other."), at: Date.now() },
    { jobUrl: receipt, at: Date.now() },
    { jobUrl: posting, at: Date.now() - 31 * 60000 },
    { jobUrl: posting, at: Date.now() + 60000 },
  ]) {
    const h = background(attempt);
    assert.equal((await h.run()).state, "unattributed");
    assert.equal(h.records.length, 0);
  }
  const h = background();
  assert.equal((await h.run(5)).state, "unattributed");
  h.changeReceipt();
  await assert.rejects(h.run(), /changed/);
  assert.equal(h.records.length, 0);
});

test("JazzHR success metadata preserves its pending attempt; a new posting clears it", async () => {
  const source = await read("source/background-api.js");
  const session = { "jobsTabSubmit:4": { jobUrl: posting, at: Date.now() } };
  const context = vm.createContext({
    URL,
    JobsJobMatch,
    JobsPrivateSession: {
      epoch: 1,
      commit: async (_epoch, data) => Object.assign(session, data),
    },
    chrome: {
      runtime: {
        id: "jobs",
        onMessage: { addListener() {} },
        onConnect: { addListener() {} },
      },
      storage: {
        session: { get: async () => ({}), remove: async () => {} },
        local: {
          get: async (key) => ({ [key]: session[key] }),
          remove: async (key) => delete session[key],
        },
      },
    },
  });
  vm.runInContext(source, context);
  const observe = (url) =>
    context.handle(
      { type: "storeJobDetails", appUrl: url, title: "", description: "" },
      { id: "jobs", tab: { id: 4 }, frameId: 0, url },
    );
  await observe(receipt);
  assert.equal(session["jobsTabSubmit:4"]?.jobUrl, posting);
  await observe(posting.replace("AbC123xyZ9", "Other98765"));
  assert.equal(session["jobsTabSubmit:4"], undefined);
});
