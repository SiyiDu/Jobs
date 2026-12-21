import { ledgerFor } from "./field-ledger.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { requestAnswerBatch } from "./request-answers.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { optionalBlank } from "./completion-issues.js";
import { stableStringify } from "./stable-value.js";

export async function requestAccountConsent(field) {
  const [answer] = await requestAnswerBatch({
    type: "jobs:account-consents",
    fields: [field],
  }).catch((error) => {
    if (error.answerFailure === "context_changed") throw error;
    return [];
  });
  return answer;
}

// Only the declared checkbox goes to the ordinary answer service. Account
// inputs, their values, and the surrounding account form are never serialized.
export async function fillAccountConsent(node, canProceed) {
  const root = node.closest("form") || node.ownerDocument.body;
  const reader = JobsControlFields.create(node.ownerDocument, () => root);
  const row = reader.scan().find((item) => item.node === node);
  if (
    !row ||
    row.public.filled ||
    !row.public.supported ||
    !["checkbox", "custom-checkbox"].includes(row.public.type)
  )
    return;
  const [question] = JobsControlFields.describeQuestions([row.public], {
    root,
  });
  if (question.descriptionIncomplete) {
    if (optionalBlank(row.public)) return;
    return { node, reason: "请核对网页上的完整说明" };
  }
  const field = {
    fieldId: question.id,
    question: question.question,
    type: question.type,
    required: question.required,
    description: question.description || row.description || "",
    ...(row.public.section ? { section: row.public.section } : {}),
    options: question.options || [],
  };
  const shape = stableStringify(field);
  let edited = false;
  const changed = (event) => {
    if (event.isTrusted) edited = true;
  };
  node.addEventListener("input", changed);
  const live = () => canProceed() && node.isConnected && !edited;
  try {
    if (!live()) return;
    const answer = await requestAccountConsent(field);
    if (!live()) return;
    const current = reader.scan().find((item) => item.node === node);
    if (!current || current.public.filled) return;
    const [fresh] = JobsControlFields.describeQuestions([current.public], {
      root,
    });
    if (
      stableStringify({
        ...field,
        question: fresh.question,
        ...(current.public.section ? { section: current.public.section } : {}),
        description: fresh.description || current.description || "",
        options: fresh.options || [],
      }) !== shape
    )
      return;
    const requiredDeclined =
      current.public.required &&
      answer?.kind === "answer" &&
      answer.value === false;
    if (
      answer?.kind !== "answer" ||
      typeof answer.value !== "boolean" ||
      !matchesAnswerRequest(answer, field) ||
      requiredDeclined
    ) {
      if (optionalBlank(current.public)) return;
      return {
        node,
        reason: requiredDeclined
          ? "已保存的选择是「否」，此页要求勾选才能继续。"
          : answer?.reasonZh || "请核对这一项并选择",
        questionZh: answer?.questionZh,
      };
    }
    // The ordinary writer owns the checkbox transaction from here; its click
    // can produce a browser-trusted input event without a person editing.
    node.removeEventListener("input", changed);
    await JobsFormPipeline.write(
      node,
      { value: answer.value },
      {
        root,
        ledger: ledgerFor(root) || JobsFormPipeline.ledger(root),
        decider: "ai",
        source: "ai:" + answer.source,
        reason: "account_consent",
        canProceed: live,
      },
    );
  } finally {
    node.removeEventListener("input", changed);
  }
}

// Account steps expose only explicitly declared checkboxes to the ordinary
// versioned review editor. Credentials and other account inputs have no card.
export function reviewAccountConsents(pending, current, continued, action) {
  if (!pending.length || !JobsAIReview?.add || !current()) return false;
  const root =
    pending[0].node.closest("form") || pending[0].node.ownerDocument.body;
  const targets = new Set(pending.map((entry) => entry.node));
  const full = JobsControlFields.create(root.ownerDocument, () => root, {
    write: true,
  });
  const reader = {
    ...full,
    scan: () => full.scan(targets).filter((row) => targets.has(row.node)),
    apply: (row, value, live, opts) =>
      full.apply(
        row,
        value,
        () => current() && targets.has(row.node) && live(),
        opts,
      ),
  };
  const rows = reader.scan();
  if (rows.length !== pending.length) return false;
  for (const entry of pending) {
    const row = rows.find((r) => r.node === entry.node);
    JobsAIReview.add(root, reader, row, {
      source: "unknown",
      needsConfirmation: true,
      needsInput: true,
      reason: entry.reason,
      questionZh: entry.questionZh,
      defer: true,
    });
  }
  JobsAIReview.ready(async (_nodes, dispose) => {
    if (!current()) {
      dispose();
      return false;
    }
    const fresh = reader.scan();
    if (
      fresh.length !== targets.size ||
      fresh.some(
        (row) =>
          row.public.invalid || (row.public.required && !row.public.filled),
      )
    )
      throw Error("请先核对待确认的条款");
    dispose();
    await continued();
    return true;
  }, action);
  return true;
}
