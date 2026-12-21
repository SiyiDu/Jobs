import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import { bindAnswerEvidence } from "../src/custom/answer-proof.js";
import { mountReviewPanel } from "./helpers/review-panel.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([], {
  start: ["initializeReviewPresenter", "initializeAiReview"],
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(html, url = "https://fixture.myworkdayjobs.com/apply") {
  const dom = new JSDOM(
      `<form>${html}</form><button id="next">Save and Continue</button>`,
      { url, runScripts: "outside-only" },
    ),
    w = dom.window;
  let clicks = 0,
    requests = 0,
    profile = { profileName: "Fixture" },
    bound = profile;
  const messages = [],
    storage = new Set();
  w.chrome = {
    storage: {
      onChanged: {
        addListener: (fn) => storage.add(fn),
        removeListener: (fn) => storage.delete(fn),
      },
    },
    runtime: {
      id: "fixture",
      onMessage: { addListener: (fn) => messages.push(fn) },
      sendMessage: async (msg) => {
        if (msg.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile: bound, tabId: 1 } };
        requests++;
        return {
          data: {
            answers: msg.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                state: "needs_input",
                value: null,
                source: "unknown",
                questionZh: "请你选择",
                answerZh: "待补充",
              }),
            ),
          },
        };
      },
    },
  };
  mountReviewPanel(w);
  w.eval(pageSource);
  w.JobsOperator.update({ mode: "person", epoch: "fixture" });

  w.document.querySelector("#next").onclick = () => clicks++;
  return {
    w,
    messages,
    requests: () => requests,
    clicks: () => clicks,
    changeProfile: () => {
      bound = { profileName: "Other" };
      for (const fn of storage)
        fn(
          { profile_1: { newValue: { id: "fixture", profile: bound } } },
          "session",
        );
    },
    propose: () => {
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (msg) => {
        if (msg.type !== "jobs:auto-answers") return send(msg);
        return {
          data: {
            answers: msg.fields.map((field) =>
              bindAnswerEvidence(
                {
                  fieldId: field.fieldId,
                  state: "answer",
                  value: "N",
                  source: "suggestion",
                  decision: "draft",
                  reviewOnly: true,
                  needsConfirmation: true,
                  answerZh: "否",
                  proof: {
                    version: 2,
                    status: "proposed",
                    profileId: "fixture",
                    profileVersion: "fixture-v1",
                    field,
                    value: "N",
                    id: "a".repeat(24),
                    paths: [],
                  },
                },
                field,
                { id: "fixture", lastSync: "fixture-v1" },
              ),
            ),
          },
        };
      };
    },
    run: (options = {}) =>
      w.JobsAutomatic.advance({
        root: w.document.querySelector("form"),
        profile,
        action: "next",
        selector: "#next",
        ...options,
      }),
    shadow: () => w.document.querySelector("#jobs-ai-review").shadowRoot,
    close: () => w.close(),
  };
}

test("confirmation preserves a manual correction and never applies a changed proposal menu", async () => {
  const h = setup(
    '<label>Current clearance*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
  );
  try {
    h.propose();
    await h.run();
    const field = h.w.document.querySelector("select");
    field.value = "Y";
    field.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(field.value, "Y");
  } finally {
    h.close();
  }
  const changed = setup(
    '<label>Current clearance*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
  );
  try {
    changed.propose();
    await changed.run();
    changed.w.document.querySelector('option[value="N"]').textContent =
      "No current or prior clearance";
    assert.equal(await changed.w.JobsAIReview.confirm(), true);
    assert.equal(changed.w.JobsAIReview.pending(), false);
    assert.equal(changed.w.document.querySelector("select").value, "");
    assert.equal(changed.clicks(), 0);
    const field = changed.w.document.querySelector("select");
    field.value = "N";
    field.dispatchEvent(new changed.w.Event("change", { bubbles: true }));
    assert.equal(await changed.w.JobsAIReview.confirm(), false);
    assert.equal(changed.w.JobsAIReview.pending(), false);
    assert.equal(changed.clicks(), 0);
    changed.w.document.querySelector("#next").click();
    assert.equal(changed.clicks(), 1);
  } finally {
    changed.close();
  }
});

test("a confirmed AI value survives a Workday input replacement during the write", async (t) => {
  const h = setup('<label>County*<input id="address--county" required></label>');
  t.after(h.close);
  const input = h.w.document.querySelector("input");
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (msg) => {
    if (msg.type !== "jobs:auto-answers") return send(msg);
    return {
      data: {
        answers: msg.fields.map((field) =>
          confirmedAnswer(field, {
            fieldId: field.fieldId,
            value: "Example County",
            source: "ai",
          }),
        ),
      },
    };
  };
  input.addEventListener("focusout", () => input.replaceWith(input.cloneNode()), {
    once: true,
  });

  const advanced = await h.run({ autoConfirm: true });
  assert.equal(input.isConnected, false);
  assert.equal(h.w.document.querySelector("input").value, "Example County");
  assert.equal(advanced, true);
  assert.equal(h.w.JobsAIReview.pending(), false);
  assert.equal(h.clicks(), 1);
});

