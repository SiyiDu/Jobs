import { JobsControlFields } from "./control-fields.js";
import { shape } from "./automatic-field-policy.js";
import { recordCorpusOptions } from "./corpus-observations.js";
import { FIELD_DESCRIPTION_LIMIT } from "./field-description.js";
import { stableStringify } from "./stable-value.js";

const choicesKey = (options) =>
  stableStringify(options.map(({ label }) => label).sort());
const urlConstraint =
  "This input accepts one absolute URL as its entire value.";

// A search can replace its candidates while writing the model's chosen label.
// Re-answer that new list in the next batch; never replay an unchanged failed click.
export function handleAnswerWriteFailure(
  row,
  field,
  answer,
  reason,
  { book, note, leave },
) {
  const record = book.entry(row),
    options = row.public.options || [],
    chosen = [answer.value]
      .flat()
      .map(
        (value) =>
          field.options.find((option) => option.value === value)?.label ??
          value,
      );
  if (
    JobsControlFields.choiceTypes.includes(row.public.type) &&
    row.public.question === field.question &&
    (row.description || "") === (field.description || "") &&
    !row.public.filled &&
    row.public.commitState !== "unconfirmed" &&
    !record.taken &&
    options.length &&
    chosen.some((label) => !options.some((option) => option.label === label)) &&
    !record.choiceAttempts?.has(choicesKey(options))
  ) {
    record.aiTried = false;
    record.choiceRetry = shape(row);
    note("auto_answer_obsolete", row.node, "options_changed_during_write");
    return;
  }
  note("auto_value_not_kept", row.node, reason.slice(0, 120));
  leave(row, "AI answer not kept: " + reason, {
    questionZh: answer.questionZh,
    answerZh: answer.answerZh,
    intended: chosen,
    intendedConfirmation: answer.needsConfirmation !== false,
    failure: true,
    failureLabel: "填写失败",
    reason: "答案已生成，但网页没有保留填写结果，请重试。",
  });
}
// Capture a bounded batch from current controls, after reading exact choices.
export async function prepareAnswerBatch(
  candidates,
  {
    book,
    reader,
    binding,
    operation,
    current,
    assertCurrent,
    isChoice,
    leave,
    note,
    // The direct path: what the page's structure says about a field, and one
    // more look at a list that had not loaded.
    extras = undefined,
    retryOptions = false,
  },
) {
  let submitted = [];
  for (let row of candidates) {
    const record = book.entry(row),
      observedChoices = record.choiceRetry === shape(row);
    record.aiTried = true;
    record.choiceRetry = null;
    // A decided value that is gone again is the person's to check.
    if (book.peek(row.node).state === "decided") {
      leave(row, "Decided value missing");
      continue;
    }
    let options =
      row.public.options?.filter((option) => option.value && option.label) ||
      [];
    if (
      isChoice(row) &&
      JobsControlFields.component(row.node) &&
      !observedChoices
    ) {
      await binding();
      options = await operation.write(() =>
        reader.readOptions(row, current, book.peek(row.node)?.hint || {}),
      );
      row = reader.scan().find((item) => item.node === row.node);
      if (!row || row.public.filled) {
        note("auto_answer_obsolete", row?.node, "options_changed");
        continue;
      }
    }
    assertCurrent();
    recordCorpusOptions(
      row.node,
      options.map((option) => option.label),
    );
    if (row.descriptionIncomplete) {
      note(
        "auto_unhandled_control",
        row.node,
        "Field description exceeds limit",
      );
      leave(row, "题目说明过长，无法完整核验");
      continue;
    }
    // Empty search results need a verified query before a native option exists.
    const search =
      !options.length &&
      ["combobox", "search-choice"].includes(row.public.type);
    if (isChoice(row) && !options.length && !search) {
      // The options are an input the page still owes; read them once more
      // before the question is the person's.
      if (retryOptions && !record.optionsRetried) {
        record.optionsRetried = true;
        record.aiTried = false;
        note("auto_options_retry", row.node, "No exact options");
        continue;
      }
      note("auto_unhandled_control", row.node, "No exact options");
      leave(row, retryOptions ? "unsupported_control" : "No exact options");
      continue;
    }
    if (isChoice(row)) {
      record.choiceAttempts ||= new Set();
      record.choiceAttempts.add(choicesKey(options));
    }
    const description = [
      row.description,
      row.public.type === "url" && urlConstraint,
    ]
      .filter(Boolean)
      .join("\n");
    submitted.push({
      row,
      shape: shape(row),
      field: {
        fieldId: row.public.id,
        question: row.public.question,
        type: search
          ? "search-choice"
          : row.public.type === "search-choice"
            ? "combobox"
            : row.public.type,
        required: row.public.required,
        options,
        description:
          description.length <= FIELD_DESCRIPTION_LIMIT
            ? description
            : row.description,
        ...(extras?.(row, record) || {}),
      },
    });
  }
  const fresh = reader.scan();
  submitted = submitted.filter((item) => {
    const row = fresh.find((candidate) => candidate.node === item.row.node);
    if (row && !row.public.filled && shape(row) === item.shape) return true;
    if (row && !row.public.filled) book.entry(row).aiTried = false;
    note(
      "auto_answer_obsolete",
      row?.node,
      row?.public.filled ? "already_filled" : "control_changed",
    );
    return false;
  });
  for (const item of submitted.slice(30)) book.entry(item.row).aiTried = false;
  submitted = submitted.slice(0, 30);
  return submitted;
}
