import { formSource, fixtureSource } from "./helpers/fixture.mjs";
import { withQuestionTypes } from "./helpers/question-types.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";

const source = await formSource(
  ["control-content", "diagnostics", "source/content/shared/dom-controls.js"],
  {
    start: [
      "initializeDiagnostics",
      "initializeAiReview",
      "initializeControlContent",
    ],
    doubles: { diagnostics: [], "control-config": ["JobsControlConfig"] },
  },
);
const history = await fixtureSource(["event-log-background"], {
  start: ["initializeEventLogBackground"],
});
function harness(
  html,
  url = "https://jobs.ashbyhq.com/example/job/application",
) {
  const dom = new JSDOM(
      '<form aria-labelledby="job-application-form">' + html + "</form>",
      {
        url,
        runScripts: "outside-only",
      },
    ),
    w = dom.window;
  w.TextEncoder = TextEncoder;
  w.JobsControlConfig = { enabled: false, observe: true };
  w.chrome = {
    runtime: {
      id: "test",
      getManifest: () => ({ version: "test" }),
      sendMessage: withQuestionTypes(async (message) =>
        message.type === "jobs:tab-profile"
          ? { data: { id: "ng", profile: { profileName: "Newgrad" } } }
          : {},
      ),
      onMessage: { addListener() {} },
    },
  };
  w.eval(source);
  const options = {
    autofillSettings: {},
    ctx: { onInvalidated() {} },
    getProfile: async () => ({ profileName: "Newgrad" }),
    setMessage() {},
  };
  async function eL(opts) {
    await opts.getProfile();
    return true;
  }
  Object.defineProperty(eL, "name", { value: "ashby" });
  return {
    w,
    doc: w.document,
    reader: () =>
      w.JobsControlFields.create(
        w.document,
        () => w.document.querySelector("form"),
        { write: true },
      ),
    start: () =>
      w.JobsPageSession.run(eL, { ...options, jobsAdapterId: "ashby" }),
    close() {
      w.JobsDiagnostics.stop();
      dom.window.close();
    },
  };
}

test("typed answers: Ashby and Greenhouse pages keep their own history; fill records mask contact data only", async () => {
  const ashby =
    "https://jobs.ashbyhq.com/g2/64dcc04a-a0e7-493b-b899-dd4c56e561fd/application";
  const h = harness(
    '<label>Email<input type="email" id="email"></label><label>Start date<input id="start"></label>',
    ashby,
  );
  try {
    await h.start();
    const report = h.w.JobsDiagnostics.snapshot();
    assert.equal(
      report.pageUrl,
      ashby,
      "the job path is kept, the URL stays valid",
    );
    const reader = h.reader(),
      rows = reader.scan();
    await reader.apply(rows[0], "person@example.com", () => true, {
      source: "rule:profile",
    });
    await reader.apply(rows[1], "2027-05-17", () => true, {
      source: "rule:profile",
    });
    const fields = h.w.JobsDiagnostics.snapshot().fields;
    const email = fields.find((field) => field.question === "Email"),
      start = fields.find((field) => field.question === "Start date");
    assert(!JSON.stringify(email).includes("person@example.com"));
    assert.match(email.traces.at(-1).answer, /\[email\]/);
    assert.equal(start.value, "2027-05-17");
    assert.equal(start.traces.at(-1).answer, "2027-05-17");
    // Retained history: this posting's own entry, with ordered decision/write times.
    const local = {},
      session = {};
    const c = vm.createContext({
      URL,
      TextEncoder,
      console,
      crypto: webcrypto,
      chrome: {
        storage: {
          session: {
            get: async () => structuredClone(session),
            set: async (data) => Object.assign(session, structuredClone(data)),
          },
          local: {
            get: async () => structuredClone(local),
            set: async (data) => Object.assign(local, structuredClone(data)),
          },
        },
      },
    });
    vm.runInContext(history, c);
    await c.JobsEventLog.capture(h.w.JobsDiagnostics.snapshot());
    const entry = (await c.JobsEventLog.pending(300000)).items[0];
    assert.equal(entry.url, ashby);
    const kept = entry.events
      .filter((event) => event.type === "field_observed")
      .map((event) => event.field)
      .find((field) => field.question === "Start date");
    assert.equal(kept.trace.source, "rule:profile");
    assert(Number.isInteger(kept.trace.at));
  } finally {
    h.close();
  }
  const greenhouse = harness(
    "<label>Name<input></label>",
    "https://job-boards.greenhouse.io/singlestore/jobs/8220863",
  );
  try {
    await greenhouse.start();
    assert.equal(
      greenhouse.w.JobsDiagnostics.snapshot().pageUrl,
      "https://job-boards.greenhouse.io/singlestore/jobs/8220863",
    );
  } finally {
    greenhouse.close();
  }
});