test("a populated replacement keeps its review and ledger, rejects the old revision and confirms once", async () => {
  const h = setup("<label>County*<input required></label>");
  try {
    await h.run();
    const root = h.w.document.querySelector("form"),
      before = h.w.JobsAIReview.remoteState(root),
      item = before.items[0];
    assert(
      (
        await h.w.JobsAIReview.remoteAnswer(
          root,
          before.id,
          item.itemId,
          { version: item.version, value: "Example County" },
          () => true,
        )
      ).ok,
    );
    const old = root.querySelector("input"),
      book = h.w.ledgerFor(root),
      record = book.peek(old),
      revision = h.w.JobsAIReview.remoteState(root).items[0].version,
      fresh = old.cloneNode(true);
    old.replaceWith(fresh);
    await delay(0);
    const state = h.w.JobsAIReview.remoteState(root);
    assert(
      state.items[0].fieldId,
      "review must refer to the populated successor",
    );
    assert.notEqual(state.items[0].fieldId, item.fieldId);
    assert(
      state.items[0].version > revision,
      "replacement invalidates old drafts even with the same value",
    );
    assert.equal(
      h.shadow().querySelector(".answer").textContent,
      "Example County",
    );
    assert.equal(h.shadow().querySelector("input").value, "Example County");
    assert.equal(book.peek(fresh), record, "one field keeps one ledger record");
    assert.equal(book.carded().length, 1);
    assert.equal(record.decider, "agent");
    assert(h.w.answered(root).has(record.node));
    assert(
      (
        await h.w.JobsAIReview.remoteAnswer(
          root,
          state.id,
          item.itemId,
          { version: revision, value: "Stale County" },
          () => true,
        )
      ).error,
    );
    assert.equal(fresh.value, "Example County");
    assert.equal(h.clicks(), 0);
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.clicks(), 1);
    assert.equal(await h.w.JobsAIReview.confirm(), false);
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const change of ["ambiguous", "question", "entry"])
  test(`review does not follow a replacement with changed ${change}`, async () => {
    const h = setup("<label>County*<input required></label>");
    try {
      await h.run();
      const root = h.w.document.querySelector("form"),
        old = root.querySelector("input,select"),
        fresh = old.cloneNode(true);
      if (change === "entry")
        h.w.JobsControlFields.beginEntry(old.parentElement);
      if (change === "question")
        old.parentElement.firstChild.textContent = "Region*";
      old.replaceWith(fresh);
      if (change === "ambiguous")
        root.append(
          old.parentElement || root.firstElementChild.cloneNode(true),
        );
      await delay(0);
      const state = h.w.JobsAIReview.remoteState(root);
      assert.equal(state.items[0].fieldId, "");
      assert(h.shadow().textContent.includes("控件已变化"));
      assert.equal(h.w.JobsAIReview.canAutoConfirm(root), false);
      await h.w.JobsAIReview.confirm();
      assert.equal(h.clicks(), 0);
    } finally {
      h.close();
    }
  });

test("confirmation waits for a card answer that is still being written", async () => {
  const h = setup(
    '<label>Do you agree?*<select required><option value="">Choose</option><option value="Y">Yes</option><option value="N">No</option></select></label>',
  );
  try {
    assert.equal(await h.run(), false);
    const no = [...h.shadow().querySelectorAll(".choice")].find(
      (node) => node.title === "No",
    );
    no.onclick({ isTrusted: true });
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.w.document.querySelector("select").value, "N");
    assert.equal(h.clicks(), 1);
  } finally {
    h.close();
  }
});

for (const kept of [true, false]) {
  test(`N/A on blur replacement advances only for a retained answer (kept=${kept})`, async (t) => {
    const h = setup("<label>Referral contact*<input required></label>");
    t.after(h.close);
    await h.run({ autoConfirm: true });
    const root = h.w.document.querySelector("form");
    const input = root.querySelector("input");
    const record = h.w.ledgerFor(root).peek(input);
    input.addEventListener(
      "focusout",
      () => {
        const next = input.cloneNode();
        if (!kept) next.value = "Different contact";
        input.replaceWith(next);
      },
      { once: true },
    );
    const card = h.shadow().querySelector(".review-row");
    const shortcut = [...card.querySelectorAll("button")].find(
      (button) => button.textContent === "N/A",
    );
    shortcut.onclick({ isTrusted: true });
    const result = await card.writing;
    assert.equal(input.isConnected, false);
    assert.equal(
      root.querySelector("input").value,
      kept ? "N/A" : "Different contact",
    );
    assert.equal(!!result.ok, kept);
    if (kept) {
      assert.equal(record.decider, "user");
      assert.equal(record.state, "decided");
      for (let i = 0; i < 100 && !h.clicks(); i++) await delay(10);
    } else {
      assert.equal(h.w.JobsAIReview.pending(), true);
    }
    assert.equal(h.clicks(), kept ? 1 : 0);
  });
}

test("a direct text edit can finish on a matching replacement after blur", async (t) => {
  const h = setup("<label>Referral contact*<input required></label>");
  t.after(h.close);
  const root = h.w.document.querySelector("form");
  const listen = root.addEventListener.bind(root);
  const handlers = {};
  root.addEventListener = (type, handler, capture) => {
    if (capture === true) handlers[type] = handler;
    listen(type, handler, capture);
  };
  await h.run({ autoConfirm: true });
  const input = root.querySelector("input");
  input.value = "Entered manually";
  for (const type of ["input", "focusout"])
    handlers[type]({ type, isTrusted: true, composedPath: () => [input] });
  input.replaceWith(input.cloneNode());
  for (let i = 0; i < 100 && !h.clicks(); i++) await delay(10);
  assert.equal(h.clicks(), 1);
});
