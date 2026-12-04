import { createReviewRecovery } from "./review-recovery.js";
import { optionalBlank } from "./completion-issues.js";

// Older builds kept page waits as needs-input cards with these exact reasons.
const legacyPageWait = new Set([
  "页面一直没有稳定，插件没有写这道题，请手动填写。",
  "前面有答案网站还没确认保存，插件暂停写入这道题。请先在网页上检查前面的题。",
]);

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
    resume,
  );
}

// Recovery reads the website's current values. It never fills or navigates.
export function recoverReview(
  reader,
  add,
  context = new Map(),
  resume = false,
) {
  for (const row of reader.scan()) {
    // Older runs may have marked optional blanks as needing input. Drop that
    // stale review state without writing a value or approving a saved answer.
    const old = context.get(row.node);
    const waiting =
      resume &&
      !row.public.filled &&
      !row.public.invalid &&
      row.node.getAttribute("data-jobs-ai-review") === "needs-input" &&
      old?.recoveryShape &&
      old.source === "unknown" &&
      legacyPageWait.has(old.reason);
    if (waiting || optionalBlank(row.public)) {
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
        ...old,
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
