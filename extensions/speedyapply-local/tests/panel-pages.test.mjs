import test from "node:test";
import assert from "node:assert/strict";
import { popupPage, until } from "./helpers/popup-page.mjs";

const page = (tabId, phase) => ({
  tabId,
  windowId: 5,
  index: tabId,
  title: "Role " + tabId,
  status: { phase },
});

test("the sidebar folds all background pages and promotes newly actionable tabs without a six-page limit", async (t) => {
  const current = page(12, "ready-submit");
  let tabs = Array.from({ length: 9 }, (_, i) => page(i, "ai-thinking"));
  const report = Promise.withResolvers();
  const h = popupPage(async ({ type }) => {
    if (type === "jobs:panel-read") return report.promise;
    if (type === "jobs:console-read")
      return { data: { tabs: [current, ...tabs] } };
    return {};
  });
  t.after(h.close);
  const { document, chrome } = h.w;
  const refresh = () =>
    chrome.runtime.onMessage.emit(
      { type: "jobs:panel-changed", tabId: 1 },
      { id: chrome.runtime.id },
    );
  const rows = () => [...document.querySelectorAll(".panel-page")];
  const toggle = () => document.querySelector(".panel-pages [aria-expanded]");
  await until(() => document.querySelector(".panel-pages"));
  assert.equal(rows().length, 0);
  assert.match(toggle().textContent, /处理中.*9/);
  report.resolve({ status: current.status });
  toggle().click();
  await until(() => rows().length === 9);
  assert.equal(toggle().getAttribute("aria-expanded"), "true");
  const focused = [];
  chrome.windows = { update: async (id) => focused.push(id) };
  chrome.tabs.update = async (id) => focused.push(id);
  rows()[8].click();
  await until(() => focused.length === 2);
  assert.deepEqual(focused, [5, 8]);
  toggle().click();
  await until(() => rows().length === 0);

  tabs = [
    page(0, "in-progress"),
    { ...page(1, "ai-thinking"), reviewPending: true },
    page(2, "site-error"),
    page(3, "human-verification"),
    ...[4, 5, 6, 7].map((id) => page(id, "ready-next")),
    page(8, "confirmed"),
    page(9, "company-queued"),
  ];
  refresh();
  await until(() => rows().length === 7);
  assert.deepEqual(
    rows().map((row) => row.title),
    ["Role 1", "Role 2", "Role 3", "Role 4", "Role 5", "Role 6", "Role 7"],
  );
  assert.equal(
    document.querySelectorAll('.panel-pages [aria-expanded="false"]').length,
    3,
  );
  tabs = [page(1, "ai-filling")];
  refresh();
  await until(
    () => rows().length === 0 && toggle()?.textContent.includes("处理中"),
  );
  tabs = [];
  refresh();
  await until(() => !document.querySelector(".panel-pages"));
  assert.deepEqual(h.errors, []);
});
