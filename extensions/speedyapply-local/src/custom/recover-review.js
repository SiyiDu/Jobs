import { createReviewRecovery } from "./review-recovery.js";
import { optionalBlank } from "./completion-issues.js";

export async function restoreReview(
  root,
  operation,
  reader,
  add,
  resume = false,
) {
  const context = await createReviewRecovery(
    root,
    operation.reviewScope(),
  ).read(reader);
  operation.assertCurrent();
  // A resumed application can answer unmarked gaps through its normal pipeline.
  // Existing review cards still require their original person confirmation.
  recoverReview(
    reader,
    (row, options) => {
      if (
        !resume ||
        row.public.filled ||
        row.node.matches("[data-jobs-ai-review],[data-jobs-review-pending]")
      )
        add(row, options);
    },
    context,
  );
}

// Recovery reads the website's current values. It never fills or navigates.
export function recoverReview(reader, add, context = new Map()) {
  for (const row of reader.scan()) {
    // Older runs may have marked optional blanks as needing input. Drop that
    // stale review state without writing a value or approving a saved answer.
    if (optionalBlank(row.public)) {
      row.node.removeAttribute("data-jobs-ai-review");
      row.node.removeAttribute("data-jobs-review-pending");
      continue;
    }
    if (
      row.node.matches("[data-jobs-ai-review],[data-jobs-review-pending]") ||
      (row.public.required && !row.public.filled)
    ) {
      // Only an answer marked settled stays settled; older unmarked cards and
      // anything else are checked again.
      add(row, {
        source: "unknown",
        reason: "已恢复网页内容，原中文解读未保留，请核对题目。",
        needsConfirmation:
          row.node.getAttribute("data-jobs-ai-review") !== "filled",
        needsInput: !row.public.filled,
        ...context.get(row.node),
      });
      row.node.removeAttribute("data-jobs-review-pending");
    }
  }
}

// A recovered populated draft still needs the page's validation and save gate.
export function finishRecovery(reader, review, flow, needsReview, setMessage) {
  flow.move("scanning");
  if (needsReview()) flow.move("review");
  else {
    flow.move("checking");
    if (reader.state({ review }).ready) flow.move("complete");
    else flow.block();
  }
  setMessage(needsReview() ? "ai-review" : reader.state({ review }).phase);
}
