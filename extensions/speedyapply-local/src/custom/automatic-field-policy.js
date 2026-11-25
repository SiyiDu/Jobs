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
  "profile-unavailable",
  "review-unconfirmed",
]);
const retainFailure = (run) =>
  submissionStopPhases.has(run?.phase) ||
  (retainedFailurePhases.has(run?.phase) &&
    run.controller?.signal.reason !== "manual_navigation");
export const stoppedPhases = new Set([
  ...submissionStopPhases,
  "human-verification",
  "email-verification",
  ...validationPhases,
  "complete-manually",
  "review-unconfirmed",
  "unsupported-fields",
  "plugin-error",
  "page-complete",
  "ready-submit",
  "ready-next",
  "autofill-complete",
  "review-icims-profile-update",
  "review-icims-profile-registration",
]);

export function retainRunFailure(run, message) {
  return retainFailure(run) &&
    [
      "page-complete",
      "autofill-complete",
      "ready-next",
      "ready-submit",
    ].includes(message)
      "review-icims-profile-update",
      "review-icims-profile-registration",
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
  if (review) return "ai-review";
  const { phase } = JobsControlFields.create(document, () => root).state();
  return [
    "site-error",
    ...validationPhases,
    "human-verification",
    "email-verification",
    "unsupported-fields",
  ].includes(phase)
    ? phase
    : "plugin-error";
}

// A complete page whose click the person's settings left to them names that
// click; otherwise (a manual fill, a failed automatic click) it names neither.
export function readyPhase(run) {
  // Complete fields cannot resolve a failed operation. A new run or an
  // observed manual continuation owns recovery, never a passive field scan.
  if (retainFailure(run)) return run.phase;
  if (run?.phase === "ready-submit") return run.phase;
  if (run?.action !== "fill") return "page-complete";
  if (run.stopBefore === "submit") return "ready-submit";
  if (run.stopBefore === "next") return "ready-next";
  return "page-complete";
}
  if (run.stopBefore === "update-profile") return "review-icims-profile-update";
  if (run.stopBefore === "register-profile")
    return "review-icims-profile-registration";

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
    ai_rate_limited: "AI 调用额度暂时用完，请稍后重试。",
    unrecognized_question: "尚未获得可用回答，请补充或重试。",
    draft_unavailable: "文字草稿未生成，请重试。",
  };
  // Left unwritten while the page was not ready: still the person's to fill.
  const pending = {
    readiness_timeout: "页面一直没有稳定，插件没有写这道题，请手动填写。",
    page_unconfirmed:
      "前面有答案网站还没确认保存，插件暂停写入这道题。请先在网页上检查前面的题。",
  };
  return {
    reason: messages[code] || pending[code] || "缺少作答所需的资料。",
    failure: !!messages[code],
    failureLabel:
      code === "control_failure"
        ? "填写失败"
        : messages[code]
          ? "未获得可用回答"
          : "",
  };
}

// Unsettled gaps are shown without writing answers or weakening navigation.
// An earlier answer whose save the site never confirmed holds every later
// write (Ashby): name that rather than a readiness timeout.
export async function gapReason(reader, canProceed, assertCurrent) {
  assertCurrent();
  const saved = await reader.verify(canProceed);
  assertCurrent();
  return saved ? "readiness_timeout" : "page_unconfirmed";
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

// Pending automatic answers still expire when their instructions change.
export function shape(row) {
  return stableStringify([...identity(row), ...requirementParts(row)]);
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
