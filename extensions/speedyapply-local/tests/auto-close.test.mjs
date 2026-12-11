import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { readModule, readTestModule } from "./helpers/module-source.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import {
  autoCloseReason,
  savedUnavailable,
} from "../src/custom/status-catalog.js";

initializeJobMatchRules();
initializeJobMatch();
const sources = await Promise.all(
  ["auto-close-background.js", "auto-close-view.js", "auto-close.js"].map(
    (name) =>
      readModule(new URL("../src/custom/" + name, import.meta.url), "utf8"),
  ),
);
const runtimeMessages = await readTestModule(
  "source/content/shared/runtime-messages.js",
);
const url =
  "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/job/City/Engineer_R1";
const tick = async () => {
  for (let i = 0; i < 15; i++)
    await new Promise((resolve) => setImmediate(resolve));
};
const storage = () => {
  const values = {};
  return {
    values,
    get: async (keys) =>
      structuredClone(
        keys === null
          ? values
          : Object.fromEntries([keys].flat().map((k) => [k, values[k]])),
      ),
    set: async (entries) => Object.assign(values, structuredClone(entries)),
    remove: async (keys) => {
      for (const k of [keys].flat()) delete values[k];
    },
  };
};
function fixture(t, reason = "submitted") {
  const local = storage(),
    session = storage(),
    messages = [],
    changes = [],
    policyViolations = [],
    removed = [];
  const tab = { id: 7, url },
    app = { id: "app-1", fromJobs: true };
  const sender = {
    id: "extension",
    tab,
    frameId: 0,
    documentId: "document-1",
    url,
  };
  let now = 100000,
    verified = true,
    availability = "removed",
    panelStatus,
    frameUrl,
    pending;
  let w, timers, listeners;
  const DateClock = class extends Date {
    static now() {
      return now;
    }
  };
  const checks = [];
  const chrome = {
    runtime: { id: "extension", onMessage: { addListener() {} } },
    storage: { local, session },
    tabs: {
      onRemoved: { addListener() {} },
      get: async () => ({ ...tab }),
      sendMessage: async (_id, msg, target) => {
        checks.push(target);
        if (
          msg.type === "jobs:document-check" &&
          target.documentId === "frame-1"
        )
          return { url: frameUrl };
        if (target.documentId !== sender.documentId)
          throw Error("Document gone");
        let value;
        for (const fn of listeners)
          fn(msg, { id: "extension" }, (reply) => {
            value = reply;
          });
        return value;
      },
      remove: async (id) => removed.push(id),
    },
  };
  const context = vm.createContext({
    URL,
    Date: DateClock,
    crypto,
    chrome,
    JobsJobMatch,
    readPanelRecord: async () => structuredClone(panelStatus),
    savedUnavailable,
    JobsPrivateSession: {
      epoch: 0,
      assertCurrent(epoch) {
        assert.equal(epoch, this.epoch);
      },
    },
    applicationRun: async () => ({ ...app }),
    JobsSync: {
      resolveJob: async (...args) => {
        checks.push(args);
        if (pending) await pending;
        return { application: { confirmed: verified } };
      },
      availabilityStatus: async () =>
        typeof availability === "string"
          ? { state: availability }
          : availability,
    },
  });
  vm.runInContext(sources[0], context);
  function mount() {
    if (w) {
      w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
      w.close();
    }
    w = new JSDOM("<main>Application</main>", {
      url: tab.url,
      runScripts: "outside-only",
    }).window;
    timers = new Map();
    listeners = [];
    const addEventListener = w.addEventListener.bind(w);
    w.addEventListener = (type, ...args) => {
      if (type === "unload") {
        policyViolations.push(type);
        return;
      }
      return addEventListener(type, ...args);
    };
    let sequence = 0;
    w.Date.now = () => now;
    w.setTimeout = (fn, ms) => {
      const id = ++sequence;
      timers.set(id, { fn, at: now + ms });
      return id;
    };
    w.clearTimeout = (id) => timers.delete(id);
    w.chrome = {
      runtime: {
        id: "extension",
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (msg) => {
          messages.push(msg);
          try {
            return { data: await context.handleAutoClose(msg, sender) };
          } catch {
            return { error: "kept" };
          }
        },
      },
      storage: {
        onChanged: {
          addListener: (fn) => changes.push(fn),
          removeListener: (fn) => {
            const index = changes.indexOf(fn);
            if (index !== -1) changes.splice(index, 1);
          },
        },
      },
    };
    w.eval(sources[1]);
    w.eval(sources[2]);
  }
  mount();
  t.after(() => {
    w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
    w.close();
  });
  function offer({
    phase = reason === "submitted" ? "confirmed" : "job-unavailable",
    jobUrl,
    frame = false,
  } = {}) {
    const closeReason = autoCloseReason(
      phase,
      availability?.state ?? availability,
    );
    panelStatus = {
      url: tab.url,
      documentId: frame ? "frame-1" : sender.documentId,
      documentUrl: frame ? frameUrl : tab.url,
      closeReason,
      phase,
      jobUrl,
    };
    for (const fn of listeners)
      fn(
        {
          type: "jobs:page-status",
          data: {
            close: {
              url: tab.url,
              reason: closeReason,
              documentId: panelStatus.documentId,
            },
          },
        },
        { id: "extension" },
      );
  }
  const notice = () =>
    w.document.querySelector('[data-jobs-owner="auto-close"]')?.shadowRoot;
  return {
    get w() {
      return w;
    },
    context,
    local,
    session,
    tab,
    app,
    sender,
    messages,
    changes,
    policyViolations,
    removed,
    checks,
    offer,
    notice,
    frameUrl: (v) => {
      frameUrl = v;
    },
    verified: (v) => {
      verified = v;
    },
    status: (v) => {
      availability = v;
    },
    change: (key = "jobsSyncV1") =>
      changes.forEach((fn) => fn({ [key]: {} }, "local")),
    reload: () => {
      sender.documentId = "document-2";
      mount();
      offer();
    },
    hold: () => {
      let resolve;
      pending = new Promise((r) => {
        resolve = r;
      });
      return () => {
        pending = null;
        resolve();
      };
    },
    advance: async (ms) => {
      now += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      await tick();
    },
  };
}

