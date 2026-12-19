import { optionalBlank } from "./completion-issues.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { shape } from "./automatic-field-policy.js";

// Compare only fields observed before this upload. A user's edit always wins.
export function resumeEmployment({
  profile,
  reader,
  book,
  canFill,
  operation,
  root,
  current,
}) {
  const employmentReview = new WeakMap();
  let resumeEmploymentFields = [];
  async function captureResumePrefill(upload) {
    const before = profile?.jobData?.length
      ? reader
          .scan()
          .filter(
            (row) =>
              row.writable &&
              optionalBlank(row.public) &&
              ["text", "textarea"].includes(row.public.type) &&
              JobsProfileAnswers.classify(row.public.question, row)
                ?.currentOnly,
          )
      : [];
    const uploaded = await upload();
    if (uploaded && !uploaded.hold) resumeEmploymentFields = before;
    return uploaded;
  }
  // A parser can populate fields after acknowledging the attachment.
  // Reconcile on settled readback, before asking for a submit reservation.
  async function reconcileResumeEmployment() {
    const fields = resumeEmploymentFields;
    resumeEmploymentFields = [];
    let changed = false;
    for (const initial of fields) {
      const row = reader.read(initial);
      if (!row || shape(row) !== shape(initial)) continue;
      const { node } = row;
      const response = reader.response(row)?.response;
      if (
        !optionalBlank({ ...row.public, filled: false }) ||
        book.peek(node)?.state === "decided" ||
        node.ownerDocument.activeElement === node ||
        !canFill(node, row.public) ||
        !JobsProfileAnswers.isFormerEmploymentAnswer(
          row.public.question,
          response,
          profile,
          row,
        )
      )
        continue;
      const answer = JobsProfileAnswers.resolve(row.public.question, profile, {
        ...initial.public,
        ...initial.answerContext,
      });
      if (!answer?.answer && answer?.reason !== "optional_skipped") continue;
      const prior = node.value;
      const outcome = await operation.write(() =>
        JobsFormPipeline.write(
          node,
          { value: answer.answer },
          {
            ledger: book,
            root,
            decider: "rule",
            source: "resume-prefill",
            replace: true,
            canProceed: () =>
              current() &&
              (node.value === prior || node.value === answer.answer),
          },
        ),
      );
      changed ||= outcome.ok;
    }
    return changed;
  }
  function pendingEmploymentReview(action, stopBefore) {
    if (
      !(
        action === "submit" ||
        (action === "fill" && stopBefore === "submit")
      ) ||
      !profile?.jobData?.length
    )
      return [];
    return reader.scan().filter((row) => {
      const response = reader.response(row)?.response;
      return (
        employmentReview.get(row.node) !== response &&
        JobsProfileAnswers.isFormerEmploymentAnswer(
          row.public.question,
          response,
          profile,
          row,
        )
      );
    });
  }

  return {
    captureResumePrefill,
    reconcileResumeEmployment,
    pendingEmploymentReview,
    markForReview(row) {
      employmentReview.set(row.node, null);
    },
    confirm(rows, accepted) {
      for (const node of accepted) {
        if (!employmentReview.has(node)) continue;
        const row = rows.find((item) => item.node === node);
        employmentReview.set(node, reader.response(row)?.response);
      }
    },
    clearPrefill() {
      resumeEmploymentFields = [];
    },
  };
}
