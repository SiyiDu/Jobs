import { shape as fieldShape } from "./automatic-field-policy.js";
import { readWrittenRow } from "./form-pipeline.js";
import { ledgerFor } from "./field-ledger.js";
import { reviewModel } from "./review-model.js";
import { reviewActions } from "./review-actions.js";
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
import { JobsAnswerMemory } from "./answer-memory.js";
import { JobsOperator } from "./operator-state.js";
import { JobsPlatformConfig } from "./platform-config.js";
import {
  applicationDialogFieldId,
  pendingReviewItem,
  verificationIssue,
} from "./completion-issues.js";
import {
  pendingVerificationWidget,
  watchHumanVerification,
} from "./human-verification.js";
import {
  editingAnotherField,
  locateField,
  revealField,
  rowContains,
  watchFieldCommits,
} from "./field-location.js";
import { JobsQuestionTypeVocabulary } from "./question-type-vocabulary.js";
import { extraField } from "./profile-extra.js";
export let JobsAIReview;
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
export function initializeAiReview() {
  if (JobsAIReview) return;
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
    const book = ledgerFor(own.root);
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
        if (
          !["salary_review", "known_answer_review"].includes(item.source) &&
          typeof text.reasonZh === "string"
        )
          item.reason = text.reasonZh;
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
    const own = {
      verificationPending: false,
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
    own.signature = (row) => stableStringify([fieldShape(row), row.raw]);
    own.fieldShape = fieldShape;
    own.rows = () => {
      const rows = reader.scan();
      if (!root.isConnected || location.href !== own.url) return rows;
      const book = ledgerFor(root);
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
        JobsDiagnostics?.note("auto_review_field_followed", row.node, item.id);
      }
      return reviewRows(rows, own.items);
    };
    const renderReview = reviewModel(own, {
      restingCheckbox,
      fieldShape,
      reviewMark,
      sameAnswer,
      chosenGlobal,
      withChinese,
      present,
      actionOf,
      keyAnswers,
    });
    own.refresh = (expand = false, render = true) => {
      const rows = renderReview(expand, render);
      if (
        render &&
        currentReview() &&
        own.canConfirm &&
        !own.editing() &&
        !own.followupQueued &&
        own.followup?.pending(rows)
      ) {
        // Share the review's write queue with card answers and confirmation.
        own.followupQueued = true;
        own.writes = own.writes
          .then(async () => {
            if (!currentReview() || !own.canConfirm || own.editing()) return;
            own.busy = true;
            try {
              await own.followup.run();
            } finally {
              own.busy = false;
            }
          })
          .catch((error) => {
            own.status = error.message || "未能补填新出现的必填题";
            note("auto_review_followup_failed", own.status);
          })
          .finally(() => {
            own.followupQueued = false;
            if (active === own) {
              own.refresh();
              translateVisible(own);
            }
          });
      }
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
        record: ledgerFor(root)?.entry(row),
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
    const refreshReadback = (event) => {
      if (affected(event.target)) refresh();
    };
    document.addEventListener("input", refresh, true);
    document.addEventListener("change", refresh, true);
    document.addEventListener("jobs:control-readback", refreshReadback, true);
    document.addEventListener("focusout", refresh, true);
    const commits = watchFieldCommits(
      root,
      (node, edited) => {
        if (!currentReview() || !own.onConfirm) return;
        // Capture the final typed value before the site's blur handler
        // can replace the input. Never transfer focus to its successor.
        const value = node.value;
        const book = ledgerFor(root);
        const record = book?.peek(edited.node);
        const shown = own.presentation?.action;
        const epoch = JobsOperator.read().epoch;
        queueMicrotask(() => {
          if (!currentReview() || !JobsOperator.canLearn(epoch)) return;
          const original = node;
          if (!node.isConnected) {
            if (
              edited.node !== node ||
              !["text", "textarea"].includes(edited.public.type)
            )
              return;
            const next = readWrittenRow(reader, edited, value, book, record);
            if (!next) return;
            node = next.node;
          }
          const row = own.rows().find((row) => rowContains(row, node));
          if (
            !row ||
            JobsControlFields.blocksCompletion(row.public) ||
            !reader.response(row) ||
            node.getAttribute("aria-expanded") === "true"
          )
            return;
          const item = own.items.get(row.node);
          if (item) item.committedSignature = own.signature(row);
          afterAnswer(own, shown, epoch, original);
        });
      },
      (node) =>
        currentReview() &&
        affected(node) &&
        own
          .rows()
          .find(
            (row) =>
              rowContains(row, node) &&
              (own.items.has(row.node) || own.blocking?.includes(row.node)),
          ),
    );
    own.editing = commits.editing;
    const stopVerification = watchHumanVerification(
      root,
      (state) => {
        own.verificationPending = state.pending;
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
            (own.followup &&
              (record.type === "childList" ||
                [
                  "required",
                  "aria-required",
                  "hidden",
                  "aria-hidden",
                  "inert",
                ].includes(record.attributeName))) ||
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
        "data-error",
        "aria-checked",
        "aria-pressed",
        "aria-expanded",
        "aria-selected",
        "aria-hidden",
        "aria-required",
        "required",
        "hidden",
        "inert",
      ],
    });
    own.dispose = () => {
      own.recovery.clear();
      commits.stop();
      stopVerification();
      stopDialog?.();
      observer.disconnect();
      stopScope?.();
      document.removeEventListener("input", refresh, true);
      document.removeEventListener("change", refresh, true);
      document.removeEventListener(
        "jobs:control-readback",
        refreshReadback,
        true,
      );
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
    const epoch = JobsOperator.read().epoch;
    const task = own.writes.then(() =>
      write(own, id, payload, { ...options, origin }),
    );
    const tail = task.catch(() => {});
    own.writes = tail;
    if (origin === "person" && !payload?.scopeOnly && payload?.continueAction)
      void tail.then((result) => {
        if (result?.ok && own.writes === tail)
          afterAnswer(
            own,
            payload.continueAction,
            epoch,
            null,
            payload.switchId,
          );
      });
    return task;
  }
  function afterAnswer(own, shown, epoch, edited = null, switchId = undefined) {
    if (
      active !== own ||
      own.busy ||
      own.confirming ||
      own.editing() ||
      !own.onConfirm ||
      !own.root.isConnected ||
      own.url !== location.href ||
      !JobsOperator.canLearn(epoch)
    )
      return;
    const rows = own.refresh();
    const data = own.presentation;
    if (!data || !data.canConfirm) return;
    const pending = data.items.filter(pendingReviewItem);
    const ids = new Set(
      [...pending, ...data.blockers].map((item) => item.fieldId),
    );
    const next = rows.find((row) => ids.has(row.public.id));
    if (edited && editingAnotherField(own.root, edited, next)) return;
    if (next) {
      revealField(next);
      return;
    }
    if (
      pending.length ||
      !data.advanceOnAnswer ||
      shown !== data.action ||
      !["fill", "next", "submit"].includes(shown) ||
      data.blockers.some((issue) => issue.fieldId !== verificationIssue.fieldId)
    )
      return;
    void confirm({
      canProceed: () => JobsOperator.canLearn(epoch),
      step: { action: shown, keyboard: false },
      onAdvanced: switchNotice(own, switchId, epoch),
    });
  }
  // Only the surface that initiated this answer can follow the completion.
  // A write acknowledgement can precede validation and dependent fields.
  function switchNotice(own, switchId, epoch) {
    return () => {
      if (!switchId || !JobsOperator.canLearn(epoch)) return;
      void chrome.runtime
        .sendMessage({ type: "jobs:review-advanced", id: own.id, switchId })
        .catch(() => {});
    };
  }
  const { write, confirm, stepChange } = reviewActions({
    activeReview: () => active,
    chosenGlobal,
    withdrawnGlobal,
    note,
  });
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
    const ok = await confirm({
      step: { action: next, keyboard },
      onAdvanced: switchNotice(
        own,
        payload?.switchId,
        JobsOperator.read().epoch,
      ),
    });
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
    !!active && !!root && (active.root === root || root.contains(active.root));
  JobsAIReview = Object.freeze({
    pending: () => !!active,
    pendingFieldIds(root) {
      if (!onPage(root) || active.url !== location.href) return;
      return new Set(
        active.presentation?.items
          .filter((item) => item.fieldId && item.reviewState === "pending")
          .map((item) => item.fieldId),
      );
    },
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
    ready(
      onConfirm,
      action,
      {
        validate = undefined,
        advanceOnAnswer = false,
        followup = undefined,
      } = {},
    ) {
      if (!active) return;
      active.advanceOnAnswer = advanceOnAnswer;
      active.hidden = false;
      active.onConfirm = onConfirm;
      active.action = action;
      active.validate = validate;
      active.followup = followup;
      active.status = "";
      // Items were recorded right after each write, before the site's own
      // re-render settled. Take each automatic answer's baseline once, now
      // that the run is quiet, unless an operator has touched that field.
      const book = ledgerFor(active.root);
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
}
