import { requirementParts } from "./field-description.js";
import { stableStringify } from "./stable-value.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { JobsControlFields } from "./control-fields.js";
import { trackRetainedErrors } from "./retained-form-errors.js";

export const validationPhases = new Set(["complete-required", "form-error"]);
export const submissionStopPhases = new Set([
  "submission-unconfirmed",
  "previously-confirmed",
]);
const retainedFailurePhases = new Set([
  "plugin-error",
  "page-save-unconfirmed",
  "resume-save-unconfirmed",
  "profile-unavailable",
  "review-unconfirmed",
]);
const retainFailure = (run) =>
  submissionStopPhases.has(run?.phase) ||
  // A passive field scan cannot verify a stopped section or an upload.
  ((retainedFailurePhases.has(run?.phase) ||
    (run?.phase === "complete-manually" &&
      /^(history_|resume_review$|section_stopped$)/.test(
        run.phaseMetadata?.reason || "",
      ))) &&
    run.controller?.signal.reason !== "manual_navigation");
const readyBefore = new Map([
  ["submit", "ready-submit"],
  ["next", "ready-next"],
  ["create-account", "ready-register"],
  ["update-profile", "review-icims-profile-update"],
  ["register-profile", "review-icims-profile-registration"],
]);
const completionPhases = new Set([
  "page-complete",
  "autofill-complete",
  ...readyBefore.values(),
]);
export const stoppedPhases = new Set([
  ...submissionStopPhases,
  "human-verification",
  "email-verification",
  "application-dialog",
  ...validationPhases,
  "complete-manually",
  "review-unconfirmed",
  "unsupported-fields",
  "resume-save-unconfirmed",
  "page-save-unconfirmed",
  "plugin-error",
  ...completionPhases,
]);

export function retainRunFailure(run, message) {
  // Missing inputs below an interrupted upload or an open history editor
  // are not independent questions for the applicant.
  const unfinished =
    message === "complete-required" &&
    (run?.phase === "resume-save-unconfirmed" ||
      run?.phase === "complete-manually");
  return retainFailure(run) && (completionPhases.has(message) || unfinished)
    ? run.phase
    : message;
}

export function createAttemptReader(root, signal) {
  const doc = root.ownerDocument || root;
  return trackRetainedErrors(
    root,
    JobsControlFields.create(doc, () => root, { write: true }),
    signal,
    JobsPlatformConfig.detect(doc).retainedErrorSelector,
  );
}

export function failurePhase(root, error = null, review = false) {
  if (error?.code === "submission_pending") return "submission-unconfirmed";
  if (error?.code === "submission_confirmed") return "previously-confirmed";
  if (/Profile|资料/.test(error?.message || "")) return "profile-unavailable";
  if (error?.answerRequestFailed === true) return "plugin-error";
  if (review) return "ai-review";
  // Before the first run there is no owned field inventory. Unrelated
  // required fields in another form cannot explain a step startup failure.
  if (!root)
    return JobsControlFields.create(document).pageFailure()
      ? "site-error"
      : "plugin-error";
  const { phase } = JobsControlFields.create(document, () => root).state();
  return [
    "site-error",
    ...validationPhases,
    "human-verification",
    "email-verification",
    "application-dialog",
    "unsupported-fields",
  ].includes(phase)
    ? phase
    : "plugin-error";
}

export function reportFailure(report, error, root = null, review = false) {
  const phase = failurePhase(root, error, review);
  report(phase, failureCause(phase, error));
}

// Which Profile refusal an error reports. The worker's refusals cross the
// message boundary as their sentence; a test pins each sentence to its code.
/** @type {Array<[string, RegExp]>} */
const profileFailures = [
  ["lookup", /岗位匹配暂不可用/],
  ["unreachable", /无法获取最新 Profile/],
  ["deleted", /Profile 已删除/],
  ["unmatched", /未找到岗位对应的 Profile|请选择本页 Profile|多个资料身份/],
  ["disconnected", /个人资料连接|连接个人资料/],
  [
    "changed",
    /Profile 已更新|Profile 已改变|Profile 版本不可用|资料尚未核对最新版本/,
  ],
];

// Why a failed step stopped, for the status that names it: a reason code of
// the status catalog, or (an error outside its list) the error's own sentence.
export function failureCause(phase, error) {
  const message = String(error?.message || error || "");
  if (phase === "profile-unavailable") {
    const reason = profileFailures.find(([, pattern]) =>
      pattern.test(message),
    )?.[0];
    return reason ? { reason } : undefined;
  }
  if (error?.answerRequestFailed === true) {
    if (error.answerFailure === "transport")
      return { detail: "回答请求连接中断，点「准备本页回答」重试" };
    if (["context_changed", "answer_invalid"].includes(error.answerFailure))
      return { detail: message };
    return { reason: "ai_unavailable" };
  }
  if (phase !== "plugin-error") return undefined;
  return error?.reason
    ? { reason: error.reason }
    : message
      ? { detail: message }
      : undefined;
}

