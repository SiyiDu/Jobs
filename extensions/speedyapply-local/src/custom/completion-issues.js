// During extension updates an open document can still publish the older card format.
export const pendingReviewItem = (item) => item.reviewState !== "ready";

// A manual shortcut only. Both the page and the local draft must be blank.
export function canFillNA(item, draft) {
  const editor = item.editor;
  return (
    pendingReviewItem(item) &&
    item.empty !== false &&
    (editor?.kind === "textarea" ||
      (editor?.kind === "text" && (editor.inputType || "text") === "text")) &&
    !String(editor.value ?? "").trim() &&
    !String(draft ?? "").trim()
  );
}

export const completionIssueLabels = Object.freeze({
  "required-empty": "必填未答",
  invalid: "网页校验没过",
  unconfirmed: "没确认已填上",
  unreadable: "读不到已填内容",
  "unknown-requiredness": "不确定是否必填",
  "human-verification": "在网页完成",
  "application-dialog": "先处理弹窗",
});

// Why a required question is still unanswered: the reason its field's ledger
// recorded (the closed vocabulary of field_outcome.json), grouped by what the
// person does about it. The specific reason follows its group.
const unansweredGroups = Object.freeze({
  需要你答: {
    missing_fact: "资料缺少所需事实",
    answer_unknown: "AI 不知道答案",
    unrecognized: "题目未识别",
    unrecognized_question: "题目未被理解",
  },
  "AI 没回应，可重试": {
    ai_unavailable: "AI 暂不可用",
    ai_rate_limited: "AI 额度暂用完",
    answer_missing: "AI 没有返回答案",
    draft_unavailable: "草稿未生成",
  },
  请核对题目或选项后重试: { answer_invalid: "AI 答案不可用" },
  "控件未适配，手动填": { unsupported_control: "控件类型待适配" },
  "网页没收下，到网页检查": {
    control_failure: "写入或回读失败",
    not_committed: "控件没有接受",
    value_lost: "写入后值丢失",
    page_unconfirmed: "页面更新未确认",
    write_error: "写入出错",
    readiness_timeout: "表单就绪超时",
  },
  "中途有变动，可重试": {
    saved_answer_changed: "保存的答案已变化",
    field_changed: "写入前控件已变化",
    context_changed: "上下文已变化",
    taken: "已由操作者接手",
  },
});
export const unansweredReasons = Object.freeze(
  Object.fromEntries(
    Object.entries(unansweredGroups).flatMap(([group, reasons]) =>
      Object.entries(reasons).map(([code, text]) => [
        code,
        `${group}：${text}`,
      ]),
    ),
  ),
);

// The label shown beside a listed question.
export const completionIssueLabel = (issue) =>
  (issue.reason === "required-empty" &&
    Object.hasOwn(unansweredReasons, issue.why || "") &&
    unansweredReasons[issue.why]) ||
  completionIssueLabels[issue.reason];

export const applicationDialogFieldId = "page:application-dialog";

export const applicationDialogIssues = (dialog) =>
  dialog
    ? [
        {
          fieldId: applicationDialogFieldId,
          question: dialog.title || "网站确认弹窗",
          reason: "application-dialog",
        },
      ]
    : [];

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

// outcome reads a field's ledger outcome; its reason says why a required
// question stayed empty.
export function completionIssues(rows, blocksCompletion, outcome = null) {
  return rows
    .filter((row) => blocksCompletion(row.public))
    .map(({ public: field, node }) => {
      const why =
        field.completion === "required-empty" && outcome?.(node)?.reason;
      return {
        fieldId: field.id,
        question: field.question,
        reason: field.completion,
        ...(Object.hasOwn(unansweredReasons, why || "") ? { why } : {}),
      };
    });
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
      ...(typeof item.why === "string" &&
      Object.hasOwn(unansweredReasons, item.why)
        ? { why: item.why }
        : {}),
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

export const confirmLabels = Object.freeze({
  fill: "确认答案",
  next: "确认并进入下一页",
  submit: "确认并提交",
});

// Keep the manual action for reviewing existing drafts or recovering a failed step.
export function answerProgress(data) {
  if (!data?.advanceOnAnswer || !data.canConfirm) return "";
  const pending = data.items.filter(pendingReviewItem);
  if (!pending.length || pending.some((item) => !item.editor || !item.empty))
    return "";
  return (
    {
      fill: "答完后自动检查网页",
      next: "答完并通过校验后自动进入下一页",
      submit: "答完并通过校验后自动提交",
    }[data.action] || ""
  );
}

// A scope change can be saved on its own only for a valid page answer.
export const pendingScope = (editor, globalScope) =>
  editor?.valid === true &&
  globalScope != null &&
  globalScope !== (editor.scope === "global");

// Every surface sends the version of the editor the person actually saw.
export function reviewAnswer(
  item,
  value,
  version,
  {
    acceptCurrent = false,
    scopeOnly = false,
    globalScope = false,
    data = undefined,
    advance = true,
    hasDraft = /** @type {(item: any) => boolean} */ (() => false),
  } = {},
) {
  const continueAction =
    !scopeOnly &&
    advance &&
    data?.advanceOnAnswer &&
    !data.items.some((other) => other.id !== item.id && hasDraft(other))
      ? data.action
      : undefined;
  const keepBlank =
    !scopeOnly &&
    item.canKeepBlank &&
    (acceptCurrent || value === "" || (Array.isArray(value) && !value.length));
  return {
    value,
    version: keepBlank ? item.editor.version : version,
    ...(acceptCurrent || scopeOnly || keepBlank ? { acceptCurrent: true } : {}),
    ...(scopeOnly ? { scopeOnly: true } : {}),
    ...(continueAction ? { continueAction } : {}),
    ...(!keepBlank && globalScope ? { scope: "global" } : {}),
  };
}
