import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";

const source = await fixtureSource(
  [
    "source/content/shared/application-steps.js",
    "job-availability",
    "source/content/shell.js",
  ],
  {
    start: ["initializeJobAvailability"],
    doubles: {
      "review-presenter": ["JobsReviewPresenter"],
      "source/content/routing.js": ["jobsAdapterRoutes", "jobsRunAdapter"],
    },
  },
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
  let clicks = 0,
    restarts = 0;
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
  w.eval(source);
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
  await tick();
  p.doc.querySelector("h2").remove();
  claim.resolve({ data: { ok: true } });
  await opening;
  assert.deepEqual(p.counts(), { clicks: 0, restarts: 0, claims: 1 });
  assert.match(p.status().text, /岗位已失效/);
});

test("navigation releases the old terminal status and rejects a delayed sync result for it", async (t) => {
  const sync = deferred();
  const p = await fixture(t, terminal, () => sync.promise);
  await tick();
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

test("unrecognized Jobs destinations require a complete error page and use the shared receipt", async (t) => {
  const html =
    "<main><h1>Not found</h1><p>The page you are looking for does not exist.</p></main>";
  for (const [path, extra, fromJobs, expected, wrapper] of [
    ["/en/jobs/12345/", "", true, true],
    ["/jobs/123", "", true, false, '<section aria-hidden="true">'],
    [
      "/jobs/123",
      '<div role="dialog">We use cookies. <button>Essential Only</button></div>',
      true,
      true,
      '<section aria-hidden="true">',
    ],
    [
      "/jobs/123",
      '<div role="dialog">We use cookies</div>',
      true,
      false,
      '<section hidden aria-hidden="true">',
    ],
    ["/careers/role-123", "", false, false],
    ["/jobs/login", "", true, false],
    ["/jobs/123", "<form><input></form>", true, false],
    ["/jobs/123", "<button>Apply now</button>", true, false],
    [
      "/jobs/123",
      '<script type=\'application/ld+json\'>{"@type":"JobPosting"}</script>',
      true,
      false,
    ],
  ]) {
    const { w } = await adapterPage(t, {
      url: "https://careers.example.test" + path,
      html: (wrapper ? wrapper + html + "</section>" : html) + extra,
    });
    w.HTMLElement.prototype.getClientRects = () => [{ width: 300, height: 40 }];
    w.jobsAdapterRoutes = [];
    w.chrome.runtime.onMessage = { addListener() {}, removeListener() {} };
    const sent = [];
    w.chrome.runtime.sendMessage = async (m) => {
      sent.push(m);
      return m.type === "jobs:application-run"
        ? { data: { fromJobs, state: "" } }
        : {};
    };
    w.eval(source);
    await w.startPage({ onInvalidated() {} });
    await tick();
    const reports = sent.filter((m) => m.type === "jobs:availability-observe");
    assert.equal(reports.length, Number(expected), path + extra);
    if (expected) {
      assert.equal(reports[0].code, "page_missing");
      assert.equal(
        reports[0].quote,
        "The page you are looking for does not exist.",
      );
    }
    assert.equal(
      sent.some((m) => m.phase === "job-unavailable"),
      expected,
    );
    assert.equal(w.JobsAvailability.unavailable(), expected);
  }
});
