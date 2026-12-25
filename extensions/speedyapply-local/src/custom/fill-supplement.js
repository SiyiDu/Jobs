import {
  isCoverLetter,
  isDraftField,
  isTranscript,
  wantsDocument,
  usableDocument,
} from "./application-documents.js";
import { jobsPdfFileFromBase64, uploadPdf } from "./pdf-upload.js";
import { requestAnswerBatch } from "./request-answers.js";
import { searchAnswerSpec } from "./search-answer.js";
import { isChoiceType } from "./field-input-type.js";
import { JobsControlFields } from "./control-fields.js";
import {
  prepareAnswerBatch,
  handleAnswerWriteFailure,
} from "./prepare-answers.js";
import { captureFormDocument } from "./form-context.js";
import { JobsOperator } from "./operator-state.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { shape, answerNeedsReview } from "./automatic-field-policy.js";
import { sameValue } from "./stable-value.js";

// An omitted field becomes eligible again if another answer makes it required.
export function needsSupplement(row, record, profile) {
  const requested = isTranscript(row)
    ? !!profile.transcriptData?.transcriptBase64 &&
      !!profile.transcriptData?.fileName &&
      wantsDocument(row)
    : isDraftField(row)
      ? wantsDocument(row)
      : JobsControlFields.needsAnswer({ ...row.public, required: true });
  return (
    requested &&
    !record?.card &&
    (record?.state === "omitted" ? row.public.required : !record?.aiTried)
  );
}
export function fillSupplement({
  pageOrder,
  profile,
  resolveOpenedMenus,
  current,
  book,
  reader,
  operation,
  assertCurrent,
  root,
  drafts,
  note,
  onHold,
  flow,
  setMessage,
  stamp,
  binding,
  unchanged,
  leave,
  canFill,
  toCard,
}) {
  async function attachDocument(row, expected, draft = null) {
    const node = row.node;
    const decider = draft ? "ai" : "rule";
    const { base64, fileName } = draft
      ? draft.answer.documentPdf || {}
      : {
          base64: profile.transcriptData.transcriptBase64,
          fileName: profile.transcriptData.fileName,
        };

    const allowed = () => {
      if (
        !current() ||
        !node.isConnected ||
        node.files?.length ||
        book.taken(node)
      )
        return false;
      const live = reader.read(row);
      return (
        live?.node === node &&
        shape(live) === expected &&
        (draft ? isDraftField(live) : isTranscript(live)) &&
        wantsDocument(live)
      );
    };
    if (!allowed()) return;
    book.claim(node, decider);
    try {
      if (!base64 || !fileName) throw Error();
      const file = jobsPdfFileFromBase64(base64, fileName);
      const result = await operation.write(() =>
        uploadPdf(node, file, allowed, {
          canProceed: () => current() && !book.taken(node),
          signal: operation.signal,
        }),
      );
      assertCurrent();
      await JobsFormPipeline.quiet(root);
      assertCurrent();
      const after = reader.read(row);
      const attachmentCurrent = result?.attachmentCurrent;
      if (
        result?.hold ||
        !(attachmentCurrent ? attachmentCurrent() : node.files?.[0] === file) ||
        !after?.public.filled ||
        after.public.invalid ||
        after.public.commitState === "unconfirmed"
      )
        throw Error();
      if (draft && drafts && JobsOperator?.read().mode === "person")
        await drafts.add(
          {
            ...draft.field,
            question: row.public.question,
            type: "file",
          },
          after,
          {
            ...draft.answer,
            questionZh: isCoverLetter(row)
              ? "求职信 PDF"
              : draft.answer.questionZh || row.public.question,
            answerZh: "",
          },
          attachmentCurrent,
        );
      assertCurrent();
      book.decide(node, decider);
      note("auto_field_applied", node, draft ? "draft" : "transcript");
    } catch {
      assertCurrent();
      book.abstain(node, decider, "control_failure");
      const hold = {
        reason: "document_upload_unconfirmed",
        phase: "complete-manually",
        cause: {
          detail: draft
            ? "PDF 未能生成或确认上传，请检查附件。"
            : "未能确认成绩单上传，请检查附件。",
        },
      };
      onHold(hold);
      note("auto_fill_held", node, hold.reason);
    }
  }
  // Request one bounded batch and commit each answer through the shared ledger.
  async function applySupplement(submitted) {
    // Shared page text is model input; freshness is checked per field below.
    const form = captureFormDocument(root, reader, submitted, book);
    const initial = new Map(
      submitted.map((item) => [item.field.fieldId, item]),
    );
    for (const { row } of submitted) note("auto_luna_requested", row.node);
    flow.move("resolving");
    setMessage("ai-thinking");
    const documentUploads = submitted
      .filter((item) => item.documentDraft && item.row.public.type === "file")
      .map(({ field, row }) => ({
        fieldId: field.fieldId,
        title: isCoverLetter(row) ? "Cover Letter" : "",
      }));
    const answers = await requestAnswerBatch(
      {
        type: "jobs:auto-answers",
        profileStamp: stamp,
        ...(documentUploads.length ? { documentUploads } : {}),
        fields: submitted.map((item) => item.field),
        formDocument: form,
        jobTitle: (
          document.querySelector('h1,[data-automation-id="jobTitleHeading"]')
            ?.textContent || document.title
        )
          .trim()
          .slice(0, 500),
      },
      (usage) => note("auto_answer_batch", null, JSON.stringify(usage)),
    ).catch(async (error) => {
      await binding();
      const reason = error.answerFailure;
      for (const previous of submitted) {
        if (!previous.field.required) continue;
        const row = await unchanged(previous.row, previous.shape);
        if (row) {
          if (reason === "transport")
            leave(row, "other", {
              failure: true,
              reason: "回答请求连接中断，请重试。",
            });
          else leave(row, reason);
        }
      }
      throw Object.assign(error, { answerRequestFailed: true });
    });
    await binding();
    flow.move("writing");
    setMessage("ai-filling");
    // Oracle closes each picker before continuing. Other adapters keep
    // searches last in case a popup hides the rest of the form.
    const search = (answer) =>
      initial.get(answer.fieldId).field.type === "search-choice";
    if (pageOrder) {
      const order = new Map(
        submitted.map(({ field }, i) => [field.fieldId, i]),
      );
      answers.sort((a, b) => order.get(a.fieldId) - order.get(b.fieldId));
    } else answers.sort((a, b) => Number(search(a)) - Number(search(b)));
    for (const answer of answers) {
      const rationale =
        answer.interruptionReason ||
        (answer.kind === "draft" ? "draft" : "ai_answer");
      const previous = initial.get(answer.fieldId);
      const translation =
        answer.requestBinding && answer.translationJob
          ? { requestId: answer.translationJob, fieldId: answer.fieldId }
          : undefined;
      // Site updates can finish the original fill while AI is pending; keep
      // that result. Trusted user edits still stop via assertCurrent.
      const row = await unchanged(previous.row, previous.shape);
      if (!row) {
        book.entry(previous.row).aiTried = false;
        continue;
      }
      const record = book.entry(row);
      // The service can recover a confirmed answer for this question. A
      // generated option or amount cannot resolve the ambiguous Profile match.
      if (
        record.salaryReview &&
        answer.source !== "saved" &&
        record.hint?.shape === previous.shape &&
        sameValue(record.salaryReview.options, previous.field.options)
      ) {
        const wrongPeriod =
          record.salaryReview.reason === "salary_period_mismatch";
        leave(row, wrongPeriod ? "missing_fact" : "answer_unknown", {
          source: "salary_review",
          questionZh: answer.questionZh,
          optionsZh: answer.optionsZh,
          translation,
          reason:
            previous.field.type === "number"
              ? "这题只接受一个数字，请确认要填写的薪资金额。"
              : wrongPeriod
                ? "当前档案没有与这道题同周期的薪资，请确认适用的档位。"
                : "当前档案的薪资与网页选项无法唯一对应，请确认适用的选项。",
        });
        continue;
      }
      if (answer.kind === "unknown") {
        const knownAnswer =
          previous.field.matchValue && !answer.interruptionReason;
        leave(row, answer.interruptionReason || "answer_unknown", {
          source: knownAnswer ? "known_answer_review" : undefined,
          questionZh: answer.questionZh,
          optionsZh: answer.optionsZh,
          translation,
          reason: knownAnswer
            ? "档案答案已确定，暂未匹配到可确认的网页选项"
            : answer.reasonZh || answer.reason,
        });
        continue;
      }
      if (!["answer", "draft"].includes(answer.kind)) {
        leave(row, "answer_invalid");
        continue;
      }
      // An empty suggestion is no answer, even if it includes a reason
      // or a confirmation flag. Keep false and zero as real answers.
      if (
        answer.value == null ||
        (typeof answer.value === "string" && !answer.value.trim()) ||
        (Array.isArray(answer.value) && !answer.value.length)
      ) {
        leave(row, "answer_missing");
        continue;
      }
      if (
        isChoiceType(row.public.type) &&
        previous.field.type !== "search-choice"
      ) {
        const values =
          row.public.type === "select-multiple" ? answer.value : [answer.value];
        if (
          !Array.isArray(values) ||
          values.some(
            (value) =>
              !previous.field.options.some((option) => option.value === value),
          )
        ) {
          leave(row, "answer_invalid");
          continue;
        }
      }
      if (
        (answer.kind === "draft" &&
          !["text", "textarea"].includes(previous.field.type)) ||
        !matchesAnswerRequest(answer, previous.field)
      ) {
        leave(row, "answer_invalid", { questionZh: answer.questionZh });
        continue;
      }
      if (previous.documentDraft) {
        if (
          !isDraftField(row) ||
          !wantsDocument(row) ||
          !canFill(row.node, row.public)
        )
          continue;
        if (
          !usableDocument(answer, row) ||
          (row.public.type === "file" && !answer.documentPdf)
        ) {
          leave(row, "draft_unavailable");
          continue;
        }
        if (row.public.type === "file") {
          await attachDocument(row, previous.shape, {
            field: previous.field,
            answer,
          });
          continue;
        }
      }
      const searchSpec = searchAnswerSpec(
        answer,
        previous.field,
        profile,
        row.public.component,
      );
      if (previous.field.type === "search-choice" && !searchSpec) {
        leave(row, "control_failure");
        continue;
      }
      const needsConfirmation = answerNeedsReview(
        answer,
        row,
        record,
        previous.field,
      );
      const outcome = await operation.write(() =>
        JobsFormPipeline.write(
          row.node,
          searchSpec ? { specs: [searchSpec] } : { value: answer.value },
          {
            ledger: book,
            root,
            decider: "ai",
            source: "ai:" + answer.source,
            reason: rationale,
            canProceed: current,
          },
        ),
      );
      assertCurrent();
      const after = outcome.ok ? outcome.readback(reader) : reader.read(row);
      // Changed candidates get a fresh answer; one field never stops the others.
      if (!outcome.ok || !after) {
        handleAnswerWriteFailure(
          after || reader.field(record.node) || row,
          previous.field,
          { ...answer, needsConfirmation, translation },
          outcome.reason || "value not kept",
          { book, note, leave },
        );
        continue;
      }
      note("auto_field_applied", after.node, answer.kind);
      const deferredDraft =
        !!drafts &&
        (previous.documentDraft || answer.kind === "draft") &&
        matchesAnswerRequest(answer, previous.field) &&
        JobsOperator?.read().mode === "person";
      if (deferredDraft) {
        try {
          await drafts?.add(
            previous.documentDraft
              ? {
                  ...previous.field,
                  question: row.public.question,
                  type: row.public.type,
                }
              : previous.field,
            after,
            previous.documentDraft
              ? { ...answer, questionZh: "求职信", answerZh: "" }
              : answer,
          );
          assertCurrent();
        } catch {
          leave(after, "control_failure", {
            questionZh: answer.questionZh,
          });
          continue;
        }
        continue;
      }
      toCard(after, {
        reason: answer.reasonZh || answer.reason,
        source: answer.source,

        questionZh: answer.questionZh,
        answerZh: answer.answerZh,
        optionsZh: answer.optionsZh,
        translation,
        needsConfirmation,
        ...(answer.source === "saved" &&
        answer.needsConfirmation === true &&
        typeof answer.savedKey === "string"
          ? {
              reconfirm: {
                savedKey: answer.savedKey,
                value: answer.value,
              },
            }
          : {}),
      });
      if (needsConfirmation) note("auto_answer_needs_confirmation", after.node);
      JobsAnswerMemory?.remember(after.public.question, after.node, {
        requireReview: true,
        learn: !previous.documentDraft && answer.source === "suggestion",
      });
    }
    // Late site validation of the written answers decides review below.
    await JobsFormPipeline.quiet(root);
    assertCurrent();
  }

  async function attachTranscript(row) {
    const expected = shape(row);
    book.entry(row).aiTried = true;
    await binding();
    flow.move("writing");
    await attachDocument(row, expected);
  }
  async function supplement(candidates) {
    for (const row of candidates)
      note("auto_gap_stable", row.node, row.public.type);
    const menu = {
      blocked: (node) =>
        candidates.some(
          ({ node: other }) =>
            other !== node &&
            other.isConnected &&
            other.closest('[aria-hidden="true"], [inert]'),
        ),
      release: null,
    };
    try {
      const submitted = await prepareAnswerBatch(candidates, {
        menu,
        book,
        reader,
        binding,
        operation,
        current,
        assertCurrent,
        leave,
        note,
      });
      if (submitted.length && !(await resolveOpenedMenus(submitted)))
        await applySupplement(submitted);
    } finally {
      if (menu.release) {
        if (current()) await operation.write(menu.release);
        else await menu.release(current);
      }
    }
  }
  return { attachTranscript, supplement };
}
