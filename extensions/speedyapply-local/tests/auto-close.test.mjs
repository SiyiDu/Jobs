import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";

initializeJobMatchRules();
initializeJobMatch();
const sources = await Promise.all(
  ["auto-close-background.js", "auto-close-view.js", "auto-close.js"].map(
    (name) =>
      readModule(new URL("../src/custom/" + name, import.meta.url), "utf8"),
  ),
);
const runtimeMessages = await readModule(
  new URL("../source/content/shared/runtime-messages.js", import.meta.url),
  "utf8",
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
    status = "removed",
    evidence = true,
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
      availabilityStatus: async () => ({ state: status }),
    },
  });
  vm.runInContext(sources[0], context);
  function mount() {
    w?.close();
    w = new JSDOM("<main>Application</main>", {
      url: tab.url,
      runScripts: "outside-only",
    }).window;
    timers = new Map();
    listeners = [];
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
          removeListener() {},
        },
      },
    };
    w.eval(sources[1]);
    w.eval(sources[2]);
  }
  mount();
  t.after(() => {
    w.dispatchEvent(new w.Event("unload"));
    w.close();
  });
  const offer = () => w.JobsAutoClose.offer(reason, () => evidence);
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
    removed,
    checks,
    offer,
    notice,
    evidence: (v) => {
      evidence = v;
    },
    verified: (v) => {
      verified = v;
    },
    status: (v) => {
      status = v;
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
  assert.match(h.notice().textContent, /投递成功，记录已保存/);
  assert.match(h.notice().textContent, /5 秒后关闭/);
  await h.advance(4999);
  assert.deepEqual(h.removed, []);
  await h.advance(1);
  assert.deepEqual(h.removed, [7]);
  assert(h.checks.some((item) => item.documentId === "document-1"));
  assert(h.checks.some((item) => Array.isArray(item) && item[2]?.fresh));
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

test("navigation to another posting and same-URL receipt disappearance retain the tab", async (t) => {
  for (const kind of [
    "navigation",
    "evidence",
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
    if (kind === "evidence") h.evidence(false);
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

test("only acknowledged terminal records close; undo cancels a pending close", async (t) => {
  for (const status of [
    "pending",
    "ready",
    "unmatched",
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
    const accepted = ["removed", "already_removed", "protected"].includes(
      status,
    );
    assert.equal(!!h.notice(), accepted, status);
    await h.advance(5000);
    assert.deepEqual(h.removed, accepted ? [7] : [], status);
  }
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

test("adapter receipts use the common saved-record path and original posting, while attempts never offer closure", async (t) => {
  const h = fixture(t);
  const saved = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) =>
    msg.type === "saveApplication" ? { ok: true } : saved(msg);
  h.w.JobsPageSession = { confirmed() {}, attempted() {} };
  h.w.JobsJobMatch = JobsJobMatch;
  let visible = true;
  h.w.JobsPlatformConfig = {
    detect: () => ({ id: "fixture" }),
    confirmation: () => visible,
  };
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
  visible = false;
  await h.advance(5000);
  assert.deepEqual(h.removed, []);
});

test("the common receipt path uses an adapter's live proof when there is no generic selector", async (t) => {
  const h = fixture(t);
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) =>
    msg.type === "saveApplication" ? { ok: true } : send(msg);
  h.w.JobsPageSession = { confirmed() {} };
  h.w.JobsJobMatch = JobsJobMatch;
  h.w.JobsPlatformConfig = {
    detect: () => ({ id: "fixture" }),
    confirmation: () => null,
  };
  h.w.eval(runtimeMessages);
  await h.w.jobsSaveApplicationRecord(
    { jobsSyncProof: "ats_confirmation", jobLink: url },
    () => true,
  );
  await tick();
  assert.match(h.notice().textContent, /5 秒后关闭/);
  await h.advance(5000);
  assert.deepEqual(h.removed, [7]);
});
