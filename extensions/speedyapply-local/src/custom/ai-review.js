import { requirementParts } from "./field-description.js";
import { loadReviewOptions } from "./review-options.js";
import {
  createReviewRecovery,
  reviewRows,
  validOptionsZh,
} from "./review-recovery.js";
import { stableStringify } from "./stable-value.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsReviewPresenter } from "./review-presenter.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { captureCorpusPage } from "./corpus-content.js";
import { JobsOperator } from "./operator-state.js";
import { JobsPlatformConfig } from "./platform-config.js";
import {
  applicationDialogFieldId,
  applicationDialogIssues,
  completionIssues,
  completionIssueLabel,
  optionalBlank,
  verificationIssue,
} from "./completion-issues.js";
import {
  pendingVerificationWidget,
  watchHumanVerification,
} from "./human-verification.js";
import { reviewShape } from "./automatic-field-policy.js";
import { locateField } from "./field-location.js";
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
import { extraField } from "./profile-extra.js";
export var JobsAIReview;
// Key answers: the page's eligibility answers (sponsorship, work
// authorization, visa status, citizenship and their detail variants), shown on
// the confirmation even when the rules wrote them from the Profile. A field is
// one of them by the question type its rules judged, or, for an exact
// canonical label, by the Profile field such a type's rule reads (a rule
// answered under a canonical label reads that label's field).
const keyTypes = Object.entries(
  /** @type {Record<string, any>} */ (JobsQuestionTypeVocabulary.types),
).filter(([, type]) => type.category === "eligibility");
const keyTypeIds = new Set(keyTypes.map(([id]) => id));
const keyFields = new Set(
  keyTypes
    .map(([, type]) =>
      type.rule?.answer === "extra"
        ? extraField(type.rule.label)
        : type.rule?.field,
    )
    .filter(Boolean),
);
const isKeyAnswer = (record) =>
  !!record &&
  (keyTypeIds.has(record.questionType) || keyFields.has(record.profileField));
const deciderLabels = {
  rule: "依据档案",
  saved: "已保存回答",
  ai: "AI 填写",
  user: "你的回答",
  agent: "AI 补答",
  remote: "AI 补答",
  "page-tool": "AI 补答",
};
// An option shows 「中文（原文）」 so the page's wording stays visible; Yes and
// No already read 是 and 否 on every surface.
const withChinese = (options, optionsZh) => {
  if (!validOptionsZh(optionsZh)) return options;
  const zh = new Map(optionsZh.map((option) => [option.label, option.zh]));
  return options.map((option) => {
    const text = zh.get(option.label);
    return text &&
      text !== option.label &&
      !["Yes", "No"].includes(option.label)
      ? { ...option, label: `${text}（${option.label}）` }
      : option;
  });
};
// The page keeps each card field's state, so a restarted script (extension
// reload) restores which answers awaited the person and which were settled.
const reviewMark = (item) =>
  item.needsInput
    ? "needs-input"
    : item.needsConfirmation
      ? "confirm"
      : "filled";
// The page shows exactly the answer chosen for a field (order-insensitive).
const sameAnswer = (response, intended) => {
  const key = (value) =>
    String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const actual = [response].flat().map(key).sort(),
    wanted = intended.map(key).sort();
  return (
    actual.length === wanted.length &&
    actual.every((value, index) => value === wanted[index])
  );
};
// A required checkbox that no one answered is only resting unchecked; the
// reader's "No" for it is not an answer to show or to compare against.
const restingCheckbox = (row, item) =>
  ["checkbox", "custom-checkbox"].includes(row.public.type) &&
  !!row.public.required &&
  row.raw !== true &&
  !item.answerOrigin &&
  !!(item.needsInput || item.failure);
