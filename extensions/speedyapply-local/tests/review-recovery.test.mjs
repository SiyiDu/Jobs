import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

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
const codes = await Promise.all(
  [
    "option-match",
    "profile-answers",
    "control-fields",
    "workday-controls",
    "ai-review",
    "recover-review",
  ].map((name) =>
    readWithDependencies(
      new URL(`../src/custom/${name}.js`, import.meta.url),
      "utf8",
    ),
  ),
);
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
  for (const code of codes) w.eval(code);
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

test("a new extension instance restores Chinese meaning, reason and Workday options without touching the form", async () => {
  const store = worker(),
    first = await seeded(store);
  const html = first.root.outerHTML;
  first.close();
  store.restart();
  const h = page(store, html);
  try {
    assert.equal(h.reader.scan()[0].public.options?.length || 0, 0);
    const restored = await h.restore(),
      item = restored.items[0];
    assert.equal(item.question, "是否同意？");
    assert.equal(item.reason, "依据已保存回答");
    assert.equal(item.answer, "否");
    assert.equal(item.reviewState, "ready");
    assert.equal(item.editor.kind, "buttons");
    assert.deepEqual(
      Array.from(item.editor.options, (option) => option.label),
      ["Yes", "No"],
    );
    assert.equal(item.editor.value, "No");
    assert.equal(h.clicks(), 0);
    assert.equal(h.button.textContent, "No");
    assert.equal(
      h.reader.scan()[0].public.options?.length || 0,
      0,
      "recovery never populates the writer's scanner cache",
    );
    assert(
      store.packets.every(
        (message) => !JSON.stringify(message).includes('"raw"'),
      ),
    );
    const record = Object.values(store.local)[0].items[0];
    assert.equal(record.value, undefined);
    assert.match(record.valueHash, /^[a-f0-9]{64}$/);
    // A real explicit edit still reaches the original writer and actual menu.
    const state = h.w.JobsAIReview.remoteState(h.root);
    const result = await h.w.JobsAIReview.remoteAnswer(
      h.root,
      state.id,
      "0",
      { version: state.items[0].version, value: "Yes" },
      () => true,
    );
    assert.equal(result.ok, true);
    assert.equal(h.button.textContent, "Yes");
    assert(h.clicks() > 0);
  } finally {
    h.close();
  }
});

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

test("manual changes keep the translated question but discard the old answer translation and rationale", async () => {
  const store = worker(),
    first = await seeded(store);
  const html = first.root.outerHTML.replace(">No</button>", ">Yes</button>");
  first.close();
  const h = page(store, html);
  try {
    const item = (await h.restore()).items[0];
    assert.equal(item.question, "是否同意？");
    assert.equal(item.answer, "是");
    assert.equal(item.reason, "网页答案已变化，请核对当前内容");
    assert.equal(item.reviewState, "pending");
    assert.equal(h.clicks(), 0);
  } finally {
    h.close();
  }
});

for (const changed of [
  "profile",
  "url",
  "document",
  "tab",
  "frame",
  "question",
  "expired",
  "options",
])
  test(`recovery rejects context from a different ${changed}`, async () => {
    const store = worker(),
      first = await seeded(store);
    let html = first.root.outerHTML;
    first.close();
    const settings = {};
    if (changed === "profile") settings.profile = "profile-v2";
    if (changed === "url")
      settings.url = "https://fixture.myworkdayjobs.com/other";
    if (changed === "document")
      settings.sender = { documentId: "different-document" };
    if (changed === "tab") settings.sender = { tab: { id: 2 } };
    if (changed === "frame") settings.sender = { frameId: 2 };
    if (changed === "question")
      html = html.replace("Decision *", "Another question *");
    if (changed === "expired") Object.values(store.local)[0].at -= 86400001;
    const h = page(store, html, settings);
    try {
      if (changed === "options") {
        await h.reader.readOptions(h.reader.scan()[0]);
        const scan = h.reader.scan;
        h.reader = {
          ...h.reader,
          scan: () =>
            scan().map((row) => ({
              ...row,
              public: {
                ...row.public,
                options: [{ value: "Maybe", label: "Maybe" }],
              },
            })),
        };
        const recovery = h.w.createReviewRecovery(h.root, "profile-v1");
        assert.equal((await recovery.read(h.reader)).size, 0);
      } else {
        const item = (await h.restore()).items[0];
        assert.notEqual(item.question, "是否同意？");
        assert.notEqual(item.reason, "依据已保存回答");
        assert.equal(item.editor.kind, "options");
        assert.equal(h.clicks(), 0);
      }
    } finally {
      h.close();
    }
  });

test("clearing an old document cannot remove its successor's review context", async () => {
  const store = worker(),
    first = await seeded(store);
  first.close();
  const put = store.packets.find((message) => message.action === "put");
  await store.send(put, { documentId: "new-document" });
  await store.send({ ...put, action: "clear" });
  assert.equal(Object.values(store.local)[0].documentId, "new-document");
  assert.equal((await store.send({ ...put, action: "read" })).items.length, 0);
  await store.send({ ...put, owner: "successor-review" });
  await store.send({ ...put, action: "clear" });
  assert.equal(Object.values(store.local)[0].owner, "successor-review");
  await assert.rejects(
    store.send({
      ...put,
      items: [{ ...put.items[0], meta: { credential: "reject" } }],
    }),
    /Invalid/,
  );
});

