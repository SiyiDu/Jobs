import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { installPageLifecycle } from "./helpers/page-lifecycle.mjs";

const worker = await fixtureSource(["submission-background"], {
  start: ["initializeSubmissionBackground"],
  doubles: {
    sync: ["JobsSync"],
    "sync-requests": ["JobsRequests"],
    "tab-profiles": ["JobsTabProfiles"],
  },
});
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function flush() {
  await turn();
  await turn();
}

// Chrome's transport, tab binding, and remote persistence are fixture boundaries.
// Page navigation, DOM clicks, native validation, durable guard handling, and
// record message production execute the maintained modules unchanged.
async function page(
  t,
  {
    site,
    storage = {},
    documentId = "synthetic-document",
    html = '<form><label>First name<input name="firstName" value="Example"></label><button type="button" id="submit">Submit Application</button></form>',
    url = "https://jobs.ashbyhq.com/fixture/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa/application",
  } = {},
) {
  const h = await adapterPage(t, {
      site,
      html,
      url,
      modules: {
        entries: [
          "submission-guard",
          "source/content/shared/runtime-messages.js",
        ],
        start: ["initializeSubmissionGuard"],
        doubles: { "source/content/shared/runtime-messages.js": [] },
      },
    }),
    w = h.w;
  installPageLifecycle(w);
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  w.TextEncoder = TextEncoder;
  const messages = [],
    records = [],
    listeners = [];
  const original = w.chrome.runtime.sendMessage;
  storage["jobsOperator:1"] = { mode: "person", epoch: "fixture" };
  w.chrome.storage = {
    local: {
      get: async (key) => ({ [key]: structuredClone(storage[key]) }),
      set: async (values) => Object.assign(storage, structuredClone(values)),
    },
  };
  w.chrome.tabs = {
    sendMessage: async () => ({ active: true, url: w.location.href }),
  };
  w.chrome.runtime.onMessage = { addListener: (fn) => listeners.push(fn) };
  w.JobsTabProfiles = {
    verify: async () => ({ id: "fixture", profileName: "Fixture" }),
  };
  w.JobsRequests = {
    resolveJob: async () => ({
      state: "matched",
      application: { submitted: records.length > 0 },
    }),
  };
  w.JobsSync = {
    record: async (application, source) => {
      records.push(structuredClone({ application, source }));
    },
  };
  w.JobsPageSession = {
    confirmed() {},
    setAutofill() {},
    root: () => w.document.body,
  };
  w.chrome.runtime.sendMessage = async (message) => {
    messages.push(structuredClone(message));
    if (message.type === "jobs:removal-check")
      return { data: { removed: false } };
    if (message.type.startsWith("jobs:submission-"))
      return new Promise((resolve, reject) => {
        const sender = {
          id: "test",
          tab: { id: 1, title: "Synthetic Engineer" },
          documentId,
          url: w.location.href,
        };
        if (!listeners.some((fn) => fn(message, sender, resolve) === true))
          reject(Error("Missing actual submission worker"));
      });
    return original(message);
  };
  w.eval(worker);
  return {
    ...h,
    storage,
    messages,
    records,
    run: (options = {}) =>
      w.JobsAutomatic.advance({
        root: w.document.querySelector("form") || w.document.body,
        profile,
        action: "submit",
        selector: "#submit",
        fill: async () => {},
        setMessage() {},
        ...options,
      }),
  };
}

test("restarting the guard keeps the active page signal and cancels the run once on pagehide", async (t) => {
  const { w } = await page(t);
  let cancellations = 0;
  const signal = w.pageLifetime.signal;
  w.JobsSubmissionGuard.attach({ cancel: () => cancellations++ });
  w.initializeSubmissionGuard();
  assert.equal(w.pageLifetime.signal, signal);
  assert.equal(signal.aborted, false);
  w.dispatchEvent(new w.Event("pagehide"));
  assert.equal(signal.aborted, true);
  assert.equal(cancellations, 1);
});

