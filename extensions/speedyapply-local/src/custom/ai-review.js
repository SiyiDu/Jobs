import { loadReviewOptions } from "./review-options.js";
import { createReviewRecovery, reviewRows } from "./review-recovery.js";
import { stableStringify } from "./stable-value.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsReviewPresenter } from "./review-presenter.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { captureCorpusPage } from "./corpus-content.js";
import { JobsOperator } from "./operator-state.js";
import {
  completionIssues,
  completionIssueLabels,
} from "./completion-issues.js";
import { reviewShape } from "./automatic-field-policy.js";
import { locateField } from "./field-location.js";
export var JobsAIReview;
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
    const present = (own, data) => {
      own.presentation = data;
      // Page mutations re-run refresh; an unchanged card needs no new storage
      // write and side-panel round trip. Expansion requests always reach it.
      const key = data && !data.expand ? stableStringify(data) : "";
      if (key && key === own.presented) return;
      own.presented = key;
      if (window === window.top)
        JobsReviewPresenter.show(data, (action, id, payload) =>
          action === "confirm"
            ? confirm()
            : action === "answer"
              ? answer(id, payload)
              : action === "options"
                ? options(id, payload)
                : own.locate(id),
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
          row.raw,
        ]);
      const fieldShape = (row) =>
        stableStringify([
          row.public.question,
          row.public.type,
          row.public.options,
          row.public.conditional,
          row.public.required,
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
          item.members = row ? [node, ...(row.group || [])] : [node];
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
            ]);
          if (schema !== item.schema) {
            item.schema = schema;
            item.schemaVersion = (item.schemaVersion || 0) + 1;
          }
          if (signature !== item.signature) {
            item.signature = signature;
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
                options,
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
              });
          }
          items.push({
            id: item.id,
            fieldId: row?.public.id,
            empty: !response,
            question: item.questionZh || item.question,
            originalQuestion: item.question,
            evidence: item.evidence,
            // Only a value that was already there and then changed is news;
            // filling a blank or answering in this card is not.
            reason: unchanged
              ? item.reason
              : item.answerOrigin
                ? ""
                : item.originalResponse === undefined
                  ? "已在网页填写，请核对"
                  : "网页答案已变化，请核对当前内容",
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
              (!(item.reviewed || item.userAnswered) &&
                (item.needsConfirmation || !unchanged))
                ? "pending"
                : "ready",
            editor,
            error:
              item.error ||
              (incomplete &&
                !row.public.invalid &&
                completionIssueLabels[row.public.completion]) ||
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
        own.canConfirm = !own.confirming && !!own.onConfirm;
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
              : `需要你补充 · ${own.items.size} 项`,
          // Fields outside the card are listed from `blockers`; the line only
          // carries what the list cannot say.
          status:
            own.confirmationError ||
            (own.summary.length
              ? "统一检查这些草稿；需修改前面步骤时可先返回。"
              : own.status),
          action: own.action || "",
          canConfirm: own.canConfirm,
          blockers: completionIssues(rows, JobsControlFields.blocksCompletion),
          items,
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
          evidence = [],
          reason = "",
          failure = false,
          failureLabel = "",
          needsConfirmation = true,
          recoveryOptions = undefined,
          recoveryShape = undefined,
          intended = undefined,
          intendedConfirmation = true,
        } = {},
      ) => {
        if ([...own.items.keys()].some((node) => !node.isConnected)) own.rows();
        if (own.items.has(row.node)) return;
        own.items.set(row.node, {
          id: String(own.items.size),
          fieldKey: JobsControlFields.fieldKey(row),
          fieldShape: fieldShape(row),
          record: JobsFormPipeline.ledgerFor?.(root)?.entry(row),
          question: row.public.question,
          questionZh,
          answerZh,
          intended,
          intendedConfirmation,
          evidence,
          reason,
          failure,
          failureLabel,
          originalResponse: restingCheckbox(row, { needsInput, failure })
            ? undefined
            : reader.response(row)?.response,
          needsInput,
          omitted,
          source,
          needsConfirmation: needsConfirmation !== false,
          recoveryOptions,
          recoveryShape,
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
        const rows = own.rows();
        const node = [...own.items].find(([, item]) => item.id === id)?.[0];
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
          ...[...own.items.values()].map((item) => item.members || []),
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
      const refresh = (event) => {
        // A card write mutates its control many times; its own completion
        // refreshes once instead of rescanning the form for every mutation.
        if (
          own.busy ||
          (event && !affected(event.composedPath?.()[0] || event.target)) ||
          queued
        )
          return;
        if (event) {
          const target = event.composedPath?.()[0] || event.target;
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
          if (active === own) own.refresh();
        });
      };
      document.addEventListener("input", refresh, true);
      document.addEventListener("change", refresh, true);
      // Workday can commit/remove a pill without an input/change event.
      const observer = new MutationObserver((records) => {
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
          "aria-expanded",
          "aria-selected",
        ],
      });
      own.dispose = () => {
        own.recovery.clear();
        observer.disconnect();
        document.removeEventListener("input", refresh, true);
        document.removeEventListener("change", refresh, true);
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
      const expected = item.signature;
      const reviewed = (currentRow) => {
        const card = JobsFormPipeline.ledgerFor(own.root)?.peek(node)?.card;
        if (card) card.shape = reviewShape(currentRow);
        item.question = currentRow.public.question;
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
          if (!row || row.public.invalid || !own.reader.response(row))
            throw Error("网页当前答案仍需检查，请先完成该题。");
          if (
            origin === "person" &&
            own.reader.response(row)?.response !== item.originalResponse
          )
            captureCorpusPage(node);
          reviewed(row);
          return { ok: true };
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
        if (
          origin === "person" &&
          own.reader.response(after)?.response !== item.originalResponse
        )
          captureCorpusPage(node);
        // Recovery options belong to the editor; review the live readback.
        reviewed(after);
        JobsAnswerMemory?.remember(item.question, node, {
          requireReview: true,
          learn: origin === "person",
          origin,
        });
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
              own.reader.scan().find((row) => row.node === node)?.public.invalid
            ? "网页未接受这个答案，请检查该题。"
            : "未能确认这次填写，请点题目核对网页当前答案。";
        return { error: item.error };
      } finally {
        own.busy = false;
        if (active === own) own.refresh();
      }
    }
    async function confirm({ canProceed = () => true, source = "user" } = {}) {
      const own = active;
      if (!own || own.confirming || !own.onConfirm) return false;
      own.confirmationError = "";
      own.confirming = own.draining = true;
      own.refresh();
      try {
        // Answers already chosen in the card land before confirmation.
        await own.writes;
        own.draining = false;
        if (active !== own || own.busy || !own.onConfirm) return false;
        if (!canProceed()) throw Error("补答命令已过期或页面已变化");
        own.busy = true;
        const result = await own.onConfirm(
          [...own.items.keys()],
          () => own.dispose(),
          {
            canProceed,
          },
        );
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
    function block(event) {
      if (
        !active ||
        (event.type === "click" &&
          !JobsControlFields.continuation(event.target))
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
      if (message.action === "locate") {
        reply(active.locate(message.itemId));
        return;
      }
      if (message.action === "confirm") {
        confirm().then((ok) => reply({ ok }));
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
          ready: !own.busy && !!own.onConfirm,
          action: own.action || "fill",
          items: [...own.items].map(([node, item]) => ({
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
        return confirm({ canProceed, source: "remote" });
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
        active.summary = items;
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
      },
      confirm,
    });
  })();
}
