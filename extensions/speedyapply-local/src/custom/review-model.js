import { isChoiceType } from "./field-input-type.js";
import { ledgerFor, fieldDecision } from "./field-ledger.js";
import { requirementParts } from "./field-description.js";
import { stableStringify } from "./stable-value.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";
import {
  applicationDialogIssues,
  completionIssues,
  completionIssueLabel,
  verificationIssue,
} from "./completion-issues.js";
export function reviewModel(
  own,
  {
    restingCheckbox,
    fieldShape,
    reviewMark,
    sameAnswer,
    chosenGlobal,
    withChinese,
    present,
    actionOf,
    keyAnswers,
  },
) {
  const { reader, root } = own;
  const pageOrder = JobsPlatformConfig.detect(
    root.ownerDocument || root,
  ).pageOrder;
  return (expand = false, render = true) => {
    const rows = own.rows(),
      items = [];
    let unresolved = 0,
      omitted = 0,
      filled = 0;
    const entries = [...own.items];
    if (pageOrder) {
      const order = new Map(rows.map((row, i) => [row.node, i]));
      entries.sort(
        ([a], [b]) =>
          (order.get(a) ?? rows.length) - (order.get(b) ?? rows.length),
      );
    }
    for (const [node, item] of entries) {
      const row = rows.find((row) => row.node === node),
        record =
          row && !restingCheckbox(row, item) ? reader.response(row) : null,
        incomplete = row && JobsControlFields.blocksCompletion(row.public);
      if (row && !own.busy) {
        const requirement = stableStringify(requirementParts(row));
        if (item.requirement !== requirement) {
          Object.assign(item, {
            requirement,
            fieldShape: fieldShape(row),
            reason: "题目要求已变化，请按当前说明重新确认",
            originalResponse: record?.response,
            source: "unknown",
            questionZh: "",
            answerZh: "",
            optionsZh: undefined,
            translation: undefined,
            evidence: [],
            intended: undefined,
            reconfirm: undefined,
            committedSignature: undefined,
            needsConfirmation: true,
            userAnswered: false,
            answerOrigin: undefined,
          });
          node.setAttribute("data-jobs-ai-review", reviewMark(item));
        }
      }
      item.members = row ? [node, ...(row.group || [])] : [node];
      item.observedAnswer ||= !!record || !!row?.public.filled;
      // A settled binding recorded this field appearing with its value.
      // Keep the blank card dormant only when the site withdraws the field
      // and that value changed.
      const reveal = item.record?.revealedBy;
      const controller =
        !row && reveal
          ? JobsControlFields.follow(
              rows,
              reveal.origin.node,
              reveal.origin.key,
            )
          : null;
      item.inactiveBlank =
        !!controller?.public.filled &&
        !controller.public.invalid &&
        reveal.value !== stableStringify(controller.raw) &&
        item.needsInput &&
        !item.observedAnswer &&
        !item.answerOrigin &&
        !item.intended?.length &&
        !reader.visible(node);
      if (item.inactiveBlank) {
        item.signature = null;
        item.schema = null;
        continue;
      }
      if ((!record && !item.omitted) || incomplete) unresolved++;
      if (!record && item.omitted) omitted++;
      // A write judged lost (a slow or background page) that later shows
      // exactly the answer chosen for it landed after all; it is not the
      // person's to supply.
      if (
        item.failure &&
        item.intended?.length &&
        record &&
        row &&
        !row.public.invalid &&
        !item.userAnswered &&
        !ledgerFor(root)?.taken(node) &&
        sameAnswer(record.response, item.intended)
      ) {
        item.failure = false;
        item.failureLabel = "";
        item.needsInput = false;
        item.error = "";
        item.reason = "";
        item.originalResponse = record.response;
        item.needsConfirmation = item.intendedConfirmation !== false;
        node.setAttribute("data-jobs-ai-review", reviewMark(item));
      }
      if (record && !incomplete) filled++;
      const response = record?.response,
        unchanged = response === item.originalResponse;
      // A failed choice may still show its old value after recovery.
      // Only a changed, committed choice counts as a page correction.
      const correctedChoice =
        item.failure &&
        record &&
        !unchanged &&
        !incomplete &&
        isChoiceType(row.public.type) &&
        !item.reconfirm &&
        !item.answerOrigin;
      item.responseChanged = !unchanged;
      // Read the committed website value, including widgets that signal a
      // change only by replacing a pill. Retire an error belonging to the
      // previous value without inventing a person-authored saved answer.
      const currentState =
        row &&
        stableStringify([row.raw, !!row.public.invalid, record?.response]);
      if (
        !own.busy &&
        item.pageState !== undefined &&
        currentState !== item.pageState &&
        record &&
        !row.public.invalid
      ) {
        item.error = "";
        item.needsInput = false;
        node.setAttribute("data-jobs-ai-review", reviewMark(item));
      }
      item.pageState = currentState;
      // "待你确认" names an answer on the page that awaits a check. A
      // missing or failed answer is for the person to supply instead, and
      // an answer the AI matched to the question needs no confirmation.
      const basis =
        item.needsConfirmation && response
          ? "待你确认"
          : {
              profile: "依据档案",
              saved: "已保存回答",
              history: "申请记录",
              default: "默认设置",
              suggestion: "AI 填写",
            }[item.source] || "待核对";
      const signature = row && own.signature(row);
      const schema =
        row &&
        stableStringify([
          row.public.question,
          row.public.type,
          row.public.options,
          row.public.conditional,
        ]);
      if (schema !== item.schema) {
        item.schema = schema;
        item.schemaVersion = (item.schemaVersion || 0) + 1;
      }
      // The 以后所有公司都这样答 choice the surfaces show is part of what
      // an answer is sent against: a surface that showed another choice
      // (one changed on the page or elsewhere since) is refused as stale
      // and shown the current one, so a missing scope withdraws only a
      // choice the person saw.
      const scope = chosenGlobal(node, item) ? "global" : "";
      if (signature !== item.signature || scope !== item.scopeShown) {
        item.signature = signature;
        item.scopeShown = scope;
        item.version = (item.version || 0) + 1;
      }
      let editor;
      if (
        row &&
        reader.apply &&
        row.public.supported &&
        row.public.question === item.question
      ) {
        const kind = row.public.type,
          options = row.public.options?.filter(
            (option) => option.value && option.label,
          );
        if (isChoiceType(kind) && options?.length)
          editor = {
            kind:
              kind === "select-multiple"
                ? "multiple"
                : options.length <= 4
                  ? "buttons"
                  : "select",
            options: withChinese(options, item.optionsZh),
            value: kind === "search-choice" ? row.raw[0] || "" : row.raw,
          };
        else if (isChoiceType(kind) && reader.readOptions)
          editor = { kind: "options", value: "" };
        else if (["checkbox", "custom-checkbox"].includes(kind))
          editor = {
            kind: "buttons",
            options: [
              { value: true, label: "是" },
              { value: false, label: "否" },
            ],
            value:
              item.needsInput && !item.userAnswered ? null : row.raw === true,
          };
        else if (
          [
            "text",
            "textarea",
            "email",
            "tel",
            "url",
            "number",
            "date",
            "month",
            "search",
          ].includes(kind)
        )
          editor = {
            kind: kind === "textarea" ? "textarea" : "text",
            inputType: kind,
            value: row.raw,
          };
        if (editor)
          Object.assign(editor, {
            version: item.version,
            schemaVersion: item.schemaVersion,
            valid: !!record && !row.public.invalid,
            disabled: own.confirming || !own.onConfirm,
            ...(scope ? { scope: "global" } : {}),
          });
      }
      items.push({
        id: item.id,
        fieldId: row?.public.id,
        ...(item.translation ? { canTranslate: true } : {}),
        empty: !response,
        question: [
          item.questionZh || item.question,
          row?.public.conditional?.parentAnswer,
        ]
          .filter(Boolean)
          .join(" · "),
        originalQuestion: item.question,
        ...(row?.reviewDescription &&
        row.reviewDescription !== item.question &&
        row.reviewDescription !== item.questionZh
          ? { description: row.reviewDescription }
          : {}),
        evidence: item.evidence,
        ...(item.source === "saved" && item.needsConfirmation
          ? { savedAnswerConfirmation: true }
          : {}),
        ...(["employment_review", "salary_review"].includes(item.source) &&
        unchanged
          ? { showReason: true }
          : {}),
        // Only a value that was already there and then changed is news;
        // filling a blank or answering in this card is not. A withdrawn
        // all-companies answer the website still holds is named first.
        reason:
          (!scope && item.scopeNotice) ||
          (unchanged
            ? item.reason
            : item.answerOrigin
              ? ""
              : item.originalResponse === undefined
                ? "已在网页填写，请核对"
                : "网页答案已变化，请核对当前内容"),
        // Shown on every surface, also where reasons are not.
        ...(!scope && item.scopeNotice
          ? { scopeNotice: item.scopeNotice }
          : {}),
        answer: response
          ? (unchanged && item.answerZh) ||
            { Yes: "是", No: "否" }[response] ||
            response
          : node.isConnected
            ? item.omitted
              ? "无需填写"
              : item.failure
                ? item.failureLabel || "填写失败"
                : "待补充"
            : "控件已变化，请检查",
        source:
          item.answerOrigin === "agent" || item.answerOrigin === "page-tool"
            ? "AI 补答"
            : item.userAnswered
              ? "你的回答"
              : response && !unchanged
                ? "已手动修改"
                : basis,
        reviewState:
          !row ||
          incomplete ||
          item.error ||
          (!record && !(item.omitted && !row.public.required)) ||
          (!correctedChoice &&
            item.committedSignature !== signature &&
            (item.needsConfirmation || !unchanged))
            ? "pending"
            : "ready",
        editor,
        // An optional question can be settled blank (保持留空).
        ...(editor &&
        !record &&
        !row.public.required &&
        row.public.requiredKnown !== false &&
        !row.public.invalid
          ? { canKeepBlank: true }
          : {}),
        error:
          item.error ||
          (incomplete &&
            !row.public.invalid &&
            (item.source === "known_answer_review" && unchanged
              ? item.reason
              : completionIssueLabel({
                  reason: row.public.completion,
                  why: fieldDecision(row.node)?.reason,
                }))) ||
          "",
      });
    }
    for (const [index, item] of own.summary.entries())
      items.push({
        id: "summary-" + index,
        question: item.questionZh || item.question,
        originalQuestion: item.question,
        answer: item.answerZh || item.answer,
        reason: item.reasonZh || "",
        ...(item.sourceUrls?.length ? { sourceUrls: item.sourceUrls } : {}),
        source: "提交前核对的草稿",
        reviewState: "pending",
        error: "",
      });
    own.recovery.save(rows, own.items);
    // Confirmation waits for manual writes; whole-page validation still owns navigation.
    const dialog = JobsPlatformConfig.applicationDialog?.(root);
    own.canConfirm = !dialog && !own.confirming && !!own.onConfirm;
    if (own.hidden || !render) return rows;
    // Fields outside this card that still hold the page (a filled but
    // invalid control, a required blank) are named, so the person can see
    // why continuing would stop instead of an all-ready card that waits.
    const outside = own.onConfirm
      ? rows.filter(
          (row) =>
            !own.items.has(row.node) &&
            (row.public.invalid || (row.public.required && !row.public.filled)),
        )
      : [];
    // Their edits refresh the card like its own fields.
    own.blocking = outside.flatMap((row) => [row.node, ...(row.group || [])]);
    present(own, {
      id: own.id,
      title: own.summary.length
        ? "提交前核对草稿"
        : filled || omitted
          ? `AI 补填 · ${filled} 项${omitted ? ` · 留空 ${omitted} 项` : ""}${unresolved ? ` · 待补 ${unresolved} 项` : ""}`
          : items.length
            ? `需要你补充 · ${items.length} 项`
            : // Nothing to answer: the review is the step itself.
              actionOf(own) === "submit"
              ? "确认提交申请"
              : "确认这一步",
      // Fields outside the card are listed from `blockers`; the line only
      // carries what the list cannot say.
      status:
        own.confirmationError ||
        (own.summary.length
          ? "统一检查这些草稿；需修改前面步骤时可先返回。"
          : own.status),
      action: actionOf(own),
      advanceOnAnswer:
        own.advanceOnAnswer && !own.summary.length && !own.confirmationError,
      canConfirm: own.canConfirm,
      blockers: [
        ...applicationDialogIssues(dialog),
        ...(own.verificationPending ? [verificationIssue] : []),
        ...completionIssues(
          rows,
          JobsControlFields.blocksCompletion,
          fieldDecision,
        ),
      ],
      items,
      keyAnswers: keyAnswers(own, rows, items),
      expand,
    });
    return rows;
  };
}
