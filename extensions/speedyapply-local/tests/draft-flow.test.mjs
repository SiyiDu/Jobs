import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { confirmedDraft, confirmedAnswer } from "./helpers/verified-answer.mjs";
import { createDraftReview } from "../src/custom/draft-review.js";
import { createDraftChecklist } from "../src/custom/draft-checklist.js";
import {
  updateDraftJournal,
  approveDraftJournal,
} from "../src/custom/draft-journal.js";

for (const edited of [false, true])
  test(`same-page final draft survives storage serialization; user edit=${edited}`, async (t) => {
    const h = await adapterPage(t, {
      html: '<form><label>Why Petra?<textarea required></textarea></label><button id="submit" type="button">Submit Application</button></form>',
    });
    let journal = updateDraftJournal(null, []),
      submitted = 0,
      presentation;
    const stored = (value) =>
      Array.isArray(value)
        ? value.map(stored)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, stored(value[key])]),
            )
          : value;
    const send = async (action, data = {}) => {
      if (action === "put")
        journal = updateDraftJournal(stored(journal), data.items);
      if (action === "approve")
        journal = approveDraftJournal(stored(journal), data.revision);
      return stored(journal);
    };
    h.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
    h.w.createDraftReview = (root, reader, surface, guard) =>
      createDraftReview(
        root,
        reader,
        surface,
        guard,
        createDraftChecklist(root, reader, send),
      );
    const transport = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:review-present") presentation = message.data;
      if (message.type === "jobs:auto-answers")
        return {
          data: {
            answers: message.fields.map((field) => ({
              ...confirmedDraft(field, "A grounded preference draft."),
              questionZh: "为什么申请这份工作",
              answerZh: "基于真实经历的求职动机草稿。",
              reasonZh: "使用资料中的真实项目经历。",
            })),
          },
        };
      return transport(message);
    };
    h.doc.querySelector("#submit").onclick = () => submitted++;
    await h.w.JobsAutomatic.advance({
      root: h.doc.querySelector("form"),
      profile,
      action: "submit",
      selector: "#submit",
    });
    assert.equal(submitted, 0);
    assert.equal(h.w.JobsAIReview.pending(), true);
    assert.equal(presentation.items[0].question, "为什么申请这份工作");
    assert.equal(presentation.items[0].answer, "基于真实经历的求职动机草稿。");
    assert.equal(presentation.items[0].reason, "使用资料中的真实项目经历。");
    if (edited) {
      h.doc.querySelector("textarea").value = "A deliberate user correction.";
      h.doc
        .querySelector("textarea")
        .dispatchEvent(new h.w.Event("input", { bubbles: true }));
      assert.equal(await h.w.JobsAIReview.confirm(), false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(presentation.status, "草稿已改变，请核对更新后的清单");
      assert.equal(
        presentation.items[0].answer,
        "A deliberate user correction.",
      );
      assert.equal(submitted, 0);
    }
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(submitted, 1);
    assert.equal(journal.approved, journal.revision);
  });

