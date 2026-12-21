import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const source = await fixtureSource(
  [
    "source/content/shared/runtime-messages.js",
    "source/content/shared/response-capture.js",
    "source/content/adapters/greenhouse.js",
  ],
  {
    doubles: {
      "control-content": ["JobsPageSession"],
      "source/content/shared/dom-controls.js": ["jobsWaitForCssNodes"],
    },
  },
);
const job = "https://job-boards.greenhouse.io/fixture/jobs/123";
function page(
  t,
  { url = job, applied = true, confirmed = false, record = true } = {},
) {
  const dom = new JSDOM(
    "<!doctype html><title>Thank you for applying</title>",
    { url, runScripts: "outside-only" },
  );
  const w = dom.window,
    saved = [],
    phases = [],
    events = new Map(),
    queries = [],
    formWaits = [],
    statusDetails = [];
  t.after(() => w.close());
  w.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "saveApplication") {
          saved.push(structuredClone(message));
          return { ok: true, data: { receiptSaved: true } };
        }
        queries.push(message);
        return { data: { applied, confirmed } };
      },
    },
  };
  w.eval(source);
  w.JobsPageSession = {
    confirmed: () => (saved) =>
      phases.push(saved ? "confirmed" : "receipt-unsaved"),
  };
  w.jobsWaitForCssNodes = (selector) => {
    formWaits.push(selector);
    return new Promise(() => {});
  };
  const ctx = {
    isInvalid: false,
    addEventListener(_target, event, fn) {
      events.set(event, fn);
    },
  };
  const run = () =>
    w.greenhouseRunApplication({
      ctx,
      setMessage: (value, details) => {
        phases.push(value);
        statusDetails.push(details);
      },
      autofillSettings: { saveApplications: record },
      getProfile: () => {
        throw Error("Receipt must not read Profile");
      },
    });
  return {
    w,
    dom,
    saved,
    phases,
    queries,
    events,
    ctx,
    run,
    formWaits,
    statusDetails,
  };
}

test("Greenhouse embedded receipt requires an attempt and retries a missing acknowledgement", async (t) => {
  const h = page(t, {
    url: "https://job-boards.greenhouse.io/embed/job_app/confirmation?for=fixture&token=123",
    applied: false,
  });
  await h.run();
  assert.equal(h.saved.length, 0);
  let attempts = 0;
  h.w.chrome.runtime.sendMessage = async (message) =>
    message.type === "saveApplication"
      ? { ok: true, data: { receiptSaved: ++attempts > 1 } }
      : { data: { applied: true } };
  await h.events.get("focus")();
  assert.equal(h.phases.at(-1), "receipt-unsaved");
  await h.events.get("online")();
  assert.equal(h.phases.at(-1), "confirmed");
  await h.events.get("focus")();
  assert.equal(attempts, 2);
});

test("Greenhouse ignores other jobs, hosts and non-receipt paths", async (t) => {
  const h = page(t);
  await h.run();
  for (const url of [
    job + "/review",
    job + "/confirmation/other",
    job.replace("123", "456") + "/confirmation",
    "https://example.test/fixture/jobs/123/confirmation",
  ]) {
    h.dom.reconfigure({ url });
    await h.events.get("jobs:locationchange")();
  }
  assert.equal(h.saved.length, 0);
  assert.equal(h.queries.length, 0);
});

test("navigation during receipt identity lookup never confirms the replacement document", async (t) => {
  const h = page(t, { url: job + "/confirmation" });
  h.w.chrome.runtime.sendMessage = async () => {
    h.dom.reconfigure({ url: job.replace("123", "456") + "/confirmation" });
    return { data: { applied: true } };
  };
  await h.run();
  assert.equal(h.saved.length, 0);
});
