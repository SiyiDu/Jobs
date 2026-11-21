import test from "node:test";
import assert from "node:assert/strict";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
import { embeddedPosting } from "../src/custom/embedded-posting.js";

initializeJobMatchRules();
initializeJobMatch();
const url = "https://www.comeet.co/jobs/01.ABC/12.DEF/apply";
const sourceUrl = "https://example.com/job?uid=99.AAA&uid=12.DEF";
const sender = {
  tab: { id: 7, url: sourceUrl },
  frameId: 3,
  documentId: "current",
  url,
};
const frames = [
  { frameId: 0, parentFrameId: -1, documentId: "top", url: sourceUrl },
  { frameId: 3, parentFrameId: 0, documentId: "current", url },
  {
    frameId: 4,
    parentFrameId: 0,
    documentId: "social",
    url: url.replace("/apply", "/social"),
  },
];

test("only the current unique embedded posting can attest its listed parent", async (t) => {
  let current = structuredClone(frames);
  const old = globalThis.chrome;
  globalThis.chrome = {
    scripting: {
      executeScript: async ({ target, func }) => {
        assert.deepEqual(target, { tabId: 7, allFrames: true });
        assert.equal(typeof func, "function");
        return current.map(({ frameId, documentId, parentFrameId, url }) => ({
          frameId,
          documentId,
          result: { url, direct: parentFrameId === 0 },
        }));
      },
    },
  };
  t.after(() => {
    globalThis.chrome = old;
  });
  const found = await embeddedPosting(sender);
  assert.equal(found.url, url);
  assert.equal(JobsJobMatch.key(found.sourceUrl), JobsJobMatch.key(sourceUrl));
  assert.equal(await embeddedPosting({ ...sender, documentId: "old" }), null);
  assert.equal(await embeddedPosting({ ...sender, frameId: 0 }), null);
  current[0].url = "https://other.example.com/job?uid=12.DEF";
  assert.equal(await embeddedPosting(sender), null);
  current = structuredClone(frames);
  current[1].parentFrameId = 9;
  assert.equal(await embeddedPosting(sender), null);
  current = [
    ...frames,
    {
      frameId: 5,
      parentFrameId: 0,
      documentId: "other",
      url: url.replace("12.DEF", "99.AAA"),
    },
  ];
  assert.equal(await embeddedPosting(sender), null);
});

test("a Greenhouse application identifies its employer's redirected posting without exposing frame parameters", async (t) => {
  const parent = "https://example.com/careers/jobs/1234567";
  const form =
    "https://job-boards.greenhouse.io/embed/job_app?for=example&token=1234567&validityToken=private";
  const request = {
    tab: { id: 9, url: parent },
    frameId: 3,
    documentId: "form",
    url: form,
  };
  const top = { frameId: 0, result: { url: parent } };
  const current = {
    frameId: 3,
    documentId: "form",
    result: { url: form, direct: true },
  };
  let tree = [top, current];
  const old = globalThis.chrome;
  globalThis.chrome = { scripting: { executeScript: async () => tree } };
  t.after(() => (globalThis.chrome = old));

  assert.deepEqual(await embeddedPosting(request), {
    profileUrl: parent + "?gh_jid=1234567",
  });
  assert.equal(await embeddedPosting({ ...request, documentId: "old" }), null);
  for (const url of [
    "https://example.com/careers/jobs/9999999",
    "https://example.com/careers/jobs/1234567?gh_jid=9999999",
    "https://example.com/careers/all-jobs",
  ]) {
    tree = [{ ...top, result: { url } }, current];
    assert.equal(
      await embeddedPosting({ ...request, tab: { ...request.tab, url } }),
      null,
    );
  }
  tree = [
    top,
    current,
    {
      frameId: 4,
      result: { url: form.replace("1234567", "9999999"), direct: true },
    },
  ];
  assert.equal(await embeddedPosting(request), null);
});
