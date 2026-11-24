// During extension updates an open document can still publish the older card format.
export const pendingReviewItem = (item) => item.reviewState !== "ready";

export const completionIssueLabels = Object.freeze({
  "required-empty": "必填未答",
  invalid: "网页校验未通过",
  unconfirmed: "未能确认已填内容",
  unreadable: "无法读取已填内容",
  "unknown-requiredness": "无法确认是否必填",
  "human-verification": "请在网页完成",
});

export const verificationIssue = Object.freeze({
  fieldId: "page:human-verification",
  question: "人机验证",
  reason: "human-verification",
});

// Missing required values are described by completion, while malformed input
// and explicit custom errors remain validation failures, even on empty fields.
export function nativeValidationError(node, missingAllowed) {
  const state = node.validity;
  return (
    node.willValidate &&
    !state.valid &&
    !(
      missingAllowed &&
      state.valueMissing &&
      !state.customError &&
      !state.badInput
    )
  );
}

// A failed attempt does not turn a declared optional blank into a question
// the person must answer. Site validation and unknown requiredness still apply.
export const optionalBlank = (field) =>
  field.required === false &&
  field.requiredKnown === true &&
  !field.filled &&
  !field.invalid;

// A form-wide server error does not identify a missing or rejected field.
export function completionPhase(invalid, errors, unsupported) {
  if (invalid.length) return "complete-required";
  if (errors.length) return "form-error";
  return unsupported ? "unsupported-fields" : "page-complete";
}

// Display the scanner's completion decisions without carrying answer values.
// The scanner names a field without a label "Unlabelled control".
export const issueQuestion = (issue) =>
  issue.question === "Unlabelled control"
    ? "未命名的字段（请在网页查看）"
    : issue.question;

export function completionIssues(rows, blocksCompletion) {
  return rows
    .filter((row) => blocksCompletion(row.public))
    .map(({ public: field }) => ({
      fieldId: field.id,
      question: field.question,
      reason: field.completion,
    }));
}

export function readCompletionIssues(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item) =>
        typeof item?.fieldId === "string" &&
        typeof item.question === "string" &&
        Object.hasOwn(completionIssueLabels, item.reason),
    )
    .slice(0, 150)
    .map((item) => ({
      fieldId: item.fieldId.slice(0, 160),
      question: item.question.slice(0, 600),
      reason: item.reason,
    }));
}

// Issues outside a review card: the card's own questions are listed once,
// matched by field identity (or by question for rows without one).
export function outsideIssues(blockers, items = []) {
  return readCompletionIssues(blockers).filter(
    (issue) =>
      !items.some(
        (item) =>
          item.fieldId === issue.fieldId ||
          (!item.fieldId &&
            (item.originalQuestion || item.question) === issue.question),
      ),
  );
}
