import { fillRules } from "./fill-rules.js";
import { fillSupplement, needsSupplement } from "./fill-supplement.js";
import { isTranscript } from "./application-documents.js";
import { shape } from "./automatic-field-policy.js";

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
  const { fillByRules, unruled, resolveOpenedMenus } = fillRules({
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

  async function resolve(settleOptions) {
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
      const written = await fillByRules();
      assertCurrent();
      flow.move("scanning");
      if (written) continue;
      const rows = reader.scan();
      note(
        "auto_fields_scanned",
        null,
        JSON.stringify({
          fields: rows.length,
          candidates: rows.filter(pending).length,
          round,
        }),
      );
      if (needsReview() && !rows.some(pending)) {
        await employment.reconcileResumeEmployment();
        break;
      }
      const settled = await reader.settle({
        ...settleOptions(),
        canProceed: current,
        pending,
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
      const candidates = settled.state.rows.filter(pending);
      const transcript = candidates.find(isTranscript);
      if (transcript) {
        await attachTranscript(transcript);
        continue;
      }
      if (resolveAnswers && candidates.some(unruled)) {
        note("auto_fields_discovered", null, String(candidates.length));
        continue;
      }
      if (!rows.some(pending))
        note("auto_fields_discovered", null, String(candidates.length));
      await supplement(candidates);
    }

    return { prepared };
  }
  return {
    resolve,
    waitForLoad,
    pending,
    get recognitionMs() {
      return recognitionMs;
    },
  };
}