// The real page run, writer, review surface and checklist; only provider and
// session transport are synthetic. No live application or model is exercised.
test("a person-mode draft continues an intermediate step and is reviewed once before final submission", async (t) => {
  const h = await adapterPage(t, {
    html: '<form id="questions"><label>Why this role?<textarea required></textarea></label><button id="next" type="button">Next</button></form>',
  });
  let journal = updateDraftJournal(null, []),
    next = 0,
    submitted = 0;
  h.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
  const send = async (action, data = {}) => {
    if (action === "put") journal = updateDraftJournal(journal, data.items);
    if (action === "approve")
      journal = approveDraftJournal(journal, data.revision);
    return journal;
  };
  h.w.createDraftReview = (root, reader, surface, assertCurrent) =>
    createDraftReview(
      root,
      reader,
      surface,
      assertCurrent,
      createDraftChecklist(root, reader, send),
    );
  const transport = h.w.chrome.runtime.sendMessage;
  let pending, presentation;
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:review-present") presentation = message.data;
    if (message.type === "jobs:review-translations")
      return new Promise((resolve) => {
        pending = { message, resolve };
      });
    if (message.type === "jobs:auto-answers")
      return {
        data: {
          answers: message.fields.map((field) => ({
            ...confirmedDraft(field, "A grounded preference draft."),
            translationJob: "first-step",
          })),
        },
      };
    return transport(message);
  };
  h.doc.querySelector("#next").onclick = () => next++;
  assert.equal(
    await h.w.JobsAutomatic.advance({
      root: h.doc.querySelector("form"),
      profile,
      action: "next",
      selector: "#next",
    }),
    true,
  );
  assert.equal(next, 1);
  assert.equal(pending, undefined);
  assert.equal(h.w.JobsAIReview.pending(), false);
  assert.equal(journal.items.length, 1);
  assert.equal(journal.approved, -1);
  h.doc.body.innerHTML =
    '<form id="review"><p>Review application</p><button id="submit" type="button">Submit</button></form>';
  h.doc.querySelector("#submit").onclick = () => submitted++;
  assert.equal(
    await h.w.JobsAutomatic.advance({
      root: h.doc.querySelector("form"),
      profile,
      action: "submit",
      review: true,
      selector: "#submit",
    }),
    false,
  );
  assert.equal(submitted, 0);
  assert.equal(h.w.JobsAIReview.pending(), true);
  assert.equal(pending.message.requestId, "first-step");
  assert.equal(presentation.items[0].answer, "A grounded preference draft.");
  const revision = journal.revision;
  pending.resolve({
    data: {
      translations: {
        [pending.message.fieldIds[0]]: {
          questionZh: "为什么申请这个岗位？",
          answerZh: "求职动机草稿。",
        },
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(presentation.items[0].answer, "求职动机草稿。");
  assert.equal(journal.items[0].answer, "A grounded preference draft.");
  assert.equal(journal.revision, revision);
  assert.equal(await h.w.JobsAIReview.confirm(), true);
  assert.equal(journal.approved, journal.revision);
  assert.equal(submitted, 1);
});

for (const action of ["submit", "fill"])
  test(`the last unanswered question and earlier drafts share one final confirmation: ${action}`, async (t) => {
    const h = await adapterPage(t, {
      html: '<form><fieldset><legend>Final question*</legend><label><input type="radio" name="final" value="Yes" required>Yes</label><label><input type="radio" name="final" value="No" required>No</label></fieldset><button id="submit" type="button">Submit</button></form>',
    });
    let journal = updateDraftJournal(null, [
        {
          key: JSON.stringify({ step: "earlier-step", fieldId: "interest" }),
          question: "Why this role?",
          answer: "A synthetic interest draft from the previous step.",
        },
      ]),
      submitted = 0,
      presentation;
    const send = async (command, data = {}) => {
      if (command === "put") journal = updateDraftJournal(journal, data.items);
      if (command === "approve")
        journal = approveDraftJournal(journal, data.revision);
      return journal;
    };
    h.w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
    h.w.createDraftReview = (root, reader, surface, guard) =>
      createDraftReview(
        root,
        reader,
        surface,
        guard,
        createDraftChecklist(root, reader, send),
      );
    const transport = h.w.chrome.runtime.sendMessage;
    h.w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:review-present") presentation = message.data;
      if (message.type === "jobs:auto-answers")
        return {
          data: {
            answers: message.fields.map((field) =>
              confirmedAnswer(field, {
                fieldId: field.fieldId,
                kind: "unknown",
                state: "needs_input",
                reasonZh: "需要本人确认",
              }),
            ),
          },
        };
      return transport(message);
    };
    const root = h.doc.querySelector("form");
    h.doc.querySelector("#submit").onclick = () => submitted++;
    await h.w.JobsAutomatic.advance({
      root,
      profile,
      action,
      selector: "#submit",
    });
    // Let the serialized presentation transport publish the final card.
    await new Promise(setImmediate);
    assert.equal(submitted, 0);
    assert.equal(journal.approved, -1);
    assert.ok(
      presentation.items.some((item) => item.id === "summary-0"),
      "the draft must be visible before the person confirms the last question",
    );
    const review = h.w.JobsAIReview.remoteState(root),
      item = review.items[0];
    assert.equal(
      (
        await h.w.JobsAIReview.remoteAnswer(
          root,
          review.id,
          item.itemId,
          { value: "No", version: item.version },
          () => true,
        )
      ).ok,
      true,
    );
    assert.equal(await h.w.JobsAIReview.confirm(), true);
    assert.equal(h.w.JobsAIReview.pending(), false);
    assert.equal(journal.approved, journal.revision);
    assert.equal(submitted, action === "submit" ? 1 : 0);
    assert.equal(await h.w.JobsAIReview.confirm(), false);
    assert.equal(submitted, action === "submit" ? 1 : 0);
  });

for (const scenario of [
  "auto",
  "manual",
  "unknown",
  "single edited",
  "explicit confirmation",
  "edited",
  "disabled",
])
  test("opt-in open-ended draft review: " + scenario, async (t) => {
    const extra =
      scenario === "unknown"
        ? '<label>Choose a shift<select required><option value="">Select</option><option value="a">Day</option><option value="b">Night</option></select></label>'
        : "";
    const { w, doc } = await adapterPage(t, {
      html:
        "<form><label>Why this team?<textarea required></textarea></label>" +
        '<label>Which project interests you? (one sentence)<input type="text"></label>' +
        extra +
        '<button id="submit" type="button">Submit</button></form>',
    });
    let journal = updateDraftJournal(null, []),
      clicks = 0,
      presentation,
      enabled = true;
    const send = async (action, data = {}) => {
      if (action === "read" && scenario === "edited" && journal.items.length)
        doc.querySelector("textarea").value = "Replaced answer";
      if (
        action === "read" &&
        scenario === "single edited" &&
        journal.items.length
      )
        doc.querySelector("input").value = "My revised preference";
      if (action === "put") journal = updateDraftJournal(journal, data.items);
      if (action === "approve")
        journal = approveDraftJournal(journal, data.revision);
      return { ...journal, autoApproveLongDrafts: enabled };
    };
    w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
    w.createDraftReview = (root, reader, surface, guard) =>
      createDraftReview(
        root,
        reader,
        surface,
        guard,
        createDraftChecklist(root, reader, send),
      );
    const transport = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = async (message) => {
      if (message.type === "jobs:review-present") presentation = message.data;
      if (message.type === "jobs:auto-answers")
        return {
          data: {
            answers: message.fields.map((field) =>
              field.type === "select-one"
                ? confirmedAnswer(field, {
                    fieldId: field.fieldId,
                    kind: "unknown",
                    state: "needs_input",
                  })
                : field.type === "textarea"
                  ? confirmedDraft(
                      field,
                      "First paragraph.\n\nSecond paragraph.",
                    )
                  : {
                      ...confirmedDraft(field, "Search infrastructure."),
                      needsConfirmation: scenario === "explicit confirmation",
                    },
            ),
          },
        };
      return transport(message);
    };
    const root = doc.querySelector("form");
    doc.querySelector("#submit").onclick = () => clicks++;
    if (scenario === "disabled") {
      await w.JobsAutomatic.advance({ root, profile, action: "fill" });
      assert.equal(journal.items.length, 2);
      assert.ok(journal.items.every((item) => item.openDraft));
      enabled = false;
      doc.body.innerHTML =
        '<form><p>Review application</p><button id="submit" type="button">Submit</button></form>';
      doc.querySelector("#submit").onclick = () => clicks++;
    }
    await w.JobsAutomatic.advance({
      root: doc.querySelector("form"),
      profile,
      review: scenario === "disabled",
      action: scenario === "manual" ? "fill" : "submit",
      selector: "#submit",
    });
    await new Promise(setImmediate);
    assert.equal(clicks, scenario === "auto" ? 1 : 0);
    assert.equal(
      w.JobsAIReview.pending(),
      !["auto", "manual"].includes(scenario),
    );
    assert.equal(journal.items.length, 2);
    if (scenario === "disabled") {
      assert.equal(presentation.items.length, 2);
    } else if (scenario === "auto" || scenario === "manual") {
      assert.equal(doc.querySelector("input").value, "Search infrastructure.");
      assert.ok(journal.items.every((item) => item.openDraft));
    } else {
      assert.equal(presentation.items.length, 1);
      assert.match(
        presentation.items[0].question,
        scenario === "unknown"
          ? /shift/
          : scenario === "edited"
            ? /Why this team/
            : /Which project/,
      );
    }
  });
