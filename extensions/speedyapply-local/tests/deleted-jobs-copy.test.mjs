import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

// The website keeps deleted jobs under 「已删除」 with no time limit; only the
// extension's own undo is limited to its 24-hour window.
const read = (path) => fs.readFile(new URL(path, import.meta.url), "utf8");
const sources = await Promise.all(
  [
    "../src/custom/popup-job.js",
    "../src/custom/status-catalog.js",
    "../src/custom/popup.jsx",
    "../src/custom/job-availability.js",
  ].map(read),
);

test("deleted-job copy names the website's 已删除 and limits only the undo here", async () => {
  for (const source of sources) assert(!source.includes("回收站"));
  const [popupJob] = sources;
  assert.match(popupJob, /24 小时内可在这里撤销，之后可在网站「已删除」中恢复/);
  assert.match(
    popupJob,
    /restore_expired: "撤销期限已过，可到网站「已删除」恢复"/,
  );
  assert.match(popupJob, /already_removed: "该岗位已在网站「已删除」中"/);
  const { availabilityView } = await import("../src/custom/status-catalog.js");
  assert.equal(availabilityView().canRestore, false);
  assert.doesNotMatch(availabilityView().message, /已删除|撤销|同步/);
});
