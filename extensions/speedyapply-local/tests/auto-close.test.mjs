import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { panelWorker, dispatch, event } from "./helpers/panel-worker.mjs";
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
  ["auto-close-background.js", "auto-close.js"].map((name) =>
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
    app = { id: "app-1", fromJobs: true, state: "finished" };
  const sender = {
    id: "extension",
    tab,
    frameId: 0,
    documentId: "document-1",
    url,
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
    applicationRun: async () => ({ ...app }),
    JobsSync: {
      availabilityStatus: async () =>
        typeof availability === "string"
          ? { state: availability }
          : availability,
    },
  });
  vm.runInContext(sources[0], context);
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
  w.eval(sources[1]);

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

test("saved current and historical receipts close immediately, with no countdown or server lookup", async (t) => {
  for (const phase of [
    "confirmed",
    "previously-confirmed",
    "already-applied",
    "applied-synced",
    "applied-recorded",
  ]) {
    const h = fixture(t);
    h.offer({ phase });
    await tick();
    assert.deepEqual(h.removed, [7], phase);
    assert.equal(h.notice(), undefined);
    assert.deepEqual(h.policyViolations, []);
    assert.equal(h.messages.length, 1);
    assert(h.checks.some((item) => item.documentId === "document-1"));
  }
});

