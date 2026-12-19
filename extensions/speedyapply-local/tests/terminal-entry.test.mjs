import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { readModule } from "./helpers/module-source.mjs";

const sources = await Promise.all(
  [
    "src/custom/availability-rules.js",
    "src/custom/job-availability.js",
    "source/content/shell.js",
  ].map((file) => readModule(new URL("../" + file, import.meta.url), "utf8")),
);
const url = "https://example.wd5.myworkdayjobs.com/en-US/jobs/job/City/Role_R1";
const terminal = "<h2>The page you are looking for doesn't exist.</h2>";
const apply = '<a data-automation-id="adventureButton">Apply</a>';
const entry = {
  page: /\/job\//,
  steps: ['a[data-automation-id="adventureButton"]'],
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

async function fixture(t, html, respond = () => ({ state: "pending" })) {
  const p = await adapterPage(t, { url, html });
  const { w } = p;
  const sent = [],
    listeners = new Set();
  let now = 0,
    clicks = 0,
    restarts = 0;
  w.Date.now = () => now;
  w.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 30 }];
  w.JobsReviewPresenter = undefined;
  w.chrome.runtime.onMessage = {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
  };
  w.chrome.runtime.sendMessage = async (message) => {
    sent.push(message);
    if (message.type === "jobs:panel-status") return {};
    if (message.type === "jobs:application-run") return { data: { ok: true } };
    return respond(message);
  };
  w.document.addEventListener("click", (event) => {
    event.preventDefault();
    clicks++;
  });
  for (const source of sources) w.eval(source);
  const present = w.statusPresenter({ onInvalidated() {} });
  present.run("started", async () =>
    assert.fail("terminal pages cannot restart"),
  );
  w.JobsAvailability.attach(present.availability);
  return {
    ...p,
    present,
    sent,
    counts: () => ({
      clicks,
      restarts,
      claims: sent.filter((m) => m.type === "jobs:application-run").length,
    }),
    status: () => sent.filter((m) => m.type === "jobs:panel-status").at(-1),
    open: () =>
      w.jobsOpenApplication(entry, {
        ctx: { isInvalid: false },
        setMessage: present,
        restart: () => {
          restarts++;
        },
      }),
    stable: async () => {
      w.JobsAvailability.attach(present.availability);
      now += 1600;
      w.JobsAvailability.attach(present.availability);
      await tick();
    },
    message: (message) =>
      new Promise((resolve) => {
        let handled = false;
        for (const listener of listeners)
          handled =
            listener(message, { id: w.chrome.runtime.id }, resolve) || handled;
        if (!handled) resolve();
      }),
  };
}

test("an already unavailable posting never claims or clicks Apply, even while sync is pending", async (t) => {
  const sync = deferred();
  const p = await fixture(t, terminal + apply, () => sync.promise);
  await p.open();
  assert.deepEqual(p.counts(), { clicks: 0, restarts: 0, claims: 0 });
  await p.stable();
  assert.match(p.status().text, /岗位已失效/);
  assert.equal(p.status().phase, "job-unavailable");
  assert.equal(p.status().run, "");
  for (const phase of [
    "entry-unavailable",
    "entry-opened",
    "preparing",
    "idle",
    "plugin-error",
    "previously-confirmed",
  ]) {
    await p.present(phase);
    assert.match(p.status().text, /岗位已失效/);
    assert.equal(p.status().canFill, false);
    assert.equal(p.status().canRetrySignIn, false);
  }
  await p.message({ type: "jobs:status-refresh" });
  assert.equal(p.status().phase, "job-unavailable");
  const action = await p.message({
    type: "jobs:status-command",
    id: p.status().id,
    action: "start",
  });
  assert(action.error);
  sync.reject(Error("offline"));
  await tick();
  await p.present("entry-unavailable");
  assert.match(p.status().text, /岗位已失效/);
});

