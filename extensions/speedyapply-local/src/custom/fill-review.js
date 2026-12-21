import { optionalBlank } from "./completion-issues.js";
import { reviewFailure, reviewShape } from "./automatic-field-policy.js";
import { reviewSelection, reviewDisposition } from "./automatic-flow.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsPlatformConfig } from "./platform-config.js";

// The ledger owns decisions. The review presents their shape and accepts
// only visible, unchanged answers, including after a dependent field appeared.
export function createFillReview(
  { root, book, reader, operation, drafts, employment, flow, setMessage, note },
  { autoConfirm, onReviewCheck },
) {
  const defer =
    autoConfirm ||
    JobsPlatformConfig.detect(root.ownerDocument || root).pageOrder === true;
  function toCard(row, options = {}) {
    book.entry(row).card = {
      shape: reviewShape(row),
      ...(options.reconfirm
        ? {
            reconfirm: options.reconfirm,
            // Recovered: no write of this run decided the field.
            recovered: !!options.recoveryShape,
          }
        : {}),
    };
    JobsAIReview.add(root, reader, row, {
      ...options,
      profileStamp: operation.reviewScope(),
      defer,
    });
  }
  const leave = (row, reason, options = {}) => {
    // A locally optional input can still identify the entry being saved.
    if (!options.editorPending && optionalBlank(row.public))
      return book.omit(row, reason, reason);
    if (!book.leave(row, reason)) return;
    // A file has no text response. Keep it on the page checklist, where
    // a manual upload can resolve it without a stale answer card.
    if (row.public.type === "file") return;
    toCard(row, {
      needsInput: true,
      source: "unknown",
      ...reviewFailure(reason),
      ...options,
    });
  };
  function omit(row, answer) {
    if (!book.omit(row, answer.reason, answer.interruptionReason)) return;
    toCard(row, {
      omitted: true,
      source: answer.source,
      questionZh: answer.questionZh,
      needsConfirmation: answer.needsConfirmation,
    });
    JobsAnswerMemory?.remember(row.public.question, row.node, {
      requireReview: true,
      learn: false,
    });
  }

  function present(review, action) {
    flow.move("review");
    if (
      autoConfirm &&
      operation.current() &&
      reader.state({ review, next: action === "next" })
        .readyExceptVerification &&
      JobsAIReview.canAutoConfirm(root)
    ) {
      setMessage("checking");
      note("auto_review_automatic", null, "Complete answers validated");
      return {
        nodes: book.carded().map((record) => record.node),
        release: () => JobsAIReview.release(root),
        automatic: true,
      };
    }
    setMessage("ai-review");
    note("auto_awaiting_review", null, "Unresolved answers require attention");
    return null;
  }

  async function check(nodes, pending, canResume, automatic) {
    const selection = reviewSelection(nodes, reader, book, reviewShape);
    onReviewCheck(selection.incomplete);
    await JobsFormPipeline.settled(root, { canProceed: operation.current });
    const decision = reviewDisposition(
      reader.state(),
      pending,
      canResume,
      selection.incomplete,
      automatic,
    );
    return { ...selection, decision };
  }
  function accept(nodes, { accepted, rows, renewals }, automatic) {
    if (automatic) JobsAnswerMemory?.discardReview?.(nodes);
    else {
      employment.confirm(rows, accepted);
      JobsAnswerMemory?.confirmReview(accepted);
      JobsAnswerMemory?.reconfirm?.(renewals());
    }
    return drafts?.confirm();
  }
  function requestEmploymentReview(rows) {
    for (const row of rows) {
      employment.markForReview(row);
      toCard(row, {
        source: "employment_review",
        needsConfirmation: true,
        reason: "网页上的答案与资料中已结束的任职一致，请核对当前任职。",
      });
    }
  }
  return {
    toCard,
    leave,
    omit,
    present,
    check,
    accept,
    requestEmploymentReview,
  };
}
