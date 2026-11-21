import { JobsControlFields } from "./control-fields.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { requestAnswerBatch } from "./request-answers.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { stableStringify } from "./stable-value.js";
import {
  independentApplication,
  independentQuestion,
} from "./answer-restrictions.js";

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
    independentApplication(root, reader) ||
    independentQuestion(row) ||
    !["checkbox", "custom-checkbox"].includes(row.public.type)
  )
    return;
  const [question] = JobsControlFields.describeQuestions([row.public], {
    root,
  });
  if (question.descriptionIncomplete) return;
  const field = {
    fieldId: question.id,
    question: question.question,
    type: question.type,
    required: question.required,
    description: question.description || row.description || "",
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
    const [answer] = await requestAnswerBatch({
      type: "jobs:account-consents",
      fields: [field],
    });
    if (
      !live() ||
      answer?.kind !== "answer" ||
      !matchesAnswerRequest(answer, field)
    )
      return;
    const current = reader.scan().find((item) => item.node === node);
    if (!current || current.public.filled) return;
    const [fresh] = JobsControlFields.describeQuestions([current.public], {
      root,
    });
    if (
      stableStringify({
        ...field,
        question: fresh.question,
        description: fresh.description || current.description || "",
        options: fresh.options || [],
      }) !== shape
    )
      return;
    // The ordinary writer owns the checkbox transaction from here; its click
    // can produce a browser-trusted input event without a person editing.
    node.removeEventListener("input", changed);
    await JobsFormPipeline.write(
      node,
      { value: answer.value },
      {
        root,
        ledger:
          JobsFormPipeline.ledgerFor(root) || JobsFormPipeline.ledger(root),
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