test("saved receipt shows five full seconds, then closes only its Jobs tab", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  assert.match(h.notice().textContent, /该岗位已投递/);
  assert.match(h.notice().textContent, /5 秒后关闭/);
  await h.advance(4999);
  assert.deepEqual(h.removed, []);
  await h.advance(1);
  assert.deepEqual(h.removed, [7]);
  assert(h.checks.some((item) => item.documentId === "document-1"));
  assert(h.checks.some((item) => Array.isArray(item) && item[2]?.fresh));
});

test("auto-close works with unload forbidden by document policy without violations", async (t) => {
  const h = fixture(t);
  assert.deepEqual(h.policyViolations, []);
  h.offer();
  await tick();
  assert(h.notice());
  await h.advance(5000);
  assert.deepEqual(h.removed, [7]);
});

test("permanent pagehide disposes listeners and rejects late status or prepare replies", async (t) => {
  const h = fixture(t);
  const release = h.hold();
  h.offer();
  await tick();
  h.w.dispatchEvent(new h.w.PageTransitionEvent("pagehide"));
  assert.equal(h.changes.length, 0);
  release();
  await tick();
  h.offer();
  h.change();
  await h.advance(6000);
  assert.equal(h.notice(), undefined);
  assert.deepEqual(h.removed, []);
});

test("cached pagehide clears the countdown and restored pages can handle fresh status", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  h.w.dispatchEvent(
    new h.w.PageTransitionEvent("pagehide", { persisted: true }),
  );
  assert.equal(h.notice(), undefined);
  assert.equal(h.changes.length, 1);
  await h.advance(6000);
  assert.deepEqual(h.removed, []);
  h.w.dispatchEvent(
    new h.w.PageTransitionEvent("pageshow", { persisted: true }),
  );
  h.offer();
  await tick();
  assert.match(h.notice().textContent, /5 秒后关闭/);
  await h.advance(4999);
  assert.deepEqual(h.removed, []);
  await h.advance(1);
  assert.deepEqual(h.removed, [7]);
});

