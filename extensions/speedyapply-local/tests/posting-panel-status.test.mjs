import test from "node:test";
import assert from "node:assert/strict";
import { panelWorker } from "./helpers/panel-worker.mjs";

test("a late listing iframe cannot overwrite the parent posting's terminal status", async () => {
  const h = panelWorker();
  const top = { ...h.page, url: h.tabs.get(1).url };
  const child = {
    ...top,
    frameId: 2,
    documentId: "listing-doc",
    url: "https://job-boards.greenhouse.io/example",
  };
  const terminal = {
    type: "jobs:panel-status",
    id: "terminal",
    text: "原岗位已失效",
    phase: "job-unavailable",
  };
  const idle = {
    type: "jobs:panel-status",
    id: "listing",
    text: "等待申请表出现",
    phase: "idle",
  };
  await Promise.all([h.call(terminal, top), h.call(idle, child)]);
  assert.equal(h.storage["jobsPanel:1:status"].phase, "job-unavailable");
  h.restart();
  await h.call(idle, child);
  assert.equal(h.storage["jobsPanel:1:status"].phase, "job-unavailable");
  await h.call({ ...terminal, text: "岗位已恢复，不会再次自动移除" }, top);
  assert.match(h.storage["jobsPanel:1:status"].text, /岗位已恢复/);
  h.tabs.get(1).url = "https://example.test/new-job";
  await h.call(idle, { ...top, url: h.tabs.get(1).url, documentId: "new-doc" });
  assert.equal(h.storage["jobsPanel:1:status"].phase, "idle");
});

test("the shared panel status routes both terminal outcomes to the current top page", async () => {
  const reports = [];
  const h = panelWorker({
    send: async (_tab, message, target) => {
      if (message.type === "jobs:page-status") {
        assert.equal(target.frameId, 0);
        reports.push(message.data.close);
      }
    },
  });
  h.local["jobsApplicationRun:1"] = { state: "", fromJobs: true };
  const url = h.tabs.get(1).url;
  const top = { ...h.page, url };
  const base = {
    type: "jobs:panel-status",
    id: "status",
    text: "Status",
    submissionUrl: url,
    receiptSaved: true,
  };
  for (const phase of ["confirmed", "already-applied"]) {
    await h.call({ ...base, phase, receiptSaved: false }, top);
    assert.equal(reports.at(-1).reason, "");
  }
  for (const [phase, availabilityState, reason] of [
    ["submitting", undefined, ""],
    ["confirmed", undefined, "submitted"],
    ["previously-confirmed", undefined, "submitted"],
    ["already-applied", undefined, "submitted"],
    ["receipt-unsaved", undefined, ""],
    ["job-unavailable", "pending", "unavailable"],
    ["job-unavailable", "removed", "unavailable"],
    ["job-unavailable", "restoring", ""],
  ]) {
    await h.call({ ...base, phase, availabilityState }, top);
    const report = reports.at(-1);
    assert.equal(report.reason, reason, phase);
    assert.equal(report.url, url);
    assert.equal(report.documentId, top.documentId);
    assert.equal(h.storage["jobsPanel:1:status"].closeReason, reason);
  }
  await h.call(
    { ...base, phase: "already-applied", submissionUrl: url + "/earlier" },
    top,
  );
  assert.equal(reports.at(-1).reason, "");
});
