import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";

import { JobsJobMatch } from "../src/custom/job-match.js";
import {
  autoCloseReason,
  savedUnavailable,
} from "../src/custom/status-catalog.js";

const worker = await fixtureSource(["auto-close-background"], {
  start: ["initializeAutoCloseBackground"],
  doubles: {
    "application-run": ["applicationRun"],
    "panel-state": ["readPanelRecord"],
    sync: ["JobsSync"],
    "private-session": ["JobsPrivateSession"],
  },
});
const page = await fixtureSource(["auto-close"], {
  start: ["initializeAutoClose"],
});
const control = await fixtureSource(
  ["control-content", "source/content/shared/runtime-messages.js"],
  {
    start: ["initializeControlContent"],
    doubles: { "control-fields": ["JobsControlFields"] },
  },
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
function fixture(t, reason = "submitted", pageUrl = url) {
  const local = storage(),
    session = storage(),
    messages = [],
    changes = [],
    policyViolations = [],
    removed = [],
    runUrls = [];
  const tab = { id: 7, url: pageUrl },
    app = { id: "app-1", fromJobs: true, state: "finished" };
  const sender = {
    id: "extension",
    tab,
    frameId: 0,
    documentId: "document-1",
    url: pageUrl,
  };
  let availability = "removed",
    panelStatus,
    frameUrl,
    pending;
  let w, listeners;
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
        if (pending) await pending;
        return value;
      },
      remove: async (id) => removed.push(id),
    },
  };
  const context = vm.createContext({
    URL,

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
    applicationRun: async (_tabId, url) => {
      runUrls.push(url);
      return { ...app };
    },
    JobsSync: {
      availabilityStatus: async () =>
        typeof availability === "string"
          ? { state: availability }
          : availability,
    },
  });
  vm.runInContext(worker, context);
  w = new JSDOM("<main>Application</main>", {
    url: tab.url,
    runScripts: "outside-only",
  }).window;

  listeners = [];
  const addEventListener = w.addEventListener.bind(w);
  w.addEventListener = (type, ...args) => {
    if (type === "unload") {
      policyViolations.push(type);
      return;
    }
    return addEventListener(type, ...args);
  };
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
  w.eval(page);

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
      applicationId: app.id,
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
    w,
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
    runUrls,
    checks,
    offer,
    notice,
    frameUrl: (v) => {
      frameUrl = v;
    },
    status: (v) => {
      availability = v;
    },
    change: (key = "jobsSyncV1") =>
      changes.forEach((fn) => fn({ [key]: {} }, "local")),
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
  };
}

test("a redirect closes only a Jobs tab using the saved original posting", async (t) => {
  const board = "https://example.bamboohr.com/careers";
  const posting = board + "/506";
  const f = fixture(t, "unavailable", board);
  f.status({ state: "pending" });
  f.offer();
  await tick();
  assert.deepEqual(f.removed, []);
  assert.deepEqual(f.runUrls, []);

  f.app.fromJobs = false;
  f.status({ state: "pending", event_id: "receipt", postingUrl: posting });
  f.offer();
  await tick();
  assert.deepEqual(f.removed, []);

  f.app.fromJobs = true;
  f.offer();
  await tick();
  assert.deepEqual(f.removed, [f.tab.id]);
  assert.ok(f.runUrls.length > 0);
  assert.ok(f.runUrls.every((runUrl) => runUrl === posting));
});

test("a submission attempt, ready button or user action never closes", async (t) => {
  const h = fixture(t);
  for (const phase of [
    "submitting",
    "submission-unconfirmed",
    "submission-error",
    "ready-next",
    "ready-submit",
    "autofill-complete",
    "page-complete",
    "ai-review",
    "human-verification",
    "site-error",
    "ready-sign-in",
  ]) {
    h.offer({ phase });
    await tick();
    assert.deepEqual(h.removed, [], phase);
  }
});

