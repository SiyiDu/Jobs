import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource(["review-recovery", "recover-review"], {
  start: ["initializeAiReview"],
  doubles: { "review-presenter": ["JobsReviewPresenter"] },
});

const workerCode = (
  await build({
    entryPoints: [
      new URL("../src/custom/review-recovery-background.js", import.meta.url)
        .pathname,
    ],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "RecoveryWorker",
  })
).outputFiles[0].text;

const until = async (check) => {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("Recovery did not settle");
};
function worker() {
  const local = {},
    packets = [];
  const event = () => {
    const listeners = [];
    return {
      addListener: (listener) => listeners.push(listener),
      emit: (...args) => listeners.forEach((listener) => listener(...args)),
    };
  };
  const chrome = {
    runtime: { id: "fixture", onMessage: event() },
    tabs: {
      query: async () => [{ id: 1 }],
      onRemoved: event(),
      onUpdated: event(),
    },
    storage: {
      local: {
        getKeys: async () => Object.keys(local),
        get: async (keys) =>
          Object.fromEntries(
            [keys].flat().map((key) => [key, structuredClone(local[key])]),
          ),
        set: async (data) => Object.assign(local, structuredClone(data)),
        remove: async (keys) => {
          for (const key of [keys].flat()) delete local[key];
        },
      },
    },
  };
  let context;
  const restart = () => {
    context = vm.createContext({ chrome, Date, console });
    vm.runInContext(workerCode, context);
  };
  restart();
  return {
    local,
    packets,
    restart,
    chrome,
    async send(message, patch = {}) {
      packets.push(structuredClone(message));
      return context.RecoveryWorker.reviewRecoveryRequest(message, {
        id: "fixture",
        tab: { id: 1 },
        frameId: 0,
        documentId: "native-document",
        ...patch,
      });
    },
  };
}
const markup = `<form><div data-automation-id="formField-choice"><label id="question">Decision *</label><button type="button" aria-labelledby="question" aria-haspopup="listbox">No</button></div></form>`;
function page(
  worker,
  html = markup,
  {
    profile = "profile-v1",
    url = "https://fixture.myworkdayjobs.com/apply",
    sender = {},
  } = {},
) {
  const w = new JSDOM(html, { url, runScripts: "outside-only" }).window;
  Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle });
  w.TextEncoder = TextEncoder;
  let presentation,
    clicks = 0;
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        assert.equal(
          message.type,
          "jobs:review-recovery",
          "recovery cannot request answers or navigate",
        );
        return worker.send(message, sender);
      },
    },
  };
  w.eval(pageSource);
  w.JobsReviewPresenter = {
    show: (data) => {
      presentation = data;
    },
  };
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });
  const root = w.document.querySelector("form"),
    button = root.querySelector("button");
  const close = () => {
    w.document.getElementById("options")?.remove();
    button.removeAttribute("aria-controls");
    button.removeAttribute("aria-expanded");
  };
  button.onkeydown = (event) => {
    if (event.key === "Escape") close();
  };
  button.onclick = () => {
    clicks++;
    close();
    button.setAttribute("aria-controls", "options");
    button.setAttribute("aria-expanded", "true");
    w.document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="options" role="listbox"><div role="option">Yes</div><div role="option">No</div></div>',
    );
    for (const option of w.document.querySelectorAll('[role="option"]'))
      option.onclick = () => {
        button.textContent = option.textContent;
        close();
      };
  };
  const reader = w.JobsControlFields.create(w.document, () => root, {
    write: true,
  });
  const add = (row, options) =>
    w.JobsAIReview.add(root, reader, row, {
      ...options,
      profileStamp: profile,
    });
  return {
    w,
    root,
    reader,
    button,
    add,
    clicks: () => clicks,
    presentation: () => presentation,
    async restore() {
      await w.restoreReview(
        root,
        { reviewScope: () => profile, assertCurrent() {} },
        reader,
        add,
      );
      w.JobsAIReview.ready(() => {
        throw Error("Unexpected confirmation");
      }, "next");
      return presentation;
    },
    close: () => w.close(),
  };
}
async function seeded(worker, { failure = false } = {}) {
  const h = page(worker);
  await h.reader.readOptions(h.reader.scan()[0]);
  h.add(h.reader.scan()[0], {
    questionZh: "是否同意？",
    answerZh: "否",
    reason: failure ? "答案未保留，请检查" : "依据已保存回答",
    source: "saved",
    failure,
    needsConfirmation: failure,
    needsInput: failure,
  });
  await until(() => Object.values(worker.local)[0]?.items?.length === 1);
  return h;
}

test("recovery preserves a failed write explanation and does not approve its existing value", async () => {
  const store = worker(),
    first = await seeded(store, { failure: true });
  const html = first.root.outerHTML;
  first.close();
  const h = page(store, html);
  try {
    const item = (await h.restore()).items[0];
    assert.equal(item.reason, "答案未保留，请检查");
    assert.equal(item.reviewState, "pending");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const changed of ["profile", "document", "question", "expired"])
  test(`recovery rejects context from a different ${changed}`, async () => {
    const store = worker(),
      first = await seeded(store);
    let html = first.root.outerHTML;
    first.close();
    const settings = {};
    if (changed === "profile") settings.profile = "profile-v2";
    if (changed === "document")
      settings.sender = { documentId: "different-document" };
    if (changed === "question")
      html = html.replace("Decision *", "Another question *");
    if (changed === "expired") Object.values(store.local)[0].at -= 86400001;
    const h = page(store, html, settings);
    try {
      const item = (await h.restore()).items[0];
      assert.notEqual(item.question, "是否同意？");
      assert.notEqual(item.reason, "依据已保存回答");
      assert.equal(item.editor.kind, "options");
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("changed requirements invalidate the previous confirmation on reconnect", async () => {
  const store = worker(),
    h = page(store);
  const journal = h.w.createReviewRecovery(h.root, "profile-v1");
  const row = h.reader.scan()[0];
  const before = { ...row, description: "One day per month" };
  journal.save(
    [before],
    new Map([
      [
        row.node,
        {
          question: row.public.question,
          answerZh: "是",
          reason: "one day",
          source: "saved",
          needsConfirmation: false,
        },
      ],
    ]),
  );
  await journal.flushed();
  for (const changed of [
    { ...before, description: "Five days per week" },
    { ...before, public: { ...row.public, section: "Another location" } },
  ]) {
    const recovered = (await journal.read({ scan: () => [changed] })).get(
      row.node,
    );
    assert.equal(recovered.needsConfirmation, true);
    assert.equal(recovered.source, "unknown");
    assert.equal(recovered.answerZh, undefined);
    assert.equal(recovered.reconfirm, undefined);
  }
  h.close();
});