let initialized = false;
export function initializeAiReview() {
  if (initialized) return;
  initialized = true;
  (() => {
    let active;
    const note = (type, detail) => JobsDiagnostics?.note(type, null, detail);
    // The run's next click as it is now: a later adapter step may attach a
    // submit to a review that was opened for filling only.
    const actionOf = (own) =>
      (typeof own.action === "function" ? own.action() : own.action) || "";
    // 以后所有公司都这样答 for a field: the one choice the page's answer
    // memory holds for it (a card answer, or the choice beside 生成回答,
    // whichever came last); this review's own record without that memory.
    const chosenGlobal = (node, item) => {
      const held = JobsAnswerMemory?.scopeOf?.(node);
      return held === undefined ? !!item.globalChosen : held === "global";
    };
    const inApplicationDialog = (own, event) =>
      JobsPlatformConfig.applicationDialog?.(own.root)?.node.contains(
        event.target,
      );
    // Withdrawing the choice from an answer already saved for all companies.
    const withdrawnGlobal =
      "已改为只用于本公司；之前保存的通用回答请到网站「答过的题」删除";
    // At most 12, read from the run's ledger and the page's current answers.
    function keyAnswers(own, rows, items) {
      const book = JobsFormPipeline.ledgerFor?.(own.root);
      if (!book) return [];
      const list = [];
      for (const row of rows) {
        if (list.length >= 12) break;
        const record = book.peek(row.node);
        if (!isKeyAnswer(record)) continue;
        const item = own.items.get(row.node),
          shown = item && items.find((entry) => entry.id === item.id);
        // An answer some layer or the operator wrote, not a resting control.
        if (!shown && record.state !== "decided" && !record.taken) continue;
        const response = own.reader.response(row)?.response;
        if (!response) continue;
        const decider = String(record.decider || "");
        list.push({
          fieldId: String(row.public.id || ""),
          question: String(row.public.question || "").slice(0, 300),
          answer: String({ Yes: "是", No: "否" }[response] || response).slice(
            0,
            300,
          ),
          source:
            shown?.source ||
            (record.taken
              ? "已手动修改"
              : deciderLabels[decider] ||
                (decider.startsWith("binding:") ? "依据档案" : "待核对")),
          onCard: !!shown,
        });
      }
      return list;
    }
    // Wording is optional. It never enters the answer write queue or the
    // step's completion checks. Both review surfaces share these requests.
    async function translateBatch(own, requestId, batch) {
      const { data } = await chrome.runtime.sendMessage({
        type: "jobs:review-translations",
        requestId,
        fieldIds: batch.map(({ fieldId }) => fieldId),
      });
      if (
        !data?.translations ||
        active !== own ||
        own.confirming ||
        !own.root.isConnected ||
        location.href !== own.url
      )
        return;
      const rows = own.rows();
      let changed = false;
      for (const { node, item, fieldId, version, summaryIndex } of batch) {
        const text = data.translations[fieldId];
        if (!text || typeof text.questionZh !== "string" || !text.questionZh)
          continue;
        if (summaryIndex !== undefined) {
          if (own.summary[summaryIndex] !== item) continue;
          item.questionZh = text.questionZh;
          if (typeof text.answerZh === "string") item.answerZh = text.answerZh;
          if (typeof text.reasonZh === "string") item.reasonZh = text.reasonZh;
          changed = true;
          continue;
        }
        if (
          (text.optionsZh !== undefined && !validOptionsZh(text.optionsZh)) ||
          own.items.get(node) !== item ||
          item.version !== version ||
          item.userAnswered ||
          item.answerOrigin
        )
          continue;
        const row = rows.find((row) => row.node === node);
        if (
          !row ||
          own.fieldShape(row) !== item.fieldShape ||
          own.signature(row) !== item.signature
        )
          continue;
        item.questionZh = text.questionZh;
        if (text.optionsZh) item.optionsZh = text.optionsZh;
        if (!item.failure && !item.responseChanged) {
          if (typeof text.answerZh === "string") item.answerZh = text.answerZh;
          if (typeof text.reasonZh === "string") item.reason = text.reasonZh;
        }
        changed = true;
      }
      if (changed) own.refresh();
    }
    function translateVisible(own, includeReady = false) {
      if (active !== own || own.hidden || !own.presentation || own.confirming)
        return;
      const visible = new Set(
        own.presentation.items
          .filter((row) => includeReady || row.reviewState === "pending")
          .map((row) => row.id),
      );
      const groups = new Map();
      function enqueue(item, target) {
        const { requestId, fieldId } = item.translation;
        item.translation = undefined;
        if (!groups.has(requestId)) groups.set(requestId, []);
        groups.get(requestId).push({ item, fieldId, ...target });
      }
      for (const [node, item] of own.items) {
        if (
          !item.translation ||
          !visible.has(item.id) ||
          item.userAnswered ||
          item.answerOrigin
        )
          continue;
        enqueue(item, { node, version: item.version });
      }
      for (const [summaryIndex, item] of own.summary.entries())
        if (item.translation && visible.has("summary-" + summaryIndex))
          enqueue(item, { summaryIndex });
      for (const [requestId, batch] of groups)
        void translateBatch(own, requestId, batch).catch(() => {});
    }
    const present = (own, data) => {
      own.presentation = data;
      // Page mutations re-run refresh; an unchanged card needs no new storage
      // write and side-panel round trip. Expansion requests always reach it.
      const key = data && !data.expand ? stableStringify(data) : "";
      if (key && key === own.presented) return;
      own.presented = key;
      if (window === window.top)
        JobsReviewPresenter.show(
          data,
          (action, id, payload) =>
            action === "confirm"
              ? confirmStep(payload)
              : action === "answer"
                ? answer(id, payload)
                : action === "options"
                  ? options(id, payload)
                  : action === "translate"
                    ? translateVisible(own, true)
                    : own.locate(id),
          (event) => inApplicationDialog(own, event),
        );
      else
        own.transport = own.transport
          .catch(() => {})
          .then(() =>
            chrome.runtime.sendMessage({
              type: "jobs:review-present",
              id: own.id,
              data,
            }),
          )
          .then((reply) => {
            if (reply?.error) throw Error(reply.error);
          })
          .catch((error) => note("auto_review_display_failed", error.message));
    };
    function create(root, reader, profileStamp = undefined) {
      let verificationPending = false;
      const own = {
        id: crypto.randomUUID(),
        root,
        reader,
        url: location.href,
        items: new Map(),
        summary: [],
        onConfirm: null,
        validate: null,
        busy: false,
        confirming: false,
        hidden: false,
        status: "正在补填，完成后可确认。",
        confirmationError: "",
        transport: Promise.resolve(),
        writes: Promise.resolve(),
        draining: false,
        presented: "",
        recovery: createReviewRecovery(root, profileStamp),
      };
      own.signature = (row) =>
        stableStringify([
          row.public.question,
          row.public.type,
          row.public.options,
          row.public.conditional,
          ...requirementParts(row),
          row.raw,
        ]);
      const fieldShape = (row) =>
        stableStringify([
          row.public.question,
          row.public.type,
          row.public.options,
          row.public.conditional,
          row.public.required,
          ...requirementParts(row),
        ]);
      own.fieldShape = fieldShape;
      own.rows = () => {
        const rows = reader.scan();
        if (!root.isConnected || location.href !== own.url) return rows;
        const book = JobsFormPipeline.ledgerFor?.(root);
        for (const [node, item] of [...own.items]) {
          if (node.isConnected) continue;
          const row = JobsControlFields.follow(rows, node, item.fieldKey);
          if (
            !row ||
            fieldShape(row) !== item.fieldShape ||
            own.items.has(row.node) ||
            (book && book.peek(row.node) !== item.record)
          )
            continue;
          // Follow the scanner's unique field and the run's existing ledger.
          // A replacement always retires drafts for the old DOM revision.
          own.items = new Map(
            [...own.items].map(([key, value]) => [
              key === node ? row.node : key,
              value,
            ]),
          );
          item.signature = null;
          item.schema = null;
          if (reader.response(row)?.response !== item.originalResponse)
            item.needsConfirmation = true;
          node.removeAttribute("data-jobs-ai-review");
          row.node.setAttribute("data-jobs-ai-review", reviewMark(item));
          JobsAnswerMemory?.followReview?.(node, row.node);
          JobsDiagnostics?.note(
            "auto_review_field_followed",
            row.node,
            item.id,
          );
        }
        return reviewRows(rows, own.items);
      };
      own.refresh = (expand = false, render = true) => {
        const rows = own.rows(),
          items = [];
        let unresolved = 0,
          omitted = 0,
          filled = 0;
        for (const [node, item] of own.items) {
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
                reviewed: false,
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
            !JobsFormPipeline.ledgerFor?.(root)?.taken(node) &&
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
            JobsControlFields.choiceTypes.includes(row.public.type) &&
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
            if (JobsControlFields.choiceTypes.includes(kind) && options?.length)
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
            else if (
              JobsControlFields.choiceTypes.includes(kind) &&
              reader.readOptions
            )
              editor = { kind: "options", value: "" };
            else if (["checkbox", "custom-checkbox"].includes(kind))
              editor = {
                kind: "buttons",
                options: [
                  { value: true, label: "是" },
                  { value: false, label: "否" },
                ],
                value:
                  item.needsInput && !item.userAnswered
                    ? null
                    : row.raw === true,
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
            ...(item.source === "employment_review" && unchanged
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
                !(item.reviewed || item.userAnswered) &&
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
                completionIssueLabel({
                  reason: row.public.completion,
                  why: JobsFormPipeline.outcome?.(row.node)?.reason,
                })) ||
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
                (row.public.invalid ||
                  (row.public.required && !row.public.filled)),
            )
          : [];
        // Their edits refresh the card like its own fields.
        own.blocking = outside.flatMap((row) => [
          row.node,
          ...(row.group || []),
        ]);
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
          canConfirm: own.canConfirm,
          blockers: [
            ...applicationDialogIssues(dialog),
            ...(verificationPending ? [verificationIssue] : []),
            ...completionIssues(
              rows,
              JobsControlFields.blocksCompletion,
              JobsFormPipeline.outcome,
            ),
          ],
          items,
          keyAnswers: keyAnswers(own, rows, items),
          expand,
        });
        return rows;
      };
      own.add = (
        row,
        {
          needsInput = false,
          omitted = false,
          source = "unknown",
          questionZh = "",
          answerZh = "",
          optionsZh = undefined,
          translation = undefined,
          evidence = [],
          reason = "",
          failure = false,
          failureLabel = "",
          needsConfirmation = true,
          recoveryOptions = undefined,
          recoveryShape = undefined,
          intended = undefined,
          intendedConfirmation = true,
          reconfirm = undefined,
        } = {},
      ) => {
        if ([...own.items.keys()].some((node) => !node.isConnected)) own.rows();
        if (own.items.has(row.node)) return;
        own.items.set(row.node, {
          id: String(own.items.size),
          fieldKey: JobsControlFields.fieldKey(row),
          fieldShape: fieldShape(row),
          requirement: stableStringify(requirementParts(row)),
          record: JobsFormPipeline.ledgerFor?.(root)?.entry(row),
          question: row.public.question,
          questionZh,
          answerZh,
          ...(validOptionsZh(optionsZh) ? { optionsZh } : {}),
          translation,
          intended,
          intendedConfirmation,
          evidence,
          reason,
          failure,
          failureLabel,
          observedAnswer: !!row.public.filled,
          inactiveBlank: false,
          originalResponse: restingCheckbox(row, { needsInput, failure })
            ? undefined
            : reader.response(row)?.response,
          needsInput,
          omitted,
          source,
          needsConfirmation: needsConfirmation !== false,
          recoveryOptions,
          recoveryShape,
          // Kept with the page's review journal, so a card recovered after a
          // restart can still renew its stale saved answer.
          ...(reconfirm ? { reconfirm } : {}),
        });
        row.node.setAttribute(
          "data-jobs-ai-review",
          reviewMark(own.items.get(row.node)),
        );
        own.refresh();
      };
      own.locate = (id) => {
        if (!root.isConnected || location.href !== own.url)
          return { error: "这份补答已过期，请检查当前页面。" };
        if (id === verificationIssue.fieldId)
          return locateField({ node: pendingVerificationWidget(root) });
        if (id === applicationDialogFieldId)
          return locateField({
            node: JobsPlatformConfig.applicationDialog?.(root)?.node,
          });
        const rows = own.rows();
        const [node] = [...own.items].find(([, item]) => item.id === id) || [];
        const outside = own.presentation?.blockers?.some(
          (issue) => issue.fieldId === id,
        );
        return locateField(
          rows.find(
            (row) => row.node === node || (outside && row.public.id === id),
          ),
        );
      };
      let queued = false;
      const affected = (target) => {
        const box = target?.closest?.(
          '[data-automation-id="multiSelectContainer"]',
        );
        return [
          ...[...own.items.values()].map((item) =>
            [
              ...(item.members || []),
              item.record?.revealedBy?.origin.node,
            ].filter(Boolean),
          ),
          own.blocking || [],
        ].some((members) =>
          members.some(
            (node) =>
              node === target ||
              node.contains(target) ||
              target?.contains?.(node) ||
              box?.contains(node),
          ),
        );
      };
      // Some components remove the selected option when they close. Ask
      // only the affected component for its committed value. A query is not
      // a selection, even when its text matches an available label.
      const changed = new Set();
      const currentReview = () =>
        active === own &&
        !own.hidden &&
        !own.busy &&
        !own.confirming &&
        root.isConnected &&
        location.href === own.url;
      const readSelection = async (node) => {
        if (
          !currentReview() ||
          !node.isConnected ||
          node.getAttribute("aria-expanded") === "true"
        )
          return;
        const api = JobsControlFields.component(node)?.api;
        if (!api?.refresh) return;
        const canProceed = () =>
          currentReview() &&
          node.isConnected &&
          node.getAttribute("aria-expanded") !== "true" &&
          affected(node);
        await api.refresh(node, { canProceed });
        if (canProceed()) own.refresh();
      };
      const refresh = (event) => {
        // A card write mutates its control many times; its own completion
        // refreshes once instead of rescanning the form for every mutation.
        const target = event?.composedPath?.()[0] || event?.target;
        if (own.busy || (event && !affected(target))) return;
        if (target?.matches?.('[role="combobox"]')) changed.add(target);
        else if (event?.type === "focusout") return;
        if (queued) return;
        if (event && event.type !== "focusout") {
          for (const item of own.items.values()) {
            if (
              item.members?.some(
                (node) => node === target || node.contains?.(target),
              )
            ) {
              // The person has taken over this field. Drop a failed editor
              // draft; the fresh scan below still enforces website validation.
              item.error = "";
              item.needsInput = false;
            }
          }
        }
        queued = true;
        queueMicrotask(() => {
          queued = false;
          const controls = [...changed];
          changed.clear();
          if (active === own) own.refresh();
          for (const node of controls) void readSelection(node).catch(() => {});
        });
      };
      document.addEventListener("input", refresh, true);
      document.addEventListener("change", refresh, true);
      document.addEventListener("focusout", refresh, true);
      const stopVerification = watchHumanVerification(
        root,
        (state) => {
          verificationPending = state.pending;
          if (active === own) refresh();
        },
        true,
      );
      const stopDialog = JobsPlatformConfig.watchApplicationDialog?.(
        root,
        refresh,
      );
      // A field's 以后所有公司都这样答 choice changed on another surface (beside
      // 生成回答, a confirmed answer): the card and console show it.
      const stopScope = JobsAnswerMemory?.onScopeChange?.((node) => {
        if (affected(node)) refresh();
      });
      // Workday can commit/remove a pill without an input/change event.
      const observer = new MutationObserver((records) => {
        for (const { attributeName, target } of records)
          if (
            !own.busy &&
            attributeName === "aria-expanded" &&
            target instanceof Element &&
            target.matches('[role="combobox"][aria-expanded="false"]') &&
            affected(target)
          )
            changed.add(target);
        if (
          records.some((record) => {
            const target =
              record.target.nodeType === 1
                ? record.target
                : record.target.parentElement;
            return (
              affected(target) ||
              [...record.removedNodes].some((node) => affected(node))
            );
          })
        )
          refresh();
      });
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "aria-invalid",
          "aria-checked",
          "aria-pressed",
          "aria-expanded",
          "aria-selected",
          "aria-hidden",
          "hidden",
          "inert",
        ],
      });
      own.dispose = () => {
        own.recovery.clear();
        stopVerification();
        stopDialog?.();
        observer.disconnect();
        stopScope?.();
        document.removeEventListener("input", refresh, true);
        document.removeEventListener("change", refresh, true);
        document.removeEventListener("focusout", refresh, true);
        for (const node of own.items.keys())
          node.removeAttribute("data-jobs-ai-review");
        if (active === own) active = null;
        if (!own.hidden) present(own, null);
      };
      if (!document.querySelector("style[data-jobs-ai-review-style]")) {
        const style = document.createElement("style");
        style.dataset.jobsAiReviewStyle = "";
        style.textContent =
          '[data-jobs-ai-review]{outline:2px solid #7567ed!important;outline-offset:2px!important}[data-jobs-ai-review="needs-input"]{outline-color:#c2913a!important}';
        document.head.append(style);
      }
      return own;
    }
    // Card answers are written one at a time in the order they were chosen.
    // The person can pick the next answer while an earlier one is still being
    // written; each write rechecks its own version when its turn comes.
    function options(id, payload) {
      const own = active;
      if (!own || own.confirming || !own.onConfirm)
        return Promise.resolve({ error: "当前不能加载选项，请稍候。" });
      const task = own.writes.then(() =>
        loadReviewOptions(own, id, payload, () => active === own),
      );
      own.writes = task.catch(() => {});
      return task;
    }
    function answer(id, payload, options = {}) {
      const own = active;
      if (!own || own.confirming || !own.onConfirm)
        return Promise.resolve({ error: "当前不能修改，请稍候。" });
      const origin =
        options.source === "remote"
          ? "agent"
          : JobsOperator?.read().mode || "unknown";
      const task = own.writes.then(() =>
        write(own, id, payload, { ...options, origin }),
      );
      own.writes = task.catch(() => {});
      return task;
    }
    async function write(
      own,
      id,
      payload,
      { canProceed = () => true, source = "user", origin },
    ) {
      const rows = active === own ? own.refresh(false, false) : [];
      const entry = [...own.items].find(([, item]) => item.id === id);
      if (
        active !== own ||
        !entry ||
        own.busy ||
        (own.confirming && !own.draining) ||
        !own.onConfirm
      )
        return { error: "当前不能修改，请稍候。" };
      const [node, item] = entry;
      let row = rows.find((row) => row.node === node);
      const current = () =>
        canProceed() &&
        active === own &&
        own.root.isConnected &&
        node.isConnected &&
        location.href === own.url;
      if (
        !current() ||
        !row ||
        payload?.version !== item.version ||
        own.signature(row) !== item.signature
      ) {
        item.error = "页面选项已变化，请按更新后的选项重新选择。";
        own.refresh();
        return { error: item.error };
      }
      const expected = item.signature,
        // The 以后所有公司都这样答 choice the surface showed for this answer.
        shownGlobal = chosenGlobal(node, item);
      // 以后所有公司都这样答 is the person's explicit choice for this answer.
      const memory = {
        requireReview: true,
        learn: origin === "person",
        origin,
        scope: payload?.scope === "global" ? "global" : undefined,
        via: "review",
      };
      const reviewed = (currentRow) => {
        const card = JobsFormPipeline.ledgerFor(own.root)?.peek(node)?.card;
        if (card) card.shape = reviewShape(currentRow);
        item.question = currentRow.public.question;
        item.requirement = stableStringify(requirementParts(currentRow));
        item.fieldShape = own.fieldShape(currentRow);
        item.reviewed = true;
        item.answerOrigin = origin;
        item.userAnswered = origin === "person";
        item.needsInput = false;
        item.omitted = false;
      };
      own.busy = true;
      item.error = "";
      own.refresh();
      try {
        await own.validate?.();
        row = own.rows().find((row) => row.node === node);
        if (!current() || !row || own.signature(row) !== expected)
          throw Error("页面已变化，请重新选择。");
        // The card may acknowledge a manual correction without writing its old
        // draft. Keep freshness/context validation and ordinary confirmation.
        if (payload.acceptCurrent === true) {
          row = own.reader.scan().find((row) => row.node === node);
          // The card's 以后所有公司都这样答 toggle alone (scopeOnly) changes
          // only where the answer is saved; it never accepts the answer.
          const scopeOnly = payload.scopeOnly === true;
          // An optional question the person keeps blank (保持留空) is settled
          // as it is; there is no answer to save.
          if (
            !scopeOnly &&
            row &&
            !row.public.invalid &&
            !row.public.required &&
            row.public.requiredKnown !== false &&
            !own.reader.response(row)
          ) {
            reviewed(row);
            item.omitted = true;
            return { ok: true };
          }
          if (!row || row.public.invalid || !own.reader.response(row))
            throw Error("网页当前答案仍需检查，请先完成该题。");
          if (!scopeOnly) {
            if (
              origin === "person" &&
              own.reader.response(row)?.response !== item.originalResponse
            )
              captureCorpusPage(node);
            reviewed(row);
          }
          // Choosing 以后所有公司都这样答 for the page's answer saves it, once
          // confirmed, like an answer written from this card; it keeps the
          // entry it replaced (not one a choice made here wrote). Withdrawing
          // the choice the surface showed undoes whichever surface made it:
          // this card's answer is saved for this company again, a choice made
          // here for the page's answer gives back the entry it replaced, and
          // one made beside 生成回答 is withdrawn as there. An all-companies
          // answer already saved for the field is named on every path. The
          // choice the page already holds stays as it is.
          const shown = chosenGlobal(node, item);
          if (memory.scope && memory.learn) {
            if (!shown) {
              const entry = JobsAnswerMemory?.peekReview?.(node) ?? null;
              if (!(entry?.learn && entry.scope === "global"))
                item.heldReview = entry;
              JobsAnswerMemory?.remember(item.question, node, memory);
              item.globalChosen = true;
            }
            item.scopeNotice = "";
          } else if (shown) {
            const entry = JobsAnswerMemory?.peekReview?.(node);
            if (entry && item.personWrote)
              JobsAnswerMemory?.remember(item.question, node, memory);
            else if (entry)
              JobsAnswerMemory?.restoreReview?.(node, item.heldReview);
            else JobsAnswerMemory?.withdrawGlobal?.(node);
            if (JobsAnswerMemory?.savedGlobal?.(node))
              item.scopeNotice = withdrawnGlobal;
            item.globalChosen = false;
            item.heldReview = null;
          }
          return {
            ok: true,
            ...(item.scopeNotice ? { notice: item.scopeNotice } : {}),
          };
        }
        // The person's answer goes through the run's one write, as decider "user".
        const written = await JobsFormPipeline.write(
          row.node,
          { value: payload.value },
          {
            ledger: JobsFormPipeline.ledgerFor(own.root),
            root: own.root,
            decider: origin === "person" ? "user" : origin,
            source: "review-card",
            replace: true,
            canProceed: current,
          },
        );
        if (!written.ok) throw Error(written.reason);
        await own.validate?.();
        const after = own.reader.scan().find((row) => row.node === node);
        if (!current() || !after) throw Error("页面已变化，请核对当前题目。");
        if (after.public.invalid)
          throw Error("网页未接受这个答案，请检查该题。");
        if (payload.value === "") {
          if (!optionalBlank(after.public))
            throw Error("网页未保留空白，请核对当前题目。");
          reviewed(after);
          item.omitted = true;
          JobsAnswerMemory?.discardReview?.([node]);
          return { ok: true };
        }
        if (
          origin === "person" &&
          own.reader.response(after)?.response !== item.originalResponse
        )
          captureCorpusPage(node);
        // Recovery options belong to the editor; review the live readback.
        reviewed(after);
        // An answer written here without the choice the surface showed
        // withdraws it; an all-companies answer already saved is named.
        if (
          !memory.scope &&
          shownGlobal &&
          JobsAnswerMemory?.releaseGlobal?.(node)
        )
          item.scopeNotice = withdrawnGlobal;
        JobsAnswerMemory?.remember(item.question, node, memory);
        item.personWrote = memory.learn;
        item.globalChosen = !!memory.scope && memory.learn;
        if (item.globalChosen) item.scopeNotice = "";
        note(
          source === "remote"
            ? "auto_review_remote_answer"
            : "auto_review_user_answer",
          item.id,
        );
        return { ok: true };
      } catch (error) {
        note("auto_review_answer_failed", error.message || "Write failed");
        item.error = /[\u4e00-\u9fff]/.test(error.message || "")
          ? error.message
          : current() &&
              // A rejected write may already have restored the previous value.
              (error.message?.startsWith("Field still fails validation") ||
                own.reader.scan().find((row) => row.node === node)?.public
                  .invalid)
            ? "网页未接受这个答案，请检查该题。"
            : "未能确认这次填写，请点题目核对网页当前答案。";
        return { error: item.error };
      } finally {
        own.busy = false;
        if (active === own) own.refresh();
      }
    }
    async function confirm({ canProceed = () => true, step = undefined } = {}) {
      const own = active;
      if (
        !own ||
        own.confirming ||
        !own.onConfirm ||
        JobsPlatformConfig.applicationDialog?.(own.root)
      )
        return false;
      own.confirmationError = "";
      own.stepChanged = "";
      own.confirming = own.draining = true;
      own.refresh();
      try {
        // Answers already chosen in the card land before confirmation.
        await own.writes;
        own.draining = false;
        if (
          active !== own ||
          own.busy ||
          !own.onConfirm ||
          JobsPlatformConfig.applicationDialog?.(own.root)
        )
          return false;
        if (!canProceed()) throw Error("补答命令已过期或页面已变化");
        own.refresh(false, false);
        own.busy = true;
        const result = await own.onConfirm(
          [...own.items]
            .filter(([, item]) => !item.inactiveBlank)
            .map(([node]) => node),
          () => own.dispose(),
          {
            canProceed,
            // The step the person confirmed, pinned through to the click: a
            // different one adopted meanwhile is shown again, not taken, and
            // the review says why it waits for another confirmation.
            ...(step
              ? {
                  step: {
                    ...step,
                    changed: (action) => {
                      own.stepChanged = action;
                      own.confirmationError = stepChange(action);
                    },
                  },
                }
              : {}),
          },
        );
        if (own.stepChanged) return false;
        return result !== false || active !== own;
      } catch (error) {
        own.confirmationError = error.message || "无法确认，请检查页面。";
        own.status = own.confirmationError;
        note("auto_review_blocked", own.status);
        return false;
      } finally {
        own.busy = false;
        own.confirming = own.draining = false;
        if (active === own) own.refresh();
      }
    }
    const stepChange = (next) =>
      next === "submit"
        ? "下一步会提交申请，请核对后用鼠标点击确认。"
        : "下一步已变化，请核对后再确认。";
    // The person confirms the step a surface showed them (`action`; `keyboard`
    // when a key press sent it). A step adopted since then (a submit attached
    // to a fill review) is shown first, never taken, and a key press never
    // confirms a submit. Questions the page revealed during confirmation join
    // this review; the reply says how many, so the console can queue them.
    async function confirmStep(payload) {
      const own = active;
      if (!own) return { error: "这份补答已过期，请检查当前页面。" };
      const before = own.items.size,
        shown = payload?.action,
        next = actionOf(own) || "fill",
        keyboard = payload?.keyboard === true;
      if (
        (typeof shown === "string" && shown !== next) ||
        (keyboard && next === "submit")
      ) {
        own.refresh();
        return { error: stepChange(next) };
      }
      const ok = await confirm({ step: { action: next, keyboard } });
      if (own.stepChanged) return { error: stepChange(own.stepChanged) };
      return !ok && active === own && own.items.size > before
        ? { ok, added: own.items.size - before }
        : { ok };
    }
    function block(event) {
      if (
        !active ||
        (event.type === "click" &&
          !JobsControlFields.continuation(event.target)) ||
        inApplicationDialog(active, event)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      active.status = "先处理这里的题目，再点下方按钮确认。";
      active.refresh(true);
      note("auto_navigation_blocked", "AI answers await user review");
    }
    document.addEventListener("click", block, true);
    document.addEventListener("submit", block, true);
    chrome.runtime.onMessage?.addListener((message, sender, reply) => {
      if (
        ![
          "jobs:review-command",
          "jobs:review-read",
          "jobs:review-republish",
        ].includes(message?.type)
      )
        return;
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab ||
        message.id !== active?.id
      ) {
        reply({ error: "这份补答已过期，请检查当前页面。" });
        return;
      }
      if (message.type === "jobs:review-read") {
        reply({
          data:
            active.root.isConnected && location.href === active.url
              ? active.presentation
              : null,
        });
        return;
      }
      if (message.type === "jobs:review-republish") {
        // The worker cleared the panel's route while this document survived.
        if (
          !active.hidden &&
          active.root.isConnected &&
          location.href === active.url
        ) {
          active.presented = "";
          active.refresh();
        }
        reply({ ok: true });
        return;
      }
      if (message.action === "translate") {
        translateVisible(active, true);
        reply({ ok: true });
        return;
      }
      if (message.action === "locate") {
        reply(active.locate(message.itemId));
        return;
      }
      if (message.action === "confirm") {
        confirmStep(message.payload).then(reply);
        return true;
      }
      if (message.action === "options") {
        options(message.itemId, message.payload).then(reply);
        return true;
      }
      if (message.action === "answer") {
        answer(message.itemId, message.payload).then(reply);
        return true;
      }
      reply({ error: "Unknown review action" });
    });
    // Remote commands name the page's application root; a run may own a step
    // inside it (a Workday step, a form inside the page's container).
    const onPage = (root) =>
      !!active &&
      !!root &&
      (active.root === root || root.contains(active.root));
    JobsAIReview = Object.freeze({
      pending: () => !!active,
      remoteState(root) {
        const own = active;
        if (!onPage(root) || !root.isConnected || location.href !== own.url)
          return null;
        const rows = own.refresh(false, false);
        return {
          id: own.id,
          ready: !own.busy && own.canConfirm,
          action: actionOf(own) || "fill",
          items: [...own.items]
            .filter(([, item]) => !item.inactiveBlank)
            .map(([node, item]) => ({
              itemId: item.id,
              fieldId: rows.find((row) => row.node === node)?.public.id || "",
              version: item.version || 0,
            })),
        };
      },
      matches: (root, id) => onPage(root) && active.id === id,
      async remoteAnswer(root, reviewId, itemId, payload, canProceed) {
        if (!onPage(root) || active.id !== reviewId)
          return { error: "这份补答已过期" };
        return answer(itemId, payload, { canProceed, source: "remote" });
      },
      async remoteConfirm(root, reviewId, canProceed) {
        if (!onPage(root) || active.id !== reviewId) return false;
        return confirm({
          canProceed,
          step: { action: actionOf(active) || "fill", keyboard: false },
        });
      },
      add(root, reader, row, options) {
        if (active && active.root !== root)
          throw Error("上一页的 AI 答案仍待确认");
        if (!active) {
          active = create(root, reader, options?.profileStamp);
          active.hidden = options?.defer === true;
        }
        active.add(row, options);
      },
      summary(root, reader, items) {
        if (active && active.root !== root) throw Error("上一页审核尚未结束");
        if (!active) active = create(root, reader);
        // Late wording belongs to this presentation, never the approval journal.
        active.summary = items.map((item) => ({ ...item }));
        active.refresh();
      },
      canAutoConfirm(root) {
        if (!active || active.root !== root || active.summary.length)
          return false;
        const rows = active.refresh(false, false);
        return [...active.items].every(([node, item]) => {
          const row = rows.find((row) => row.node === node);
          return (
            row &&
            !JobsControlFields.blocksCompletion(row.public) &&
            !item.needsInput &&
            !item.needsConfirmation &&
            (!!active.reader.response(row) ||
              (item.omitted && !row.public.required))
          );
        });
      },
      release(root) {
        if (active?.root === root) active.dispose();
      },
      // The run changed what confirming leads to (adoptNavigation): show it.
      update(root) {
        if (onPage(root) && !active.hidden) active.refresh();
      },
      // A review shown again for a step the run adopted after the person
      // confirmed another one says so until its own confirmation.
      stepChanged(root, action) {
        if (!onPage(root)) return;
        active.confirmationError = stepChange(action);
        if (!active.hidden) active.refresh();
      },
      // `action` is the click confirming leads to, or a function reading it.
      ready(onConfirm, action, { validate = undefined } = {}) {
        if (!active) return;
        active.hidden = false;
        active.onConfirm = onConfirm;
        active.action = action;
        active.validate = validate;
        active.status = "";
        // Items were recorded right after each write, before the site's own
        // re-render settled. Take each automatic answer's baseline once, now
        // that the run is quiet, unless an operator has touched that field.
        const book = JobsFormPipeline.ledgerFor?.(active.root);
        const rows = active.reader.scan();
        for (const [node, item] of active.items) {
          if (item.settled || item.answerOrigin || book?.taken(node)) continue;
          item.settled = true;
          const row = rows.find((row) => row.node === node);
          if (row && !restingCheckbox(row, item))
            item.originalResponse = active.reader.response(row)?.response;
        }
        active.refresh();
        translateVisible(active);
      },
      confirm,
    });
  })();
}