test("replacement, manual steps and navigation cancel an in-flight close", async (t) => {
  for (const kind of [
    "navigation",
    "status",
    "pending-url",
    "application",
    "document",
    "pagehide",
    "disable",
    "frame",
    "session",
  ]) {
    const h = fixture(t);
    h.frameUrl(url + "/apply");
    const release = h.hold();
    h.offer({ frame: kind === "frame" });
    await tick();
    assert(h.checks.length > 0);
    if (kind === "navigation") {
      h.tab.url = url.replace("R1", "R2");
      h.w.history.replaceState({}, "", h.tab.url);
    }
    if (kind === "status") h.offer({ phase: "site-error" });
    if (kind === "pending-url") h.tab.pendingUrl = url.replace("R1", "R2");
    if (kind === "application") h.app.id = "app-2";
    if (kind === "document") h.sender.documentId = "replacement";
    if (kind === "disable") h.local.values.autofillEnabled = false;
    if (kind === "session") h.context.JobsPrivateSession.epoch++;
    if (kind === "frame") h.frameUrl(url + "/another-step");
    if (kind === "pagehide") {
      h.w.dispatchEvent(new h.w.PageTransitionEvent("pagehide"));
      assert.equal(h.changes.length, 0);
    }
    release();
    await tick();
    assert.deepEqual(h.removed, [], kind);
  }
});

test("foreign senders, frames, stale countdown messages and forged sources cannot close", async (t) => {
  const h = fixture(t);
  const message = {
    type: "jobs:auto-close",
    reason: "submitted",
    sourceDocumentId: h.sender.documentId,
    url,
  };
  for (const change of [{ id: "foreign" }, { frameId: 1 }, { documentId: "" }])
    await assert.rejects(
      h.context.handleAutoClose(message, { ...h.sender, ...change }),
    );
  await assert.rejects(
    h.context.handleAutoClose(
      { ...message, type: "jobs:auto-close-finish" },
      h.sender,
    ),
  );
  assert.equal(
    (await h.context.handleAutoClose(message, h.sender)).state,
    "ineligible",
  );
  assert.deepEqual(h.removed, []);
});

test("a current site receipt closes after the local write settles, including sync failure", async (t) => {
  for (const kind of ["saved", "failed", "navigation", "weak", "attempt"]) {
    const h = fixture(t);
    const send = h.w.chrome.runtime.sendMessage;
    let acknowledge;
    h.w.chrome.runtime.sendMessage = async (msg) =>
      msg.type === "saveApplication"
        ? new Promise((resolve) => {
            acknowledge = resolve;
          })
        : send(msg);
    const jobLink = url.replace("R1", "Original_R1");
    h.w.JobsControlFields = { create: () => ({}) };

    h.w.eval(control);
    const phases = [];
    h.w.JobsPageSession.attachStatus((phase, metadata) => {
      phases.push(phase);
      if (!metadata?.receiptSaved && phase !== "receipt-unsaved") return;
      assert.equal(metadata.jobUrl, jobLink);
      h.offer({ phase, jobUrl: metadata.jobUrl });
    });
    h.w.JobsJobMatch = JobsJobMatch;

    const operation = h.w.jobsSaveApplicationRecord({
      jobsSyncProof: kind === "attempt" ? "submit_attempt" : "ats_confirmation",
      jobLink,
    });
    await tick();
    assert.deepEqual(h.removed, []);
    if (kind === "navigation")
      h.w.history.replaceState({}, "", url.replace("R1", "R2"));
    acknowledge(
      kind === "failed"
        ? { error: "write failed" }
        : { ok: true, data: { ok: true, receiptSaved: kind !== "weak" } },
    );
    if (kind === "failed") await assert.rejects(operation, /write failed/);
    else await operation;
    await tick();
    assert.deepEqual(
      h.removed,
      ["saved", "weak", "failed"].includes(kind) ? [7] : [],
      kind,
    );
    assert.equal(
      phases.includes("receipt-unsaved"),
      ["weak", "failed"].includes(kind),
      kind,
    );
  }
});
