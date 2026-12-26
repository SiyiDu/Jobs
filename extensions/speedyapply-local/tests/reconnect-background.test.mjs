import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { careerPostingHint } from "../source/configuration.js";
const source = await fixtureSource(["reconnect-background"]);
function harness({
  disabled = false,
  extraTabs = [],
  frames = [
    { frameId: 0, result: true },
    { frameId: 7, result: false },
  ],
} = {}) {
  const calls = [],
    reads = [],
    event = { addListener() {} };
  const chrome = {
    runtime: {
      onInstalled: event,
      onStartup: event,
      getManifest: () => ({
        content_scripts: [
          {
            js: ["startup/load-content.js"],
            matches: ["https://*.example.test/*"],
            all_frames: true,
          },
        ],
      }),
    },
    alarms: { onAlarm: event },
    storage: {
      local: {
        get: async (keys) => {
          reads.push(keys);
          const data = {
            jobsSyncV1: { profileToken: "synthetic", disabled },
            "jobsReconnectTab:2": "https://custom.test",
          };
          assert.notEqual(
            keys,
            null,
            "reconnect must not read diagnostic payloads",
          );
          return Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys]).map((key) => [
              key,
              data[key],
            ]),
          );
        },
        remove: async () => {},
      },
    },
    tabs: {
      query: async (filter) =>
        filter.url
          ? [{ id: 1, status: "complete" }]
          : [
              { id: 1, status: "complete" },
              { id: 2, url: "https://custom.test/job", status: "complete" },
              ...extraTabs,
            ],
      get: async () => ({
        id: 2,
        url: "https://custom.test/job",
        status: "complete",
      }),
    },
    scripting: {
      executeScript: async (request) => {
        calls.push(request);
        if (request.target.allFrames === false)
          return [{ frameId: 0, result: false }];
        return request.target.allFrames ? frames : [];
      },
    },
  };
  const context = vm.createContext({
    chrome,
    URL,
    careerPostingHint,
  });
  vm.runInContext(source, context);
  return { calls, reads, run: () => context.reconnectPages() };
}
test("healthy frames and disconnected installations never restart filling", async () => {
  const h = harness({ frames: [{ frameId: 0, result: true }] });
  await h.run();
  assert.equal(h.calls.filter((c) => c.files).length, 0);
  const disabled = harness({ disabled: true });
  await disabled.run();
  assert.equal(disabled.calls.length, 0);
});
test("only a missing hook needs injection, even when the parent has not started", async () => {
  const frames = [
    { frameId: 0, result: "waiting" },
    { frameId: 1, result: "starting" },
    { frameId: 2, result: "blocked" },
    { frameId: 3, result: false },
  ];
  const h = harness({ frames });
  await h.run();
  const probe = h.calls[0].func;
  assert.equal(
    await vm.runInNewContext(`(${probe})()`, {
      __jobsReconnectPage: () => new Promise(() => {}),
    }),
    "attached",
  );
  assert.equal(await vm.runInNewContext(`(${probe})()`), false);
  const scripts = h.calls.filter((call) => call.files);
  assert.equal(scripts.length, 2);
  for (const script of scripts)
    assert.deepEqual([...script.target.frameIds], [3]);
});