test("submit attempts, pending sync and failed delivery never start a countdown", async (t) => {
  const h = fixture(t);
  h.verified(false);
  h.offer();
  await tick();
  assert.equal(h.notice(), undefined);
  await h.advance(6000);
  assert.deepEqual(h.removed, []);
  h.verified(true);
  h.change();
  await tick();
  assert.match(h.notice().textContent, /5 秒后关闭/);
});

test("manual tabs and disabled settings are ineligible without server reads", async (t) => {
  for (const kind of ["manual", "disabled", "extension-disabled"]) {
    const h = fixture(t);
    if (kind === "manual") h.app.fromJobs = false;
    else if (kind === "disabled")
      h.local.values.settings = {
        autofillSettings: { autoCloseFinishedPages: false },
      };
    else h.local.values.autofillEnabled = false;
    h.offer();
    await tick();
    await h.advance(10000);
    assert.equal(h.notice(), undefined);
    assert.deepEqual(h.removed, []);
    assert(!h.checks.some(Array.isArray));
  }
});

test("keep cancels closing and remains kept after rerender, worker re-evaluation and page reload", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  h.notice().querySelector("button").click();
  await tick();
  h.offer();
  h.change();
  await h.advance(6000);
  assert.deepEqual(h.removed, []);
  assert.equal(h.notice(), undefined);
  h.reload();
  await tick();
  await h.advance(6000);
  assert.equal(h.notice(), undefined);
  assert.deepEqual(h.removed, []);
});

test("a new application does not inherit keep from an older application", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  h.notice().querySelector("button").click();
  await tick();
  h.app.id = "app-2";
  h.reload();
  await tick();
  assert(h.notice());
});

test("navigation to another posting or a replacement status retains the tab", async (t) => {
  for (const kind of [
    "navigation",
    "status",
    "pending-url",
    "application",
    "document",
  ]) {
    const h = fixture(t);
    h.offer();
    await tick();
    if (kind === "navigation") {
      h.tab.url = url.replace("R1", "R2");
      h.w.history.replaceState({}, "", h.tab.url);
    }
    if (kind === "status") h.offer({ phase: "site-error" });
    if (kind === "pending-url") h.tab.pendingUrl = url.replace("R1", "R2");
    if (kind === "application") h.app.id = "app-2";
    if (kind === "document") h.sender.documentId = "replacement";
    await h.advance(5000);
    assert.deepEqual(h.removed, [], kind);
  }
});

test("disabling the feature during countdown immediately removes the notice", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  h.local.values.settings = {
    autofillSettings: { autoCloseFinishedPages: false },
  };
  h.change("settings");
  await tick();
  assert.equal(h.notice(), undefined);
  await h.advance(5000);
  assert.deepEqual(h.removed, []);
});

test("keeping the page during a slow final verification wins over the in-flight close", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  const release = h.hold();
  await h.advance(5000);
  h.notice().querySelector("button").click();
  await tick();
  release();
  await tick();
  assert.deepEqual(h.removed, []);
});

test("navigation while preparing cannot show an old page's countdown", async (t) => {
  const h = fixture(t);
  const release = h.hold();
  h.offer();
  await tick();
  h.tab.url = url.replace("R1", "R2");
  h.w.history.replaceState({}, "", h.tab.url);
  release();
  await tick();
  assert.equal(h.notice(), undefined);
  assert.deepEqual(h.removed, []);
});

test("queued reports and known terminal outcomes permit closing without a catalogue match", async (t) => {
  for (const status of [
    "pending",
    "ready",
    "unmatched",
    "reported",
    "expired",
    "restoring",
    "restored",
    "error",
    "removed",
    "already_removed",
    "protected",
  ]) {
    const h = fixture(t, "unavailable");
    h.status(status);
    h.offer();
    await tick();
    const accepted = [
      "unmatched",
      "removed",
      "already_removed",
      "protected",
    ].includes(status);
    assert.equal(!!h.notice(), accepted, status);
    await h.advance(5000);
    assert.deepEqual(h.removed, accepted ? [7] : [], status);
  }
  const missing = fixture(t, "unavailable");
  missing.status({
    state: "pending",
    event_id: "entry-report",
    code: "page_missing",
  });
  missing.offer();
  await tick();
  assert.equal(missing.notice(), undefined);
  const queued = fixture(t, "unavailable");
  queued.status({ state: "pending", event_id: "durable-event" });
  queued.offer();
  await tick();
  assert.ok(queued.notice());
  await queued.advance(5000);
  assert.deepEqual(queued.removed, [7]);
  const h = fixture(t, "unavailable");
  h.offer();
  await tick();
  h.status("restoring");
  await h.advance(5000);
  assert.deepEqual(h.removed, []);
});

