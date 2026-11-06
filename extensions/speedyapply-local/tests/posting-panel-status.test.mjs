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
    text: "等待申请表单出现",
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
