import { ledgerFor } from "./field-ledger.js";
import { requirementParts } from "./field-description.js";
import { stableStringify } from "./stable-value.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { captureCorpusPage } from "./corpus-content.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { optionalBlank } from "./completion-issues.js";
import { reviewShape } from "./automatic-field-policy.js";
export function reviewActions({
  activeReview,
  chosenGlobal,
  withdrawnGlobal,
  note,
}) {
  async function write(
    own,
    id,
    payload,
    { canProceed = () => true, source = "user", origin },
  ) {
    const rows = activeReview() === own ? own.refresh(false, false) : [];
    const entry = [...own.items].find(([, item]) => item.id === id);
    if (
      activeReview() !== own ||
      !entry ||
      own.busy ||
      (own.confirming && !own.draining) ||
      !own.onConfirm
    )
      return { error: "当前不能修改，请稍候。" };
    const item = entry[1];
    let node = entry[0];
    let row = rows.find((row) => row.node === node);
    const samePage = () =>
      canProceed() &&
      activeReview() === own &&
      own.root.isConnected &&
      location.href === own.url;
    const current = () => samePage() && node.isConnected;
    if (
      !current() ||
      !row ||
      payload?.version !== item.version ||
      own.signature(row) !== item.signature
    ) {
      item.error = "页面选项已变化，请按更新后的选项重新选择。";
      own.refresh();
      return { error: item.error };
    }
    const expected = item.signature,
      // The 以后所有公司都这样答 choice the surface showed for this answer.
      shownGlobal = chosenGlobal(node, item);
    // 以后所有公司都这样答 is the person's explicit choice for this answer.
    const memory = {
      requireReview: true,
      learn: origin === "person",
      origin,
      scope: payload?.scope === "global" ? "global" : undefined,
      via: "review",
    };
    const reviewed = (currentRow) => {
      const card = ledgerFor(own.root)?.peek(node)?.card;
      if (card) card.shape = reviewShape(currentRow);
      item.question = currentRow.public.question;
      item.requirement = stableStringify(requirementParts(currentRow));
      item.fieldShape = own.fieldShape(currentRow);
      item.committedSignature = own.signature(currentRow);
      item.answerOrigin = origin;
      item.userAnswered = origin === "person";
      item.needsInput = false;
      item.omitted = false;
    };
    own.busy = true;
    item.error = "";
    own.refresh();
    try {
      await own.validate?.();
      row = own.rows().find((row) => row.node === node);
      if (!current() || !row || own.signature(row) !== expected)
        throw Error("页面已变化，请重新选择。");
      // The card may acknowledge a manual correction without writing its old
      // draft. Keep freshness/context validation and ordinary confirmation.
      if (payload.acceptCurrent === true) {
        row = own.reader.scan().find((row) => row.node === node);
        // The card's 以后所有公司都这样答 toggle alone (scopeOnly) changes
        // only where the answer is saved; it never accepts the answer.
        const scopeOnly = payload.scopeOnly === true;
        // An optional question the person keeps blank (保持留空) is settled
        // as it is; there is no answer to save.
        if (
          !scopeOnly &&
          row &&
          !row.public.invalid &&
          !row.public.required &&
          row.public.requiredKnown !== false &&
          !own.reader.response(row)
        ) {
          reviewed(row);
          item.omitted = true;
          return { ok: true };
        }
        if (!row || row.public.invalid || !own.reader.response(row))
          throw Error("网页当前答案仍需检查，请先完成该题。");
        if (!scopeOnly) {
          if (
            origin === "person" &&
            own.reader.response(row)?.response !== item.originalResponse
          )
            captureCorpusPage(node);
          reviewed(row);
        }
        // Choosing 以后所有公司都这样答 for the page's answer saves it, once
        // confirmed, like an answer written from this card; it keeps the
        // entry it replaced (not one a choice made here wrote). Withdrawing
        // the choice the surface showed undoes whichever surface made it:
        // this card's answer is saved for this company again, a choice made
        // here for the page's answer gives back the entry it replaced, and
        // one made beside 生成回答 is withdrawn as there. An all-companies
        // answer already saved for the field is named on every path. The
        // choice the page already holds stays as it is.
        const shown = chosenGlobal(node, item);
        if (memory.scope && memory.learn) {
          if (!shown) {
            const entry = JobsAnswerMemory?.peekReview?.(node) ?? null;
            if (!(entry?.learn && entry.scope === "global"))
              item.heldReview = entry;
            JobsAnswerMemory?.remember(item.question, node, memory);
            item.globalChosen = true;
          }
          item.scopeNotice = "";
        } else if (shown) {
          const entry = JobsAnswerMemory?.peekReview?.(node);
          if (entry && item.personWrote)
            JobsAnswerMemory?.remember(item.question, node, memory);
          else if (entry)
            JobsAnswerMemory?.restoreReview?.(node, item.heldReview);
          else JobsAnswerMemory?.withdrawGlobal?.(node);
          if (JobsAnswerMemory?.savedGlobal?.(node))
            item.scopeNotice = withdrawnGlobal;
          item.globalChosen = false;
          item.heldReview = null;
        }
        return {
          ok: true,
          ...(item.scopeNotice ? { notice: item.scopeNotice } : {}),
        };
      }
      const book = ledgerFor(own.root);
      const written = await JobsFormPipeline.write(
        row.node,
        { value: payload.value },
        {
          ledger: book,
          root: own.root,
          decider: origin === "person" ? "user" : origin,
          source: "review-card",
          replace: true,
          canProceed: samePage,
        },
      );
      if (!written.ok) throw Error(written.reason);
      await own.validate?.();
      if (!samePage()) throw Error("页面已变化，请核对当前题目。");
      const after = written.readback(own.reader);
      if (!after) throw Error("页面已变化，请核对当前题目。");
      if (after.node !== node) {
        own.rows();
        node = after.node;
        if (own.items.get(node) !== item)
          throw Error("页面已变化，请核对当前题目。");
      }
      if (after.public.invalid) throw Error("网页未接受这个答案，请检查该题。");
      if (payload.value === "") {
        if (!optionalBlank(after.public))
          throw Error("网页未保留空白，请核对当前题目。");
        reviewed(after);
        item.omitted = true;
        JobsAnswerMemory?.discardReview?.([node]);
        return { ok: true };
      }
      if (
        origin === "person" &&
        own.reader.response(after)?.response !== item.originalResponse
      )
        captureCorpusPage(node);
      // Recovery options belong to the editor; review the live readback.
      reviewed(after);
      // An answer written here without the choice the surface showed
      // withdraws it; an all-companies answer already saved is named.
      if (
        !memory.scope &&
        shownGlobal &&
        JobsAnswerMemory?.releaseGlobal?.(node)
      )
        item.scopeNotice = withdrawnGlobal;
      JobsAnswerMemory?.remember(item.question, node, memory);
      item.personWrote = memory.learn;
      item.globalChosen = !!memory.scope && memory.learn;
      if (item.globalChosen) item.scopeNotice = "";
      note(
        source === "remote"
          ? "auto_review_remote_answer"
          : "auto_review_user_answer",
        item.id,
      );
      return { ok: true };
    } catch (error) {
      note("auto_review_answer_failed", error.message || "Write failed");
      item.error = /[\u4e00-\u9fff]/.test(error.message || "")
        ? error.message
        : current() &&
            // A rejected write may already have restored the previous value.
            (error.message?.startsWith("Field still fails validation") ||
              own.reader.scan().find((row) => row.node === node)?.public
                .invalid)
          ? "网页未接受这个答案，请检查该题。"
          : "未能确认这次填写，请点题目核对网页当前答案。";
      return { error: item.error };
    } finally {
      own.busy = false;
      if (activeReview() === own) own.refresh();
    }
  }
  /** @param {{canProceed?: () => boolean, step?: {action: string, keyboard: boolean}, onAdvanced?: () => void}} [options] */
  async function confirm({ canProceed = () => true, step, onAdvanced } = {}) {
    const own = activeReview();
    if (
      !own ||
      own.confirming ||
      !own.onConfirm ||
      JobsPlatformConfig.applicationDialog?.(own.root)
    )
      return false;
    own.confirmationError = "";
    own.stepChanged = "";
    own.confirming = own.draining = true;
    own.refresh();
    try {
      // Answers already chosen in the card land before confirmation.
      await own.writes;
      own.draining = false;
      if (
        activeReview() !== own ||
        own.busy ||
        !own.onConfirm ||
        JobsPlatformConfig.applicationDialog?.(own.root)
      )
        return false;
      if (!canProceed()) throw Error("补答命令已过期或页面已变化");
      own.refresh(false, false);
      own.busy = true;
      const result = await own.onConfirm(
        [...own.items]
          .filter(([, item]) => !item.inactiveBlank)
          .map(([node]) => node),
        () => own.dispose(),
        {
          canProceed,
          // The step the person confirmed, pinned through to the click: a
          // different one adopted meanwhile is shown again, not taken, and
          // the review says why it waits for another confirmation.
          ...(step
            ? {
                step: {
                  ...step,
                  changed: (action) => {
                    own.stepChanged = action;
                    own.confirmationError = stepChange(action);
                  },
                },
              }
            : {}),
        },
      );
      if (own.stepChanged) return false;
      // An incomplete handoff can also retire the review, but returns false.
      if (result === true && !activeReview()) onAdvanced?.();
      return result !== false || activeReview() !== own;
    } catch (error) {
      own.confirmationError = error.message || "无法确认，请检查页面。";
      own.status = own.confirmationError;
      note("auto_review_blocked", own.status);
      return false;
    } finally {
      own.busy = false;
      own.confirming = own.draining = false;
      if (activeReview() === own) own.refresh();
    }
  }
  const stepChange = (next) =>
    next === "submit"
      ? "下一步会提交申请，请核对后用鼠标点击确认。"
      : "下一步已变化，请核对后再确认。";

  return { write, confirm, stepChange };
}
