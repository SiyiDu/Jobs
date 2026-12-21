import { formSource } from "./helpers/fixture.mjs";
import {
  observeControls,
  performControlAction,
  controlTrace,
  controlNote,
} from "../src/custom/control-observations.js";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const source = await formSource(
  ["control-content", "workday-controls", "diagnostics"],
  {
    start: [
      "initializeDiagnostics",
      "initializeAiReview",
      "initializeControlContent",
    ],
    doubles: { diagnostics: [], "control-config": ["JobsControlConfig"] },
  },
);
function harness(
  html = "<label>Summary<input required></label>",
  {
    ats = "ashby",
    url = "https://jobs.ashbyhq.com/example/test/application?token=secret",
  } = {},
) {
  const dom = new JSDOM(
      '<form aria-labelledby="job-application-form">' + html + "</form>",
      { url, runScripts: "outside-only" },
    ),
    w = dom.window,
    listeners = [],
    sent = [];
  w.TextEncoder = TextEncoder;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      id: "test",
      getManifest: () => ({ version: "local.14" }),
      sendMessage: async (msg) => {
        sent.push(msg);
        return msg.type === "jobs:tab-profile"
          ? { data: { id: "ng", profile: { profileName: "Newgrad" } } }
          : msg.type === "jobs:corpus-page"
            ? { data: { ok: true, failureId: "fixture-failure" } }
            : {};
      },
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };

  w.eval(source);
  const options = {
    autofillSettings: { autoSubmit: true, autoClickNextPage: true },
    ctx: { onInvalidated() {} },
    getProfile: async () => ({ profileName: "Newgrad" }),
    setMessage() {},
  };
  let actual;
  async function eL(opts) {
    actual = opts;
    await opts.getProfile();
    opts.setMessage("autofill-complete");
    return 42;
  }
  Object.defineProperty(eL, "name", { value: ats });
  const start = () =>
    w.JobsPageSession.run(eL, { ...options, jobsAdapterId: ats });
  const send = (msg) =>
    new Promise((resolve) => {
      for (const listener of listeners) listener(msg, { id: "test" }, resolve);
    });
  return {
    w,
    doc: w.document,
    sent,
    options,
    actual: () => actual,
    start,
    send,
    close() {
      w.JobsDiagnostics.stop();
      dom.window.close();
    },
  };
}

test("reset evidence survives noise while secrets are excluded", async () => {
  const h = harness(
    '<label>Summary<input></label><label>Password<input type="password"></label>',
  );
  try {
    await h.start();
    const secret = h.doc.querySelector('[type="password"]');
    secret.value = "private-password";
    secret.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    h.w.JobsDiagnostics.note(
      "field_value_lost",
      h.doc.querySelector("input"),
      "observed reset",
    );
    h.w.JobsDiagnostics.note(
      "auto_options_wait",
      h.doc.querySelector("input"),
      "Waiting for options",
    );
    for (let i = 0; i < 70; i++)
      h.w.JobsDiagnostics.note("input", h.doc.querySelector("input"));
    const report = h.w.JobsDiagnostics.recentEvents();
    assert(report.length <= 50);
    assert(report.some((e) => e.type === "auto_options_wait"));
    assert(report.some((e) => e.type === "field_value_lost"));
    assert(
      !JSON.stringify(h.w.JobsDiagnostics.snapshot()).includes(
        "private-password",
      ),
    );
  } finally {
    h.close();
  }
});

test("connection invalidation clears raw diagnostics and pending manual answers", async () => {
  const h = harness();
  try {
    await h.start();
    const saves = [];
    h.w.JobsAnswerMemory.start(h.doc, true, (entries) => saves.push(entries));
    const input = h.doc.querySelector("input");
    input.value = "SYNTHETIC_PRIVATE_ANSWER";
    h.w.JobsDiagnostics.note("manual_input", input, "synthetic");
    h.w.JobsAnswerMemory.remember("Synthetic summary", input, {
      requireReview: true,
    });
    await h.send({ type: "jobs:private-session-invalidated" });
    h.w.JobsAnswerMemory.confirmReview([input]);
    h.w.JobsAnswerMemory.flush();
    assert.equal(saves.length, 0);
    assert.throws(() => h.w.JobsDiagnostics.snapshot(), /No matched ATS/);
    assert.equal(input.value, "SYNTHETIC_PRIVATE_ANSWER");
  } finally {
    h.close();
  }
});

test("a broken control observer cannot skip, repeat or replace a write", async (t) => {
  t.after(() => observeControls(undefined));
  const fail = () => {
    throw Error("observer failed");
  };
  const original = Error("write rejected");
  let writes = 0;
  for (const begin of [fail, () => fail]) {
    observeControls({ note: fail, trace: fail, begin });
    controlNote("fixture", null, "");
    controlTrace(null, {});
    const target = () => null;
    assert.equal(
      performControlAction("text", target, () => ++writes),
      writes,
    );
    assert.throws(
      () =>
        performControlAction("text", target, () => {
          writes++;
          throw original;
        }),
      (error) => error === original,
    );
    const result = Promise.reject(original);
    assert.equal(
      performControlAction("text", target, () => {
        writes++;
        return result;
      }),
      result,
    );
    await assert.rejects(result, (error) => error === original);
  }
  assert.equal(writes, 6);
});
