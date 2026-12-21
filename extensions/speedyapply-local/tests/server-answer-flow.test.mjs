import { formSource } from "./helpers/fixture.mjs";
import { JSDOM } from "jsdom";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const pageSource = await formSource(
  ["control-config", "diagnostics", "control-content"],
  {
    start: [
      "initializeDiagnostics",
      "initializeAiReview",
      "initializeControlContent",
    ],
    doubles: { diagnostics: [], "control-config": ["JobsControlConfig"] },
  },
);

const service = fileURLToPath(
  new URL("../../../services/jobs-radar/", import.meta.url),
);
const python =
  process.env.JOBS_TEST_PYTHON ||
  service +
    (process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python");

function checkSnapshot(snapshot) {
  const run = spawnSync(
    python,
    [
      "-c",
      'import json,sys; from jobs_radar.browser_control import page; s=json.load(sys.stdin); page(s,s["observedAt"])',
    ],
    {
      cwd: service,
      input: JSON.stringify({ ...snapshot, tabId: 1, frameId: 0 }),
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0, run.stderr || String(run.error));
}

function page(html, url = "https://jobs.ashbyhq.com/example/test/application") {
  const dom = new JSDOM(html, {
      url,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    }),
    w = dom.window,
    listeners = [],
    events = {},
    saved = [];
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      id: "audit",
      getManifest: () => ({ version: "local.15" }),
      sendMessage: async () => ({
        data: { id: "ng", profile: { profileName: "Newgrad" } },
      }),
      onMessage: { addListener: (f) => listeners.push(f) },
    },
  };
  const add = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, fn, ...args) => {
    events[type] = fn;
    return add(type, fn, ...args);
  };
  w.eval(pageSource);
  w.JobsOperator?.update({ mode: "person", epoch: "fixture", since: 1 });
  const invoke = (m) =>
    new Promise((resolve) =>
      listeners.forEach((f) => f(m, { id: "audit" }, resolve)),
    );
  async function activate(name = "ashby") {
    const run = async (options) => {
      await options.getProfile();
      options.setMessage("autofill-complete");
    };
    Object.defineProperty(run, "name", { value: name });
    await w.JobsPageSession.run(run, {
      jobsAdapterId: name,
      getProfile: async () => ({ profileName: "Newgrad" }),
      setMessage() {},
      autofillSettings: {},
      ctx: { onInvalidated() {} },
    });
  }
  return {
    w,
    doc: w.document,
    events,
    saved,
    activate,
    invoke,
    close() {
      w.JobsDiagnostics.stop();
      dom.window.close();
    },
  };
}
test("actual emitted file snapshot passes the actual Python server contract", async () => {
  const h = page(
    '<form aria-labelledby="job-application-form"><label>Resume<input type="file"></label><label>Motivation<textarea></textarea></label></form>',
  );
  try {
    await h.activate();
    const snapshot = (await h.invoke({ type: "jobs:control-inspect" })).data;
    assert(
      !Object.hasOwn(
        snapshot.fields.find((f) => f.type === "file"),
        "value",
      ),
    );
    checkSnapshot(snapshot);
  } finally {
    h.close();
  }
});