test("actual automatic click persists attempted then native validation; no receipt and no second click", async (t) => {
  const h = await page(t);
  let clicks = 0;
  h.doc.querySelector("#submit").addEventListener("click", () => clicks++);
  await h.run();
  await flush();
  assert.equal(clicks, 1, JSON.stringify(h.notes));
  assert.deepEqual(
    h.notes
      .filter((n) => n.type.startsWith("auto_navigation_"))
      .map((n) => n.type),
    ["auto_navigation_attempt"],
  );
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].source.proof, "submit_attempt");
  assert.equal(
    Object.values(h.storage.jobsSubmissionGuardsV1)[0].state,
    "attempted",
  );
  const invalid = h.doc.createElement("input");
  invalid.required = true;
  h.doc.querySelector("form").append(invalid);
  invalid.checkValidity();
  await flush();
  assert.equal(h.records.at(-1).source.proof, "submit_validation_error");
  assert.equal(
    Object.values(h.storage.jobsSubmissionGuardsV1)[0].state,
    "validation_error",
  );
  await h.run();
  await flush();
  assert.equal(clicks, 1);
  assert.ok(h.records.every((row) => row.source.proof !== "ats_confirmation"));
});

test("a prepare failure stops the real automatic DOM click", async (t) => {
  const h = await page(t);
  let clicks = 0;
  h.doc.querySelector("#submit").addEventListener("click", () => clicks++);
  h.w.JobsRequests.resolveJob = async () => null;
  await h.run();
  await flush();
  assert.equal(clicks, 0);
  assert.equal(h.records.length, 0);
  assert.ok(
    h.messages.some((message) => message.type === "jobs:submission-prepare"),
    JSON.stringify(h.notes),
  );
});

test("an observed DOM click followed by an exception still records its actual attempt", async (t) => {
  const h = await page(t),
    button = h.doc.querySelector("#submit"),
    click = button.click.bind(button);
  let dispatched = 0;
  button.addEventListener("click", () => dispatched++);
  button.click = () => {
    click();
    throw Error("Synthetic post-dispatch failure");
  };
  await h.run();
  await flush();
  assert.equal(dispatched, 1);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].source.proof, "submit_attempt");
  assert.equal(
    Object.values(h.storage.jobsSubmissionGuardsV1)[0].state,
    "attempted",
  );
});

test("worker and page restart preserve an unknown submission guard and refuse another actual click", async (t) => {
  const storage = {},
    first = await page(t, { storage });
  await first.run();
  await flush();
  assert.equal(first.records.length, 1);
  first.w.close();
  const second = await page(t, { storage });
  let clicks = 0;
  second.doc.querySelector("#submit").addEventListener("click", () => clicks++);
  await second.run();
  await flush();
  assert.equal(clicks, 0);
  assert.equal(second.records.length, 0);
  assert.equal(
    Object.values(storage.jobsSubmissionGuardsV1)[0].state,
    "attempted",
  );
});

async function oraclePage(t, options = {}) {
  const h = await page(t, {
    ...options,
    site: "oracle",
    url: "https://fixture.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/123/apply",
    html: '<main id="main"><form><div class="input-row"></div><button type="button" id="submit">Submit Application</button></form></main>',
  });
  // Keep the adapter's declared fill boundary observable without supplying
  // unrelated Oracle controls. The page and worker tracking remain real.
  const advances = [];
  h.w.JobsAutomatic = {
    release() {},
    advance: async (options) => {
      advances.push(options);
      return true;
    },
  };
  await h.w.oracleRunApplication({
    getProfile: async () => profile,
    setMessage() {},
    autofillSettings: { saveApplications: true },
    ctx: {
      addEventListener: (target, type, fn) => target.addEventListener(type, fn),
    },
  });
  await flush();
  assert.equal(advances.length, 1);
  assert.equal(advances[0].action, "fill");
  assert.equal(h.records.length, 0);
  return h;
}

