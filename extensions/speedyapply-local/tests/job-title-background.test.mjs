import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const source = await fixtureSource(["source/job-title-background.js"], {
  doubles: { "sync-requests": ["JobsRequests"] },
});
const url =
  "https://jobs.ashbyhq.com/example/00000000-0000-4000-8000-000000000001/application";
function fixture(options = {}) {
  const sent = [],
    targets = [];
  const context = vm.createContext({
    URL,
    setTimeout,
    clearTimeout,
    chrome: {
      runtime: { id: "jobs" },
      tabs: {
        get: async () => ({ url: options.tabUrl || url }),
        sendMessage: async (id, message, target) => {
          targets.push({ id, message, target });
          if (options.gone) throw Error("Document gone");
          return {
            active: options.active !== false,
            url: options.liveUrl || url,
          };
        },
      },
      storage: {
        session: {
          get: async (key) => {
            assert.equal(key, "jobsTabBinding:7");
            options.afterBinding?.();
            return { [key]: { websiteJobId: "a".repeat(24) } };
          },
        },
      },
    },
    JobsRequests: {
      reportJobTitle: async (url, title, hint, verify) => {
        options.beforeSend?.();
        if (verify) hint = await verify();
        sent.push([url, title, hint]);
        return { ok: true, changed: true };
      },
    },
  });
  vm.runInContext(source, context);
  const sender = {
    id: "jobs",
    tab: { id: 7 },
    documentId: "current-doc",
    frameId: 0,
    url,
  };
  return {
    sent,
    targets,
    sender,
    report: (message = {}, source = sender) =>
      context.reportJobTitle(
        {
          url,
          title: "  Software Engineer  ",
          ...message,
        },
        source,
      ),
  };
}

test("navigation while waiting for the sync queue discards the old title, including iframe documents", async () => {
  for (const frameId of [0, 3]) {
    const options = {
      beforeSend() {
        options.gone = true;
      },
    };
    const h = fixture(options);
    await assert.rejects(h.report({}, { ...h.sender, frameId }), /gone/i);
    assert.equal(h.sent.length, 0);
  }
});
