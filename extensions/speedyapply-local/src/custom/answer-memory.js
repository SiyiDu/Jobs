import { isChoiceType } from "./field-input-type.js";
import { answered } from "./field-ledger.js";
import { answerContextForRow } from "./field-description.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsOperator } from "./operator-state.js";
import { sameValue } from "./stable-value.js";
export var JobsAnswerMemory;
let initialized = false;
export function initializeAnswerMemory(page) {
  if (initialized) return;
  initialized = true;
  (() => {
    let session;
    // Surfaces showing a field's 以后所有公司都这样答 choice (the review card
    // and console through ai-review, the control beside 生成回答) are told
    // when it changes, whichever surface changed it.
    const scopeListeners = new Set();
    const watched = (node, change) => {
      const before = session?.scopeOf(node);
      const result = change();
      const after = session?.scopeOf(node);
      if (node && after !== before) {
        // A withdrawn choice whose all-companies answer the website already
        // holds: only the website can delete that answer.
        const detail = {
          hadGlobal: after !== "global" && !!session?.savedGlobal(node),
        };
        for (const listener of scopeListeners)
          try {
            listener(node, detail);
          } catch {}
      }
      return result;
    };
    const note = (type, node) => {
      try {
        JobsDiagnostics?.note(type, node);
      } catch {}
    };
    const send = async (data) => {
      const result = await chrome.runtime.sendMessage({
        type: "saveResponses",
        data,
      });
      if (!result?.ok)
        throw Error(
          result?.error || "Saved Responses did not acknowledge the write",
        );
    };
    const reconfirmed = async (data) => {
      const result = await chrome.runtime.sendMessage({
        type: "jobs:responses-reconfirm",
        data,
      });
      if (!result?.ok)
        throw Error(result?.error || "Saved Responses did not renew");
    };
    function start(
      root,
      enabled,
      save = send,
      scope = () => root,
      renew = reconfirmed,
    ) {
      session?.stop();
      session = null;
      if (!enabled) return;
      const doc = root.ownerDocument || root,
        view = doc.defaultView;
      const reader = JobsControlFields.create(doc, scope);
      let lastRows = [];
      const pending = new Map(),
        review = new Map(),
        timers = new Map(),
        inFlight = new Set(),
        userChoices = new WeakSet(),
        selectedLabels = new WeakMap(),
        // 以后所有公司都这样答 chosen for a generated answer (manual-answer.js):
        // node -> {question, via, saved}. The all-companies answer is the
        // field's value once the person has seen it: saved at their first
        // edit, when they leave the field, continue the page or confirm its
        // review; later edits keep updating it. Until then the draft is only
        // this company's answer.
        globalChoice = new Map(),
        // Fields whose all-companies answer this session sent to be saved:
        // it stays on the website whatever the field's choice is later, so
        // every withdrawal names the website (hadGlobal).
        globalSaved = new WeakSet(),
        disposers = [];
      const isChoice = (row) =>
        ["checkbox", "custom-checkbox"].includes(row.public.type) ||
        isChoiceType(row.public.type);
      // In an editable ARIA combo the query can survive closing the menu.
      // Keep the option the person actually pressed, before the portal unmounts.
      const editableCombo = (row) =>
        row.widget === "aria-combobox" &&
        row.group.find((item) => item.matches?.("input:not([readonly])"));
      function rememberPress(row, target, event) {
        userChoices.add(row.node);
        const input = editableCombo(row);
        if (!input) return;
        const activeId =
          input.getAttribute("aria-activedescendant") ||
          row.node.getAttribute("aria-activedescendant");
        const option =
          event.type === "pointerdown"
            ? target.closest('[role="option"]')
            : event.key === "Enter" &&
              row.group.find(
                (item) =>
                  item.matches?.('[role="option"]') &&
                  (activeId
                    ? item.id === activeId
                    : item.getAttribute("aria-selected") === "true"),
              );
        if (option && row.group.includes(option))
          selectedLabels.set(
            row.node,
            option.textContent.replace(/\s+/g, " ").trim(),
          );
        else selectedLabels.delete(row.node);
      }
      let active = true;
      const key = (record) =>
        JSON.stringify(
          [record.question, record.section || "", record.description || ""].map(
            (text) => text.normalize("NFKC").trim().toLowerCase(),
          ),
        );
      function flush() {
        for (const timer of timers.values()) view.clearTimeout(timer);
        timers.clear();
        let entries = [...pending.entries()].filter(
          ([, item]) =>
            !inFlight.has(item) &&
            JobsOperator?.canLearn(item.record.operatorEpoch),
        );
        if (!entries.length) return;
        const profile = page.JobsPageSession?.profile?.();
        if (profile && JobsProfileAnswers) {
          const country = JobsProfileAnswers.scope(
            reader.scan().map((row) => row.public),
          );
          entries = entries.filter(([id, item]) => {
            if (!JobsProfileAnswers.covers(item.record, profile, { country }))
              return true;
            pending.delete(id);
            return false;
          });
        }
        if (!entries.length) return;
        for (const [, item] of entries) {
          inFlight.add(item);
          note("memory_save_requested", item.node);
        }
        let task;
        try {
          task = save(entries.map(([, item]) => item.record));
        } catch (error) {
          task = Promise.reject(error);
        }
        void Promise.resolve(task).then(
          () => {
            for (const [id, item] of entries) {
              inFlight.delete(item);
              if (pending.get(id) === item) pending.delete(id);
              note("memory_saved", item.node);
            }
          },
          () => {
            // Retain the latest value for the next real interaction/blur/pagehide.
            // No silent success and no infinite background retry loop.
            for (const [, item] of entries) {
              inFlight.delete(item);
              note("memory_save_failed", item.node);
            }
          },
        );
      }
      function queue(
        record,
        node,
        immediate = false,
        operator = JobsOperator?.read(),
      ) {
        if (
          !active ||
          !record ||
          operator?.mode !== "person" ||
          !JobsOperator?.canLearn(operator.epoch) ||
          record.question.length > 4000 ||
          record.response.length > 4000
        )
          return false;
        if (!record.jobKey) {
          const jobKey = JobsJobMatch?.key(doc.location.href);
          if (!jobKey || JSON.parse(jobKey)[1] === "exact") {
            note("memory_job_scope_unavailable", node);
            return false;
          }
          record = { ...record, jobKey };
        }
        // The options the person chose from: those of the field read when the
        // answer was given, else of the row last read for a page interaction.
        const seen = lastRows.find((row) => row.node === node)?.public.options;
        record = {
          ...record,
          ...(!record.options?.length && seen?.length
            ? { options: seen.map(({ label }) => label) }
            : {}),
          origin: "person",
          operatorEpoch: operator.epoch,
          ruleVersion: 3,
          context: {
            jobKey: record.jobKey,
            companyKey: JobsJobMatch?.companyFromKey(record.jobKey) || "",
            country:
              JobsProfileAnswers.scope(lastRows.map((row) => row.public)) || "",
            capturedAt: new Date().toISOString(),
          },
        };
        const scopeRoot = scope();
        // An automatic answer is not the person's own, except when the person
        // chose 以后所有公司都这样答 for it: that explicit choice (only from
        // remember(), after their confirmation) saves the page's answer.
        if (record.scope !== "global" && answered(scopeRoot)?.has(node)) {
          pending.delete(key(record));
          return false;
        }
        const id = key(record);
        // Replace intermediate edits immediately, but evaluate Profile coverage
        // once per save batch using the current form's country and Profile.
        pending.set(id, { record, node });
        view.clearTimeout(timers.get(id));
        if (immediate) flush();
        else timers.set(id, view.setTimeout(flush, 500));
        return true;
      }
      function rowsFor(target) {
        if (!target?.closest) return [];
        const label = target.closest("label"),
          control = label?.control;
        const popup = target.closest('[role="listbox"]');
        const matches = (row) =>
          row.node === target ||
          row.node.contains(target) ||
          row.node === control ||
          row.group.some(
            (node) =>
              node === target || node.contains(target) || node === control,
          ) ||
          (popup?.id && row.node.getAttribute("aria-controls") === popup.id);
        const known = lastRows.filter(matches);
        if (known.length) {
          const current = known.map((row) => reader.read(row)).filter(Boolean);
          if (current.length === known.length) {
            lastRows = lastRows.map(
              (row) => current.find((item) => item.node === row.node) || row,
            );
            return current;
          }
        }
        lastRows = reader.scan();
        return lastRows.filter(matches);
      }
      // Save the field's current value with its held all-companies choice;
      // true when a save was queued.
      function commitGlobal(node, immediate = true) {
        const item = globalChoice.get(node);
        if (!item || !node.isConnected) return false;
        return own.remember(item.question, node, {
          scope: "global",
          via: item.via,
          immediate,
        });
      }
      const commitHeld = () => {
        for (const [node, item] of globalChoice)
          if (!item.saved) commitGlobal(node);
      };
      function capture(rows, immediate, operator = JobsOperator?.read()) {
        for (const row of rows) {
          // Even a user correction of an AI draft waits for the same confirmation.
          if (review.has(row.node)) continue;
          if (editableCombo(row) && selectedLabels.get(row.node) !== row.raw)
            continue;
          // The person's edit of a generated answer is the all-companies
          // answer they chose for it, not this company's exception. An edit
          // that leaves nothing to save (cleared, invalid) also drops the
          // value an earlier edit queued; the choice stays for the next one.
          if (globalChoice.has(row.node)) {
            if (!commitGlobal(row.node, immediate)) {
              own.cancel(row.node);
              note("memory_not_captured", row.node);
            }
            continue;
          }
          const record = reader.response(row);
          if (record && !row.descriptionIncomplete)
            queue(
              { ...record, ...answerContextForRow(row) },
              row.node,
              immediate,
              operator,
            );
          else {
            own.cancel(row.node);
            note("memory_not_captured", row.node);
          }
        }
      }
      function interaction(event) {
        if (!active || !event.isTrusted || event.isComposing) return;
        const operator = JobsOperator?.read();
        if (operator?.mode !== "person") return;
        const target = event.composedPath?.()[0] || event.target;
        if (event.type === "pointerdown" || event.type === "keydown") {
          for (const row of rowsFor(target))
            if (isChoice(row)) rememberPress(row, target, event);
          return;
        }
        if (event.type === "focusout") {
          if (globalChoice.get(target)?.saved === false) commitGlobal(target);
          flush();
          return;
        }
        const immediate = event.type === "change";
        // HTMLElement.click() produces trusted native change/input events even
        // though its click is synthetic. A choice needs real user intent first.
        if (event.type === "input" || immediate) {
          const rows = rowsFor(target).filter(
            (row) => !isChoice(row) || userChoices.has(row.node),
          );
          capture(rows, immediate);
          if (immediate) for (const row of rows) userChoices.delete(row.node);
        }
        if (event.type === "click" || event.type === "keyup") {
          if (
            event.type === "keyup" &&
            ![
              " ",
              "Enter",
              "ArrowUp",
              "ArrowDown",
              "ArrowLeft",
              "ArrowRight",
            ].includes(event.key)
          )
            return;
          // A scripted label.click() can forward a trusted click to its input.
          // Trust click plus real pointer/keyboard intent, not isTrusted alone.
          // Native checkboxes report their committed state in input/change.
          // A label click can run before the browser activates its checkbox.
          const candidates = rowsFor(target).filter(
            (row) =>
              isChoice(row) &&
              row.public.type !== "checkbox" &&
              (event.type === "keyup" || userChoices.has(row.node)),
          );
          if (candidates.length) {
            // Custom controls can commit after the click microtask. Watch only
            // controls touched by this real interaction, never the whole page.
            const changes = new view.MutationObserver(() => {
              if (active)
                capture(
                  reader
                    .scan()
                    .filter((row) =>
                      candidates.some((before) => before.node === row.node),
                    ),
                  true,
                  operator,
                );
            });
            for (const row of candidates)
              changes.observe(
                row.node.closest(
                  'fieldset,[role="radiogroup"],.ashby-application-form-field-entry',
                ) ||
                  row.node.parentElement ||
                  row.node,
                { attributes: true, childList: true, subtree: true },
              );
            const timeout = view.setTimeout(() => changes.disconnect(), 1500);
            disposers.push(() => {
              changes.disconnect();
              view.clearTimeout(timeout);
            });
          }
          view.queueMicrotask(() => {
            if (active && candidates.length) {
              capture(
                reader
                  .scan()
                  .filter((row) =>
                    candidates.some((before) => before.node === row.node),
                  ),
                true,
                operator,
              );
              for (const row of candidates) userChoices.delete(row.node);
            }
          });
          // The person continues the page they have seen.
          if (JobsControlFields.continuation(target)) commitHeld();
          if (target?.closest?.('button,input[type="submit"],[role="button"]'))
            flush();
        }
      }
      function on(target, type, fn) {
        target.addEventListener(type, fn, true);
        disposers.push(() => target.removeEventListener(type, fn, true));
      }
      for (const type of [
        "pointerdown",
        "keydown",
        "input",
        "change",
        "focusout",
        "click",
        "keyup",
      ])
        on(root, type, interaction);
      on(doc, "submit", flush);
      on(view, "pagehide", flush);
      const own = {
        flush,
        stop({ discard = false } = {}) {
          if (discard) {
            for (const timer of timers.values()) view.clearTimeout(timer);
            timers.clear();
            pending.clear();
            review.clear();
            inFlight.clear();
            globalChoice.clear();
          } else flush();
          active = false;
          for (const dispose of disposers) dispose();
        },
        remember(
          question,
          node,
          {
            requireReview = false,
            learn = true,
            origin = JobsOperator?.read().mode,
            // "global" only when the person chose 以后所有公司都这样答;
            // the worker otherwise saves for this company or this job.
            scope = undefined,
            // How the person gave it, when not on the page itself.
            via = undefined,
            immediate = true,
          } = {},
        ) {
          learn = learn && origin === "person" && JobsOperator?.canLearn();
          scope = scope === "global" ? scope : undefined;
          // A field has one all-companies choice: its latest answer's. An
          // answer saved from the page (a generation, its choice changed, a
          // confirmation) replaces what a review card held for the field; an
          // answer awaiting review replaces a choice held from the page.
          if (!requireReview) {
            review.delete(node);
            // Saving the field for this company ends its all-companies choice.
            if (!scope) globalChoice.delete(node);
          } else globalChoice.delete(node);
          if (requireReview && active && question && node?.isConnected) {
            review.set(node, {
              question,
              learn,
              operatorEpoch: JobsOperator?.read().epoch,
              scope,
              via,
            });
            note(
              learn
                ? "memory_awaiting_review"
                : "memory_profile_or_unknown_skipped",
              node,
            );
            return;
          }
          if (!learn) {
            note("memory_profile_or_unknown_skipped", node);
            return;
          }
          if (
            !active ||
            !node?.isConnected ||
            node.disabled ||
            node.readOnly ||
            node.closest('[aria-invalid="true"]') ||
            (node.willValidate && !node.validity.valid)
          )
            return;
          const row = reader.scan().find((item) => item.node === node);
          if (row?.descriptionIncomplete) return;
          const record = row && reader.response(row);
          if (row?.public.conditional) {
            if (!record) return;
            question = record.question;
          }
          // Generate Answer supplies its adapter's question for unlabelled textareas.
          const response =
            record?.response ||
            (node.matches("textarea") ? node.value.trim() : "");
          if (question && response) {
            // Retain the source posting as provenance. The saved-answer matcher
            // derives its company scope, so another role at this employer can
            // reuse a confirmed answer without sharing it with other employers.
            const jobKey = JobsJobMatch?.key(doc.location.href);
            if (!jobKey || JSON.parse(jobKey)[1] === "exact") {
              note("memory_job_scope_unavailable", node);
              return;
            }
            if (scope) globalChoice.set(node, { question, via, saved: true });
            const queued = queue(
              {
                question,
                response,
                ...(row ? answerContextForRow(row) : {}),
                jobKey,
                // An answer given on a review card or the console was never
                // touched on the page, so no interaction read its row; the
                // saved options let the same question reuse it exactly.
                ...(row?.public.options?.length
                  ? { options: row.public.options.map(({ label }) => label) }
                  : {}),
                ...(scope ? { scope } : {}),
                ...(via ? { via } : {}),
              },
              node,
              immediate,
            );
            if (scope && queued) globalSaved.add(node);
            return queued;
          }
        },
        // The person chose 以后所有公司都这样答 for an answer they have not
        // seen yet: it becomes the all-companies answer once they have.
        holdGlobal(question, node, { via = undefined } = {}) {
          if (active && question && node?.isConnected)
            globalChoice.set(node, { question, via, saved: false });
        },
        // The field's current all-companies choice, which every surface shows
        // and confirmation saves: "global" or "".
        scopeOf(node) {
          const item = review.get(node);
          return (
            item
              ? item.learn && item.scope === "global"
              : globalChoice.has(node)
          )
            ? "global"
            : "";
        },
        // Whether this session saved an all-companies answer for the field
        // (it stays on the website until the person deletes it there).
        savedGlobal: (node) => globalSaved.has(node),
        // Ends a field's all-companies choice held from the page; true when
        // an all-companies answer was already saved for it.
        releaseGlobal(node) {
          globalChoice.delete(node);
          return globalSaved.has(node);
        },
        // The person withdrew 以后所有公司都这样答 from an answer saved from the
        // page (beside 生成回答), on any surface: the field's current answer
        // is saved again for this company. hadGlobal says an all-companies
        // answer was already saved, which only the website can delete.
        withdrawGlobal(node, { question = undefined, via = undefined } = {}) {
          const held = globalChoice.get(node);
          globalChoice.delete(node);
          const asked = question || held?.question;
          if (asked && node?.isConnected)
            own.remember(asked, node, { via: via || held?.via });
          return { hadGlobal: globalSaved.has(node) };
        },
        followReview(node, replacement) {
          if (!review.has(node) || review.has(replacement)) return;
          review.set(replacement, review.get(node));
          review.delete(node);
          own.cancel(node);
        },
        confirmReview(nodes) {
          for (const node of nodes)
            if (review.has(node)) {
              const item = review.get(node);
              if (item.learn && JobsOperator?.canLearn(item.operatorEpoch))
                own.remember(item.question, node, {
                  scope: item.scope,
                  via: item.via,
                });
              review.delete(node);
            }
          // The person confirmed the page they saw, generated answers included.
          commitHeld();
        },
        // A saved answer confirmed before the Profile changed came back as a
        // preselection. answered() keeps that automatic write out of learning,
        // so the person's confirmation of it unchanged only renews the saved
        // record's capture time (same person operator, worker-checked).
        reconfirm(items) {
          const operator = JobsOperator?.read();
          if (
            !active ||
            operator?.mode !== "person" ||
            !JobsOperator?.canLearn(operator.epoch) ||
            !items?.length
          )
            return;
          const rows = reader.scan();
          // Only while the page still shows exactly the value it was given,
          // read in the control's own shape: a search choice with no listed
          // options is given its saved text and shows it as one selection.
          // The worker then compares what the page shows with the record.
          const shows = (raw, value) =>
            sameValue(raw, value) ||
            (Array.isArray(raw) &&
              raw.length === 1 &&
              typeof value === "string" &&
              sameValue(raw[0], value));
          const data = items.flatMap(({ node, savedKey, value }) => {
            const row = rows.find((item) => item.node === node),
              response = row && reader.response(row)?.response;
            return typeof savedKey === "string" &&
              typeof response === "string" &&
              shows(row.raw, value)
              ? [
                  {
                    savedKey,
                    value: row.raw,
                    response,
                    operatorEpoch: operator.epoch,
                  },
                ]
              : [];
          });
          if (!data.length) return;
          let task;
          try {
            task = renew(data);
          } catch (error) {
            task = Promise.reject(error);
          }
          void Promise.resolve(task).catch(() =>
            note("memory_reconfirm_failed", items[0].node),
          );
        },
        discardReview(nodes) {
          for (const node of nodes) review.delete(node);
        },
        // What confirmation would save for a field, so a withdrawn choice can
        // put it back exactly.
        peekReview(node) {
          const item = review.get(node);
          return item ? { ...item } : null;
        },
        restoreReview(node, item) {
          if (item && node?.isConnected) review.set(node, { ...item });
          else review.delete(node);
        },
        cancel(node) {
          for (const [id, item] of pending)
            if (item.node === node) {
              pending.delete(id);
              view.clearTimeout(timers.get(id));
              timers.delete(id);
            }
        },
      };
      session = own;
      return own;
    }
    function configure(enabled, ctx) {
      const own = start(document, enabled, send, () => {
        if (page.JobsPageSession) return page.JobsPageSession.root();
        const forms = Array.from(document.querySelectorAll("form")).filter(
          (node) => !node.closest('[hidden],[aria-hidden="true"]'),
        );
        return forms.length === 1 ? forms[0] : null;
      });
      ctx?.onInvalidated?.(() => {
        if (session === own) {
          own?.stop();
          session = null;
        }
      });
    }
    JobsAnswerMemory = Object.freeze({
      configure,
      start,
      stop: (options = {}) => {
        session?.stop(options);
        session = null;
      },
      remember: (question, node, options) =>
        watched(node, () => session?.remember(question, node, options)),
      holdGlobal: (question, node, options) =>
        watched(node, () => session?.holdGlobal(question, node, options)),
      releaseGlobal: (node) =>
        watched(node, () => session?.releaseGlobal(node) ?? false),
      withdrawGlobal: (node, options) =>
        watched(
          node,
          () => session?.withdrawGlobal(node, options) ?? { hadGlobal: false },
        ),
      scopeOf: (node) => session?.scopeOf(node),
      savedGlobal: (node) => !!session?.savedGlobal(node),
      // Calls `listener(node, {hadGlobal})` when a field's choice changed
      // (hadGlobal: withdrawn from an all-companies answer already saved);
      // returns the function that stops it.
      onScopeChange(listener) {
        scopeListeners.add(listener);
        return () => scopeListeners.delete(listener);
      },
      confirmReview: (nodes) => session?.confirmReview(nodes),
      reconfirm: (items) => session?.reconfirm(items),
      followReview: (node, replacement) =>
        session?.followReview(node, replacement),
      discardReview: (nodes) => session?.discardReview(nodes),
      peekReview: (node) => session?.peekReview(node) ?? null,
      restoreReview: (node, item) =>
        watched(node, () => session?.restoreReview(node, item)),
      cancel: (node) => session?.cancel(node),
      flush: () => session?.flush(),
    });
  })();
}