const earlierPreparation = {
  id: "earlier-guard",
  state: "prepared",
  at: 1,
  tabId: 9,
  documentId: "earlier-document",
  profileId: "earlier-profile",
  profileName: "Earlier Profile",
};

test("a child manual attempt survives lost ACK and worker restart with one validation identity", async (t) => {
  const storage = {},
    h = await oraclePage(t, { storage }),
    key = h.w.JobsJobMatch.key(h.w.location.href),
    send = h.w.chrome.runtime.sendMessage;
  storage.jobsSubmissionGuardsV1 = { [key]: earlierPreparation };
  let lost = false;
  h.w.chrome.runtime.sendMessage = async (message) => {
    const result = await send(message);
    if (message.type === "jobs:submission-observed" && !lost) {
      lost = true;
      throw Error("Synthetic lost ACK");
    }
    return result;
  };
  h.doc.querySelector("#submit").click();
  await flush();
  h.doc.querySelector("#submit").click();
  await flush();
  assert.equal(h.records.length, 1);
  const id =
    storage.jobsSubmissionGuardsV1[key].observed["synthetic-document"].id;
  const restarted = await oraclePage(t, { storage });
  restarted.doc.querySelector("#submit").click();
  await flush();
  assert.equal(restarted.records.length, 0);
  const input = restarted.doc.createElement("input");
  input.required = true;
  restarted.doc.querySelector("form").append(input);
  input.checkValidity();
  await flush();
  input.checkValidity();
  await flush();
  assert.equal(restarted.records.length, 1);
  assert.equal(restarted.records[0].source.eventId, id + "-validation");
  const { observed, ...root } = storage.jobsSubmissionGuardsV1[key];
  assert.deepEqual(root, earlierPreparation);
  assert.equal(observed["synthetic-document"].state, "validation_error");
});

test("assisted and unknown tabs stop before automatic Submit but may still go Next", async (t) => {
  for (const mode of ["agent", "page-tool", null]) {
    const h = await adapterPage(t, {
      operator: mode,
      html: '<form><input value="Ready"><button type="button">Continue</button></form>',
    });
    let clicks = 0;
    h.doc.querySelector("button").onclick = () => clicks++;
    await h.fill(() => {}, { action: "submit", selector: "button" });
    assert.equal(clicks, 0, mode);
    assert.equal(h.phases.at(-1), "ready-submit");
    assert.equal(
      h.notes.filter((n) => n.type === "auto_navigation_operator_blocked")
        .length,
      1,
    );
    const root = h.doc.querySelector("form");
    h.w.JobsAutomatic.release(root);
    await h.fill(() => {}, { action: "next", selector: "button" });
    assert.equal(clicks, 1);
  }
});
test("a stale page cannot prepare a submission after the worker changed ownership", async (t) => {
  const h = await page(t);
  h.storage["jobsOperator:1"] = { mode: "agent", epoch: "new" };
  let clicks = 0;
  h.doc.querySelector("button").onclick = () => clicks++;
  await h.run();
  assert.equal(clicks, 0);
  assert.equal(h.storage.jobsSubmissionGuardsV1, undefined);
  assert.ok(h.messages.some((m) => m.type === "jobs:submission-prepare"));
  assert.equal(
    h.notes.filter((n) => n.type === "auto_navigation_operator_changed").length,
    1,
  );
});

test("an explicit agent submit is authorized once for the same operator epoch", async (t) => {
  const h = await page(t);
  const actor = { mode: "agent", epoch: "explicit" };
  h.w.JobsOperator.update(actor);
  h.storage["jobsOperator:1"] = actor;
  let clicks = 0;
  h.doc.querySelector("#submit").onclick = () => clicks++;
  await h.run({ submitCommandEpoch: actor.epoch });
  await flush();
  assert.equal(clicks, 1, JSON.stringify(h.notes));
  assert.equal(h.records[0].source.proof, "submit_attempt");
  await h.run({ submitCommandEpoch: actor.epoch, retry: true });
  await flush();
  assert.equal(clicks, 1);
});