test("foreign senders, frames, premature finish and forged claims cannot close", async (t) => {
  const h = fixture(t);
  h.offer();
  await tick();
  const token = h.session.values["jobsAutoClose:7"].token;
  const message = {
    type: "jobs:auto-close-finish",
    reason: "submitted",
    sourceDocumentId: h.sender.documentId,
    url,
    token,
  };
  for (const change of [{ id: "foreign" }, { frameId: 1 }, { documentId: "" }])
    await assert.rejects(
      h.context.handleAutoClose(message, { ...h.sender, ...change }),
    );
  assert.equal(
    (await h.context.handleAutoClose(message, h.sender)).state,
    "ineligible",
  );
  await h.context.handleAutoClose({ ...message, token: "forged" }, h.sender);
  assert.deepEqual(h.removed, []);
});

test("removing the notice or leaving the document never silently closes", async (t) => {
  for (const kind of ["notice", "pagehide"]) {
    const h = fixture(t);
    h.offer();
    await tick();
    if (kind === "notice") h.notice().host.remove();
    else h.w.dispatchEvent(new h.w.Event("pagehide"));
    await h.advance(5000);
    assert.deepEqual(h.removed, []);
  }
});

test("receipts and attempts publish their result to the shared status path with the original posting", async (t) => {
  const h = fixture(t);
  const saved = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) =>
    msg.type === "saveApplication" ? { ok: true } : saved(msg);
  h.w.JobsPageSession = {
    confirmed: (phase, jobUrl) => h.offer({ phase, jobUrl }),
    attempted: () => h.offer({ phase: "submitting" }),
  };
  h.w.JobsJobMatch = JobsJobMatch;
  h.w.eval(runtimeMessages);
  const jobLink = url.replace("R1", "Original_R1");
  await h.w.jobsSaveApplicationRecord({
    jobsSyncProof: "submit_attempt",
    jobLink,
  });
  await tick();
  assert.equal(h.notice(), undefined);
  await h.w.jobsSaveApplicationRecord({
    jobsSyncProof: "ats_confirmation",
    jobLink,
  });
  await tick();
  assert(h.notice());
  assert(h.checks.some((item) => Array.isArray(item) && item[0] === jobLink));
  await h.advance(5000);
  assert.deepEqual(h.removed, [7]);
});

test("previous submissions and a site's explicit already-applied outcome use the same countdown", async (t) => {
  for (const phase of [
    "previously-confirmed",
    "already-applied",
    "applied-unmatched",
    "applied-synced",
    "applied-recorded",
  ]) {
    const h = fixture(t);
    h.verified(false);
    h.offer({ phase });
    await tick();
    assert.equal(
      h.notice(),
      undefined,
      "unacknowledged receipts keep the tab open",
    );
    h.verified(true);
    h.change();
    await tick();
    assert.match(h.notice().textContent, /5 秒后关闭/, phase);
    await h.advance(5000);
    assert.deepEqual(h.removed, [7], phase);
  }
  const h = fixture(t);
  for (const phase of [
    "receipt-unsaved",
    "applied-sync-failed",
    "submission-unconfirmed",
    "site-error",
    "ready-sign-in",
  ]) {
    h.offer({ phase });
    await tick();
    assert.equal(h.notice(), undefined, phase);
  }
});

test("the top countdown closes for a live application frame and retains a replacement frame", async (t) => {
  for (const replaced of [false, true]) {
    const h = fixture(t);
    h.frameUrl(url + "/apply");
    h.offer({ frame: true });
    await tick();
    assert(h.notice());
    if (replaced) h.frameUrl(url + "/another-step");
    await h.advance(5000);
    assert.deepEqual(h.removed, replaced ? [] : [7]);
  }
});
