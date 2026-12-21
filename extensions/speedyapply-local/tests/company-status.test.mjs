import test from "node:test";
import assert from "node:assert/strict";
import { panelWorker } from "./helpers/panel-worker.mjs";

test("the current document's receipt releases the next application; submitting and manual attention retain it", async () => {
  const sent = [];
  const h = panelWorker({
    send: async (id, message) => sent.push({ id, ...message }),
  });
  const url =
    "https://fixture.wd5.myworkdayjobs.com/en-US/jobs/job/Remote/Engineer_R1/apply";
  h.tabs.get(1).url = url;
  h.local["jobsApplicationRun:1"] = {
    state: "started",
    company: "workday:fixture",
    queueScope: "workday:fixture",
    host: "fixture.wd5.myworkdayjobs.com",
    id: "first",
    job: JSON.stringify(["fixture.wd5.myworkdayjobs.com", "workday", "R1"]),
  };
  h.local.jobsCompanyApplicationsV1 = {
    sequence: 2,
    owners: { "workday:fixture": "first" },
    finished: {},
    rows: {
      1: { scope: "workday:fixture", app: "first", order: 1, seq: 1 },
      2: { scope: "workday:fixture", app: "second", order: 2, seq: 2 },
    },
  };
  const sender = { ...h.page, url };
  for (const phase of [
    "submitting",
    "complete-required",
    "own-credentials",
    "sign-in-attempted",
    "paused",
  ]) {
    const result = await h.call(
      {
        type: "jobs:panel-status",
        id: "status",
        text: "Fixture",
        phase,
        documentUrl: url,
        run: "started",
      },
      sender,
    );
    assert.equal(result?.error, undefined);
    assert.equal(
      h.local.jobsCompanyApplicationsV1.owners["workday:fixture"],
      "first",
    );
  }
  const result = await h.call(
    {
      type: "jobs:panel-status",
      id: "status",
      text: "Fixture receipt",
      phase: "confirmed",
      submissionUrl: url,
      receiptSaved: true,
      documentUrl: url,
      run: "started",
    },
    sender,
  );
  assert.equal(result?.error, undefined);
  assert.equal(h.local["jobsApplicationRun:1"].state, "finished");
  assert.equal(
    h.local.jobsCompanyApplicationsV1.owners["workday:fixture"],
    "second",
  );
  assert(
    sent.some((message) => message.id === 2 && message.state === "started"),
  );
});