test("a card's Chinese option labels are kept with its recovery text and checked", async () => {
  const store = worker(),
    first = await seeded(store);
  first.close();
  const put = store.packets.find((message) => message.action === "put");
  const optionsZh = [
    { label: "No", zh: "否" },
    { label: "Yes", zh: "是" },
  ];
  await store.send({
    ...put,
    items: [{ ...put.items[0], meta: { ...put.items[0].meta, optionsZh } }],
  });
  const read = await store.send({ ...put, action: "read" });
  assert.deepEqual(read.items[0].meta.optionsZh, optionsZh);
  for (const invalid of [[], [{ label: "No" }], [{ label: "No", zh: 3 }]])
    await assert.rejects(
      store.send({
        ...put,
        items: [
          {
            ...put.items[0],
            meta: { ...put.items[0].meta, optionsZh: invalid },
          },
        ],
      }),
      /Invalid/,
    );
});

test("closing a tab clears its recovery text; sibling frame loading does not", async () => {
  const store = worker(),
    first = await seeded(store);
  first.close();
  store.chrome.tabs.onUpdated.emit(1, { status: "loading" });
  assert.equal(Object.keys(store.local).length, 1);
  store.chrome.tabs.onRemoved.emit(1);
  await until(() => Object.keys(store.local).length === 0);
});

test("an unavailable recovery cache leaves the website value alone and makes missing explanation explicit", async () => {
  const store = worker(),
    first = await seeded(store);
  const html = first.root.outerHTML;
  first.close();
  store.chrome.storage.local.get = async () => {
    throw Error("Unavailable storage");
  };
  const h = page(store, html);
  try {
    const item = (await h.restore()).items[0];
    assert.match(item.reason, /原中文解读未保留/);
    assert.equal(item.answer, "否");
    assert.equal(h.clicks(), 0);
    assert.equal(h.button.textContent, "No");
  } finally {
    h.close();
  }
});

test("a stale saved answer offered for renewal keeps that offer through a content-script restart", async () => {
  const store = worker(),
    first = page(store);
  await first.reader.readOptions(first.reader.scan()[0]);
  first.add(first.reader.scan()[0], {
    questionZh: "是否同意？",
    answerZh: "否",
    reason: "资料改动前你确认过这个回答，请确认是否仍然适用",
    source: "saved",
    needsConfirmation: true,
    reconfirm: { savedKey: "saved-synthetic", value: "No" },
  });
  await until(() => Object.values(store.local)[0]?.items?.length === 1);
  const html = first.root.outerHTML;
  first.close();
  store.restart();
  const h = page(store, html);
  try {
    const offered = [];
    await h.w.restoreReview(
      h.root,
      { reviewScope: () => "profile-v1", assertCurrent() {} },
      h.reader,
      (row, options) => offered.push(options),
    );
    assert.equal(offered.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(offered[0].reconfirm)), {
      savedKey: "saved-synthetic",
      value: "No",
    });
  } finally {
    h.close();
  }
});

test("the recovery journal refuses a malformed renewal offer", async () => {
  const store = worker();
  const scope = "a".repeat(64);
  const item = (reconfirm) => ({
    shape: "shape",
    valueHash: "b".repeat(64),
    options: [],
    meta: { source: "saved", reconfirm },
  });
  const put = (reconfirm) =>
    store.send({
      type: "jobs:review-recovery",
      action: "put",
      scope,
      owner: "fixture",
      items: [item(reconfirm)],
    });
  const accepted = await put({ savedKey: "saved-synthetic", value: "No" });
  assert.equal(accepted.ok, true);
  await assert.rejects(put({ savedKey: 7, value: "No" }));
  await assert.rejects(put({ savedKey: "saved", value: "No", extra: 1 }));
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

test("a large live school directory preserves both its own review and a sibling", async () => {
  const store = worker(),
    h = page(store),
    journal = h.w.createReviewRecovery(h.root, "profile-v1");
  const row = h.reader.scan()[0];
  for (const size of [1000, 1001, 3302]) {
    const rows = [
      {
        ...row,
        public: {
          ...row.public,
          question: "School",
          options: Array.from({ length: size }, (_, i) => ({
            value: String(i),
            label: "School " + i,
          })),
        },
      },
      {
        ...row,
        node: h.w.document.createElement("input"),
        public: { ...row.public, question: "Other", options: [] },
      },
    ];
    journal.save(
      rows,
      new Map(
        rows.map((r) => [
          r.node,
          {
            question: r.public.question,
            source: "unknown",
            reason: "Please review",
          },
        ]),
      ),
    );
    await journal.flushed();
    assert.equal((await journal.read({ scan: () => rows })).size, 2);
    if (size > 1000)
      assert.equal(Object.values(store.local)[0].items[0].options.length, 0);
  }
  h.close();
});