// Why a platform step stopped itself. A step names its stop in its own words;
// the status shows which kind it is. An attachment the page has not shown is
// one status on every platform.
/** @type {Array<[RegExp, {phase?: string, reason?: string}]>} */
const holdKinds = [
  [
    /^resume_upload_unconfirmed$|upload not confirmed|upload interrupted|save not confirmed/i,
    { phase: "resume-save-unconfirmed" },
  ],
  [
    /upload failed/i,
    { phase: "resume-save-unconfirmed", reason: "upload_failed" },
  ],
  [/^Review the resume attachment/i, { reason: "resume_review" }],
  [/^Review .*history/i, { reason: "history_review" }],
  [
    /history_pending$|entry was not saved|entry is still being edited/i,
    { reason: "history_pending" },
  ],
  [
    /filling stopped|editor did not open|entry could not be added/i,
    { reason: "section_stopped" },
  ],
];
export function holdStatus(filled) {
  const kind =
    holdKinds.find(([pattern]) => pattern.test(String(filled.hold)))?.[1] || {};
  const reason =
    kind.reason?.startsWith("history_") && filled.historySection
      ? kind.reason + "_" + filled.historySection.toLowerCase()
      : kind.reason;
  return {
    phase:
      filled.phase ||
      kind.phase ||
      (filled.manualReview ? "complete-manually" : "plugin-error"),
    cause: reason ? { reason } : undefined,
  };
}

// A complete page whose click the person's settings left to them names that
// click; otherwise (a manual fill, a failed automatic click) it names neither.
export function readyPhase(run) {
  // Complete fields cannot resolve a failed operation. A new run or an
  // observed manual continuation owns recovery, never a passive field scan.
  if (retainFailure(run)) return run.phase;
  if (run?.phase === "ready-submit") return run.phase;
  if (run?.action !== "fill") return "page-complete";
  return readyBefore.get(run.stopBefore) ?? "page-complete";
}

export function canRetryRun(run, options, reviewPending) {
  return (
    options.retry === true &&
    run &&
    !reviewPending &&
    ((!run.flow.snapshot().navigation &&
      ["cancelled", "blocked", "complete"].includes(run.flow.state)) ||
      (options.retryAfterValidation === true &&
        run.action === "next" &&
        options.action === "next" &&
        !run.submitted))
  );
}

export function reviewFailure(code) {
  const messages = {
    control_failure: "页面写入或回读失败，请检查。",
    answer_missing: "AI 没有返回这道题的有效回答，请重试。",
    answer_invalid: "AI 返回的答案无法用于这道题，请重试。",
    ai_unavailable: "AI 服务暂时不可用，请稍后重试。",
    context_changed:
      "页面或 Profile 未通过核对，已停止使用这次回答，请重新准备。",
    ai_rate_limited: "AI 调用额度暂时用完，请稍后重试。",
    unrecognized_question: "尚未获得可用回答，请补充或重试。",
    draft_unavailable: "文字草稿未生成，请重试。",
  };
  return {
    reason: messages[code] || "缺少作答所需的资料。",
    failure: !!messages[code],
    failureLabel:
      code === "control_failure"
        ? "填写失败"
        : messages[code]
          ? "未获得可用回答"
          : "",
  };
}

// A saved answer confirmed before the Profile's answer content changed comes
// back (answerProtocol 4) marked for confirmation: it is written as a
// preselection and waits for the person. Other answers do not carry the flag.
export function answerNeedsReview(answer, row, record, field) {
  return (
    !field ||
    answer.kind !== "answer" ||
    (answer.source === "saved" && answer.needsConfirmation === true) ||
    !matchesAnswerRequest(answer, field)
  );
}

const identity = (row) => [
  row.public.question,
  row.public.type,
  row.public.options,
  row.public.conditional,
];

// A reviewed field can lose placeholder/help text when the person answers it.
// Its current value and website validation determine completion, not that text.
export function reviewShape(row) {
  return stableStringify(identity(row));
}

// A pending answer can become stale when another choice makes the field required.
export function shape(row) {
  return stableStringify([
    ...identity(row),
    row.identityScope || "",
    row.public.required,
    ...requirementParts(row),
  ]);
}

export function automaticFillPolicy(root, reader, book = null) {
  const selector = JobsPlatformConfig.detect(
    root.ownerDocument || root,
  ).requiredOnlyAutofill;
  // Bindings and supplemental answers use the same scanner's requiredness.
  // Re-read for bindings so conditional changes are not frozen at run start.
  // A field the page's operator took over is theirs for the rest of the run.
  return (node, field = null) =>
    !book?.taken(node) &&
    (!selector ||
      !node.closest(selector) ||
      (
        field ||
        reader
          .scan()
          .find((row) => row.node === node || row.group?.includes(node))?.public
      )?.required === true);
}