test("an unavailable notice arriving during the Apply wait stops it before a late control can be clicked", async (t) => {
  const p = await fixture(t, "<p>Loading</p>");
  const opening = p.open();
  p.doc.body.innerHTML = terminal + apply;
  await opening;
  await p.stable();
  assert.deepEqual(p.counts(), { clicks: 0, restarts: 0, claims: 0 });
  assert.match(p.status().text, /岗位已失效/);
  assert(!p.sent.some((m) => m.phase === "entry-unavailable"));
});

test("a terminal page cancels an in-flight entry claim even if its notice is later removed", async (t) => {
  const p = await fixture(t, apply);
  const claim = deferred();
  const send = p.w.chrome.runtime.sendMessage;
  p.w.chrome.runtime.sendMessage = async (m) => {
    if (m.type !== "jobs:application-run") return send(m);
    p.sent.push(m);
    return claim.promise;
  };
  const opening = p.open();
  await tick();
  assert.equal(p.counts().claims, 1);
  p.doc.body.insertAdjacentHTML("afterbegin", terminal);
  await p.stable();
  p.doc.querySelector("h2").remove();
  claim.resolve({ data: { ok: true } });
  await opening;
  assert.deepEqual(p.counts(), { clicks: 0, restarts: 0, claims: 1 });
  assert.match(p.status().text, /岗位已失效/);
});

test("restore and dismiss remain explicit actions; neither restarts Apply on the dead page", async (t) => {
  const p = await fixture(t, terminal + apply, (m) => ({
    state: m.type === "jobs:availability-restore" ? "restored" : "removed",
    event_id: "fixture",
    expires_at: 86400,
  }));
  await p.stable();
  assert.equal(p.status().canRestore, false);
  const act = (action) =>
    p.message({ type: "jobs:status-command", id: p.status().id, action });
  assert((await act("restore")).error);
  await p.present("entry-unavailable");
  assert.match(p.status().text, /岗位已失效/);
  await act("dismiss");
  await tick();
  assert.equal(p.status().phase, "idle");
  await p.open();
  assert.deepEqual(p.counts(), { clicks: 0, restarts: 0, claims: 0 });
});

test("refreshing terminal status reconciles the saved receipt instead of repeating cached pending text", async (t) => {
  const p = await fixture(t, terminal + apply, (m) => ({
    state: m.type === "jobs:availability-status" ? "removed" : "pending",
    event_id: "fixture",
    expires_at: 86400,
  }));
  await p.stable();
  assert.match(p.status().text, /岗位已失效/);
  await p.message({ type: "jobs:status-refresh" });
  await tick();
  assert.match(p.status().text, /岗位已失效/);
  assert.equal(p.status().canRestore, false);
  assert.equal(
    p.sent.filter((m) => m.type === "jobs:availability-observe").length,
    1,
  );
  assert.equal(p.counts().clicks, 0);
});

test("navigation releases the old terminal status and rejects a delayed sync result for it", async (t) => {
  const sync = deferred();
  const p = await fixture(t, terminal, () => sync.promise);
  await p.stable();
  p.w.history.pushState({}, "", url.replace("Role_R1", "Other_R2"));
  p.doc.body.innerHTML = apply;
  p.w.dispatchEvent(new p.w.Event("jobs:locationchange"));
  await tick();
  assert.equal(p.status().phase, "preparing");
  p.w.JobsAvailability.attach(p.present.availability);
  sync.resolve({ state: "removed", event_id: "old", expires_at: 86400 });
  await tick();
  await p.message({
    type: "jobs:availability-result",
    url,
    data: { state: "removed" },
  });
  assert.equal(p.status().phase, "preparing");
  await withFixtureClock(p.w, p.open);
  await tick();
  assert.deepEqual(p.counts(), { clicks: 1, restarts: 0, claims: 1 });
  assert.equal(p.status().phase, "entry-opened");
});

test("hidden terminal text does not stop an available posting's Apply", async (t) => {
  const p = await fixture(t, terminal.replace("<h2>", "<h2 hidden>") + apply);
  await withFixtureClock(p.w, p.open);
  await tick();
  assert.deepEqual(p.counts(), { clicks: 1, restarts: 0, claims: 1 });
  assert.equal(p.status().phase, "entry-opened");
  assert(!p.sent.some((m) => m.type === "jobs:availability-observe"));
});
