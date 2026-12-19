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

test("saved receipt replay after worker loss releases the queue once and stays bound to the finished run", async () => {
  const sent = [];
  const h = panelWorker({
    send: async (id, message) => sent.push({ id, ...message }),
  });
  const url = "https://fixture.applytojob.com/apply/confirm/AbC12345";
  const host = new URL(url).host;
  h.tabs.get(1).url = url;
  const sender = { ...h.page, url };
  const key = "jobsApplicationRun:1";
  const status = "jobsPanel:1:status";
  h.local[key] = {
    state: "started",
    fromJobs: true,
    host,
    company: JSON.stringify([host, "company", host]),
    id: "first",
    job: JSON.stringify([host, "path", "/apply/AbC12345/Engineer"]),
  };
  h.local.jobsCompanyApplicationsV1 = {
    sequence: 2,
    owners: { fixture: "first" },
    finished: {},
    rows: {
      1: { scope: "fixture", app: "first", order: 1, seq: 1 },
      2: { scope: "fixture", app: "second", order: 2, seq: 2 },
    },
  };
  const receipt = {
    type: "jobs:panel-status",
    id: "receipt",
    text: "Received",
    phase: "confirmed",
    documentUrl: url,
    submissionUrl: url,
    receiptSaved: true,
  };
  await h.call({ ...receipt, receiptSaved: false }, sender);
  assert.equal(h.local[key].state, "started");
  assert.equal(h.storage[status].closeReason, "");
  const save = h.chrome.storage.local.set;
  h.chrome.storage.local.set = async (data) => {
    if (data.jobsCompanyApplicationsV1) throw Error("interrupted");
    await save(data);
  };
  assert.equal((await h.call(receipt, sender)).error, "interrupted");
  assert.equal(h.local[key].state, "finished");
  assert.equal(h.storage[status].closeReason, "");
  h.chrome.storage.local.set = save;
  h.restart();
  await Promise.all([h.call(receipt, sender), h.call(receipt, sender)]);
  assert.equal(h.storage[status].applicationId, "first");
  assert.equal(h.storage[status].closeReason, "submitted");
  assert.equal(h.local.jobsCompanyApplicationsV1.owners.fixture, "second");
  assert.equal(
    sent.filter((m) => m.id === 2 && m.state === "started").length,
    1,
  );
  h.local[key] = { ...h.local[key], id: "replacement", state: "started" };
  for (let i = 0; i < 2; i++) {
    await h.call(receipt, sender);
    assert.equal(h.storage[status].closeReason, "");
    assert.equal(h.local[key].state, "started");
  }
});