test("a submission attempt, ready button, user action or failed write never closes", async (t) => {
  const h = fixture(t);
  for (const phase of [
    "receipt-unsaved",
    "applied-sync-failed",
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

test("only Jobs tabs with the setting enabled close, including after settings change", async (t) => {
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
    assert.deepEqual(h.removed, []);
    h.local.values.settings = {};
    h.local.values.autofillEnabled = true;
    h.change("settings");
    await tick();
    assert.deepEqual(h.removed, kind === "manual" ? [] : [7]);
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

test("a live application frame can close its current top tab only once", async (t) => {
  const h = fixture(t);
  h.frameUrl(url + "/apply");
  h.offer({ frame: true });
  h.offer({ frame: true });
  await tick();
  assert.deepEqual(h.removed, [7]);
});

test("cached documents need fresh status after restoration", async (t) => {
  const h = fixture(t);
  const release = h.hold();
  h.offer();
  await tick();
  h.w.dispatchEvent(
    new h.w.PageTransitionEvent("pagehide", { persisted: true }),
  );
  release();
  await tick();
  assert.deepEqual(h.removed, []);
  h.w.dispatchEvent(
    new h.w.PageTransitionEvent("pageshow", { persisted: true }),
  );
  h.offer();
  await tick();
  assert.deepEqual(h.removed, [7]);
});

test("a durable unavailability report closes without waiting for the server, even when only this entry URL is dead", async (t) => {
  for (const state of [
    "pending",
    "ready",
    "expired",
    "restoring",
    "restored",
    "error",
    "reported",
    "removed",
    "already_removed",
    "protected",
    "unmatched",
  ]) {
    const h = fixture(t, "unavailable");
    h.status(state);
    h.offer();
    await tick();
    const accepted = [
      "reported",
      "removed",
      "already_removed",
      "protected",
      "unmatched",
    ].includes(state);
    assert.deepEqual(h.removed, accepted ? [7] : [], state);
  }
  for (const code of ["page_missing", "applications_closed"]) {
    const h = fixture(t, "unavailable");
    h.status("pending");
    h.offer();
    await tick();
    assert.deepEqual(h.removed, []);
    h.status({ state: "pending", event_id: "durable-event", code });
    h.offer();
    await tick();
    assert.deepEqual(h.removed, [7]);
  }
});

test("a durable report arriving during the first check is not lost", async (t) => {
  const h = fixture(t, "unavailable");
  h.status("pending");
  const release = h.hold();
  h.offer();
  await tick();
  h.status({ state: "pending", event_id: "saved" });
  h.offer();
  release();
  await tick();
  assert.deepEqual(h.removed, [7]);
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

test("only a positive local receipt acknowledgement for this page permits immediate closure", async (t) => {
  const control = await readTestModule("src/custom/control-content.js");
  const config = await readTestModule("src/custom/platform-config.js");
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
    h.w.eval(config);
    h.w.eval(control);
    h.w.JobsPageSession.attachStatus((phase, metadata) => {
      if (!metadata?.receiptSaved) return;
      assert.equal(metadata.jobUrl, jobLink);
      h.offer({ phase, jobUrl: metadata.jobUrl });
    });
    h.w.JobsJobMatch = JobsJobMatch;
    h.w.eval(runtimeMessages);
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
    assert.deepEqual(h.removed, kind === "saved" ? [7] : [], kind);
  }
});

test("a Workable receipt survives a same-document URL change on either side of the save", async (t) => {
  const modules = await Promise.all(
    [
      "src/custom/platform-config.js",
      "src/custom/dom-wait.js",
      "src/custom/control-content.js",
      "source/content/shared/dom-controls.js",
      "source/content/adapters/workable.js",
      "source/content/shell.js",
    ].map(readTestModule),
  );
  for (const scenario of [
    "during",
    "after",
    "hidden",
    "form",
    "other",
    "replaced",
    "superseded",
    "weak",
  ]) {
    const start = "https://apply.workable.com/fixture/j/ABC123/apply/";
    const w = new JSDOM("<body></body>", {
      url: start,
      runScripts: "outside-only",
    }).window;
    t.after(() => w.close());
    const listeners = [],
      requests = [];
    const h = panelWorker({
      send: async (_, message) => dispatch(listeners, message, { id: "jobs" }),
    });
    const tab = h.tabs.get(1);
    tab.url = start;
    h.local["jobsApplicationRun:1"] = { state: "", fromJobs: true };
    let acknowledge;
    w.chrome = {
      runtime: {
        id: "jobs",
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (message) => {
          if (message.type === "saveApplication")
            return new Promise((resolve) => {
              acknowledge = resolve;
            });
          if (message.type === "jobs:panel-status")
            return h.call(message, { ...h.page, url: start });
          if (message.type === "jobs:auto-close") requests.push(message.url);
          return {};
        },
      },
      storage: { onChanged: event() },
    };
    w.JobsJobMatch = JobsJobMatch;
    w.JobsControlFields = { create: () => ({}) };
    for (const code of [...modules, runtimeMessages, sources[1]]) w.eval(code);
    w.JobsPageSession.attachStatus(w.statusPresenter({ onInvalidated() {} }));
    await w.JobsPageSession.run(() => w.workableTrackApplication(), {
      jobsAdapterId: "workable",
    });
    w.document.body.innerHTML =
      '<div data-ui="successful-submit">Application sent</div>';
    await tick();
    assert.deepEqual(requests, []);
    const save = () =>
      acknowledge({ data: { receiptSaved: scenario !== "weak" } });
    if (scenario === "after") {
      save();
      await tick();
      assert.deepEqual(requests, [start]);
      requests.length = 0;
    }
    if (scenario === "form") w.document.body.innerHTML = "<form></form>";
    if (scenario === "hidden") w.document.body.firstChild.hidden = true;
    if (scenario === "replaced")
      w.document.body.replaceChildren(
        w.document.body.firstChild.cloneNode(true),
      );
    if (scenario === "superseded")
      w.JobsPageSession.confirmed("confirmed", start.replace("apply/", ""));
    tab.url =
      (scenario === "other" ? start.replace("ABC123", "DEF456") : start) +
      "?success";
    w.history.replaceState({}, "", tab.url);
    w.dispatchEvent(new w.Event("jobs:locationchange"));
    await tick();
    if (scenario !== "after") save();
    await tick();
    const eligible = ["during", "after"].includes(scenario);
    assert.deepEqual(requests, eligible ? [tab.url] : [], scenario);
    if (eligible) assert.equal(w.JobsPageSession.receiptPhase(), "confirmed");
    if (scenario === "after") {
      requests.length = 0;
      w.document.body.innerHTML = "<form></form>";
      tab.url = start;
      h.local["jobsApplicationRun:1"] = { state: "", fromJobs: true };
      w.history.replaceState({}, "", start);
      w.dispatchEvent(new w.Event("jobs:locationchange"));
      await tick();
      assert.deepEqual(requests, [], "back to the form after saving");
    }
  }
});

test("concurrent close requests share one removal and a failed removal can retry", async (t) => {
  const h = fixture(t);
  let calls = 0;
  h.context.chrome.tabs.remove = async () => {
    if (++calls === 1) throw Error("temporary failure");
  };
  h.offer();
  await tick();
  assert.equal(calls, 1);
  await Promise.all(
    [1, 2].map(() => h.context.handleAutoClose(h.messages[0], h.sender)),
  );
  assert.equal(calls, 2);
});

test("a saved panel receipt cannot close an unfinished or replacement run", async (t) => {
  const h = fixture(t);
  h.app.state = "started";
  h.offer();
  await tick();
  h.app.state = "finished";
  h.app.id = "replacement";
  h.w.dispatchEvent(new h.w.Event("focus"));
  await tick();
  assert.deepEqual(h.removed, []);
});
