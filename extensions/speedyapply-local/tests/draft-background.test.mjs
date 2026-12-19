import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { effectiveAutofillSettings } from "../src/custom/autofill-settings.js";
import { readTestModule } from "./helpers/module-source.mjs";
import {
  updateDraftJournal,
  approveDraftJournal,
} from "../src/custom/draft-journal.js";
const code = await readTestModule("src/custom/draft-background.js");
function fixture() {
  const data = {};
  let removed;
  let bound = { id: "profile", lastSync: "v1" },
    url = "job-1",
    epoch = 0;
  let delay = async () => {},
    verifyDelay = async (_sender) => {};
  const sender = { id: "jobs", tab: { id: 1 }, documentId: "document-1", url };
  const ctx = vm.createContext({
    effectiveAutofillSettings,
    updateDraftJournal,
    approveDraftJournal,
    JobsJobMatch: { key: (value) => value },
    JobsAnswerContext: {
      create: async (owner) => {
        const original = JSON.stringify(bound),
          currentUrl = url;
        return {
          bound: { ...bound },
          job: { appUrl: url },
          url,
          verify: async () => {
            await verifyDelay(owner);
            if (JSON.stringify(bound) !== original || currentUrl !== url)
              throw Error("binding changed");
          },
        };
      },
    },
    JobsPrivateSession: {
      get epoch() {
        return epoch;
      },
      assertCurrent(value) {
        if (value !== epoch) throw Error("connection changed");
      },
      async commit(value, values) {
        this.assertCurrent(value);
        Object.assign(data, values);
      },
    },
    chrome: {
      runtime: { id: "jobs", onMessage: { addListener() {} } },
      tabs: {
        onRemoved: {
          addListener: (fn) => {
            removed = fn;
          },
        },
      },
      storage: {
        local: { get: async () => ({ settings: data.settings }) },
        session: {
          get: async (key) => {
            await delay();
            return { [key]: data[key] };
          },
          remove: async (key) => {
            delete data[key];
          },
        },
      },
    },
  });
  vm.runInContext(code, ctx);
  return {
    data,
    sender,
    call: (message, owner = sender) => ctx.draftRequest(message, owner),
    remove: () => removed(1),
    changeProfile: () => {
      bound = { ...bound, lastSync: "v2" };
    },
    changeJob: () => {
      url = "job-2";
    },
    disconnect: () => {
      epoch++;
    },
    delay: (fn) => {
      delay = fn;
    },
    verifyDelay: (fn) => {
      verifyDelay = fn;
    },
  };
}
const item = { key: "field", question: "Why this role?", answer: "A draft" };
test("drafts retain earlier documents of the same application and reset for another Profile or job", async () => {
  const h = fixture();
  await h.call({ action: "put", items: [item] });
  assert.equal(
    (
      await h.call(
        { action: "read" },
        { ...h.sender, documentId: "next-document" },
      )
    ).items.length,
    1,
  );
  h.changeProfile();
  assert.equal((await h.call({ action: "read" })).items.length, 0);
  await h.call({ action: "put", items: [item] });
  h.changeJob();
  assert.equal((await h.call({ action: "read" })).items.length, 0);
});
test("a stale checklist revision cannot approve a newer answer", async () => {
  const h = fixture();
  const state = await h.call({ action: "put", items: [item] });
  await h.call({
    action: "put",
    items: [{ ...item, answer: "Changed draft" }],
  });
  await assert.rejects(
    h.call({ action: "approve", revision: state.revision }),
    /草稿已改变/,
  );
  assert.equal((await h.call({ action: "read" })).approved, -1);
});
for (const kind of ["Profile", "connection"])
  test(`a ${kind} change while reading rejects the old journal write`, async () => {
    const h = fixture();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    h.delay(async () => {
      started();
      await gate;
    });
    const task = h.call({ action: "put", items: [item] });
    await waiting;
    if (kind === "Profile") h.changeProfile();
    else h.disconnect();
    release();
    await assert.rejects(task, /changed/);
    assert.deepEqual(h.data, {});
  });
test("draft storage only accepts bound extension documents and clears when the tab closes", async () => {
  const h = fixture();
  for (const sender of [
    { ...h.sender, id: "page" },
    { ...h.sender, documentId: null },
    { ...h.sender, tab: null },
  ])
    await assert.rejects(
      h.call({ action: "put", items: [item] }, sender),
      /document required/,
    );
  await h.call({ action: "put", items: [item] });
  h.remove();
  assert.deepEqual(h.data, {});
});

test("a slow draft verification blocks only its own tab and preserves same-tab order", async () => {
  const h = fixture(),
    gate = Promise.withResolvers(),
    entered = Promise.withResolvers();
  let paused = false;
  h.verifyDelay(async (owner) => {
    if (owner.tab.id === 1 && !paused) {
      paused = true;
      entered.resolve();
      await gate.promise;
    }
  });
  const first = h.call({ action: "put", items: [item] });
  await entered.promise;
  let sameTabFinished = false,
    otherTabFinished = false;
  const sameTab = h
      .call({ action: "put", items: [{ ...item, key: "later" }] })
      .then(() => {
        sameTabFinished = true;
      }),
    otherTab = h
      .call(
        { action: "put", items: [{ ...item, key: "independent" }] },
        { ...h.sender, tab: { id: 2 }, documentId: "document-2" },
      )
      .then(() => {
        otherTabFinished = true;
      });
  try {
    await new Promise(setImmediate);
    assert.equal(
      otherTabFinished,
      true,
      "another application must not wait for this tab's server check",
    );
    assert.equal(
      sameTabFinished,
      false,
      "one tab must keep its draft writes ordered",
    );
  } finally {
    gate.resolve();
    await Promise.all([first, sameTab, otherTab]);
  }
  assert.deepEqual(
    h.data["jobsDrafts:1"].state.items.map((row) => row.key).sort(),
    ["field", "later"],
  );
  assert.deepEqual(
    h.data["jobsDrafts:2"].state.items.map((row) => row.key),
    ["independent"],
  );
});

test("open-ended draft preference follows current settings and never grants permanent approval", async () => {
  const h = fixture();
  await h.call({ action: "put", items: [{ ...item, openDraft: true }] });
  for (const flag of [undefined, "false", true, false]) {
    h.data.settings = { autofillSettings: { autoApproveLongDrafts: flag } };
    const state = await h.call({ action: "read" });
    assert.equal(state.autoApproveLongDrafts === true, flag === true);
    assert.equal(state.approved, -1);
    assert.equal(state.items[0].openDraft, true);
  }
});
