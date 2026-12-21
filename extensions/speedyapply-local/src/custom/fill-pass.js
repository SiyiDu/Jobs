import { fillRules } from "./fill-rules.js";
import { fillSupplement, needsSupplement } from "./fill-supplement.js";
import { isTranscript } from "./application-documents.js";
import { shape } from "./automatic-field-policy.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsControlFields } from "./control-fields.js";

// One set of rules and pending decisions for the lifetime of this form.
// A new pass may discover dependent questions; it cannot approve or navigate.
export function createFillPass(
  { root, reader, book, flow, operation, employment, drafts, setMessage, note },
  { profile, canFill, binding, resolveAnswers, cards, needsReview, onHold },
) {
  const { current, assertCurrent, stamp } = operation;
  const { leave, omit, toCard } = cards;
  let recognitionMs = 0;
  const pending = (row) =>
    canFill(row.node, row.public) &&
    needsSupplement(row, book.peek(row.node), profile);
  const onWaiting = () => setMessage("waiting-form");
  async function waitForLoad() {
    if (!(await reader.waitForLoad(current, operation.signal, onWaiting))) {
      assertCurrent();
      throw Error("网页加载中断，请检查网页提示");
    }
  }
  // The row is still the one the answer was resolved for; otherwise the
  // answer is obsolete and this field is looked at again.
  async function unchanged(row, expected) {
    await binding();
    assertCurrent();
    const live = reader.read(row);
    if (live && shape(live) === expected && !live.public.filled) return live;
    note(
      "auto_answer_obsolete",
      row.node,
      live?.public.filled ? "already_filled" : "control_changed",
    );
    return null;
  }
  const fields = {
    pageOrder: JobsPlatformConfig.detect(root.ownerDocument || root).pageOrder,
    canFill,
    book,
    reader,
    flow,
    profile,
    root,
    setMessage,
    assertCurrent,
    current,
    binding,
    note,
    leave,
    operation,
    unchanged,
  };
  const { fillByRules, planRules, unruled, resolveOpenedMenus } = fillRules({
    ...fields,
    resolveAnswers,
    onRecognized: (ms) => {
      recognitionMs += ms;
    },
    omit,
  });
  const { attachTranscript, supplement } = fillSupplement({
    ...fields,
    resolveOpenedMenus,
    drafts,
    onHold,
    stamp,
    toCard,
  });

  async function resolve(settleOptions, include = null) {
    const needsAnswer = include
      ? (row) => include(row) && pending(row)
      : pending;
    let prepared;
    // Bounded dependency waves; large forms may need several batches but
    // known Profile answers do not consume the provider's 30-field limit.
    for (let round = 0; round < 10; round++) {
      // An optional Profile answer can reveal a required conditional field.
      // Keep it inside the same settle/scan wave so that field is resolved
      // before this step can navigate.
      flow.move("scanning");
      assertCurrent();
      await waitForLoad();
      const written = await fillByRules(include);
      assertCurrent();
      flow.move("scanning");
      if (written) continue;
      const rows = reader.scan();
      // A rejected Profile value or an uncommitted selection needs a real
      // editor. Asking the provider for the same fact won't commit it.
      if (fields.pageOrder) {
        for (const row of rows) {
          const field = row.public;
          if (
            (include && !include(row)) ||
            !field.supported ||
            field.type === "file" ||
            field.dependencyBlocked ||
            !JobsControlFields.blocksCompletion(field) ||
            !canFill(row.node, field)
          )
            continue;
          const record = book.peek(row.node);
          if (record?.card) continue;
          if (
            field.commitState === "unconfirmed" ||
            (field.invalid && field.filled) ||
            record?.state === "abstained" ||
            record?.state === "decided"
          ) {
            leave(row, "control_failure", {
              reason: "网页未接受原来的答案，请在这里重新选择或填写。",
            });
          }
        }
      }
      note(
        "auto_fields_scanned",
        null,
        JSON.stringify({
          fields: rows.length,
          candidates: rows.filter(needsAnswer).length,
          round,
        }),
      );
      if (needsReview() && !rows.some(needsAnswer)) {
        await employment.reconcileResumeEmployment();
        break;
      }
      const settled = await reader.settle({
        ...settleOptions(),
        canProceed: current,
        pending: needsAnswer,
        signal: operation.signal,
        onWaiting,
      });
      assertCurrent();
      if (settled?.blocked) {
        flow.block();
        setMessage(settled.blocked);
        return null;
      }
      if (!settled) throw Error("页面尚未就绪，请检查校验提示和继续按钮");
      if (!settled.pending) {
        prepared = settled.state.ready ? settled : null;
        break;
      }
      const candidates = settled.state.rows.filter(needsAnswer);
      const transcript = candidates.find(isTranscript);
      if (transcript) {
        await attachTranscript(transcript);
        continue;
      }
      if (resolveAnswers && candidates.some(unruled)) {
        note("auto_fields_discovered", null, String(candidates.length));
        continue;
      }
      if (!rows.some(needsAnswer))
        note("auto_fields_discovered", null, String(candidates.length));
      await supplement(candidates);
    }

    return { prepared };
  }
  return {
    resolve,
    planRules,
    waitForLoad,
    pending,
    get recognitionMs() {
      return recognitionMs;
    },
  };
}
