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
