import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { JobsJobMatch } from "../src/custom/job-match.js";

const posting =
  "https://fixture.applytojob.com/apply/AbC123xyZ9/Example-Engineer";
const receipt = "https://fixture.applytojob.com/apply/confirm/AbC123xyZ9";
const quote = "Your application has been received.";

const worker = await fixtureSource(["source/applied-status-background.js"], {
  doubles: { sync: ["JobsSync"] },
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
