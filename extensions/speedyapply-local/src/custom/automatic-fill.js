import { requestAnswerBatch } from "./request-answers.js";
import { completionIssues, optionalBlank } from "./completion-issues.js";
import { stableStringify } from "./stable-value.js";
import { watchHumanVerification } from "./human-verification.js";
import { bindCorpusPage, captureCorpusPage } from "./corpus-content.js";
import { searchAnswerSpec } from "./search-answer.js";
import { profileEntry } from "./profile-entry.js";
import {
  prepareAnswerBatch,
  handleAnswerWriteFailure,
} from "./prepare-answers.js";
import { captureFormDocument } from "./form-context.js";
import { createDraftReview } from "./draft-review.js";
import { JobsOperator } from "./operator-state.js";
import { matchesAnswerRequest } from "./answer-proof.js";
import { createRunState } from "./run-state.js";
import { createFlow, adoptNavigation } from "./automatic-flow.js";
import { reloadOnce, touchPage } from "./site-error-reload.js";
import { diagnosticGuard } from "./diagnostic-evidence.js";
import {
  canReportProfileFailure,
  reportRunStop,
  retainRunStop,
} from "./run-stop.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsPageSession } from "./control-content.js";
import { JobsAnswerResolver } from "./answer-resolver.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsOperationContext } from "./operation-context.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { JobsSubmissionGuard } from "./submission-guard.js";
import { restoreReview, finishRecovery } from "./recover-review.js";
import {
  automaticFillPolicy,
  shape,
  reviewShape,
  answerNeedsReview,
  reviewFailure,
  failurePhase,
  readyPhase,
  canRetryRun,
  validationPhases,
  stoppedPhases,
  retainRunFailure,
  createAttemptReader,
  gapReason,
} from "./automatic-field-policy.js";
export var JobsAutomatic;
let initialized = false;
export function initializeAutomaticFill() {
  if (initialized) return;
  initialized = true;
  (() => {
    const runs = new WeakMap(),
      ids = new WeakMap(),
      owners = new WeakMap(),
      pendingRuns = new Set();
    let serial = 0,
      latest = null;
    const note = (type, node, detail) =>
      JobsDiagnostics?.note(type, node, detail);
    const isChoice = (row) =>
      JobsControlFields.choiceTypes.includes(row.public.type);
    const transitionPhases = new Set(["submitting", "awaiting-transition"]);
    const needsReview = () => JobsAIReview.pending();
    const supplement = (row) =>
      JobsControlFields.needsAnswer({ ...row.public, required: true });
    const fieldKey = (root) =>
      JobsControlFields.create(document, () => root)
        .scan()
        .map((row) => {
          if (!ids.has(row.node)) ids.set(row.node, ++serial);
          return ids.get(row.node);
        })
        .join(",");
    function observe(options) {
      let active = true,
        failed = false,
        resume = options.jobsRecovery === true,
        stopWatching = () => {},
        ownedRun = null,
        lastRun = null;
      const page = options.pageSession || { phase: null };
      const failureReader = JobsControlFields.create(document);
      function checkFailure() {
        if (!active || failed) return failed;
        const failure = failureReader.pageFailure();
        if (!failure) return false;
        failed = true;
        stopWatching();
        if (lastRun) JobsAIReview.release?.(lastRun.root);
        page.phase = "site-error";
        note("auto_site_error", null, failure.code);
        options.setMessage(page.phase);
        reloadOnce(failure, () => active && failureReader.pageFailure());
        return true;
      }
      // A fatal page may replace the entire form while its adapter is waiting.
      const failureObserver = new MutationObserver(checkFailure);
      if (JobsPlatformConfig.detect(document).vpsFailure)
        failureObserver.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      const owner = {
        current: () => active && !checkFailure(),
        owns: (record) => lastRun === record,
        previous(root, key) {
          return lastRun?.key === key &&
            (lastRun.root.contains(root) || root.contains(lastRun.root))
            ? lastRun
            : null;
        },
        begin(record) {
          record.resume = resume;
          resume = false;
          ownedRun = lastRun = record;
          stopWatching();
        },
        end(record) {
          if (ownedRun === record) {
            ownedRun = null;
            // Keep this owner's cause until another run or site confirmation.
            if (
              active &&
              lastRun === record &&
              !record.current() &&
              record.controller.signal.reason !== "manual_navigation" &&
              [
                "in-progress",
                "ai-thinking",
                "ai-filling",
                "checking",
                "profile-unavailable",
              ].includes(page.phase)
            ) {
              publish(retainRunStop(record));
              return;
            }
            if (
              record.current() &&
              (stoppedPhases.has(page.phase) ||
                transitionPhases.has(page.phase))
            )
              watch();
          }
        },
      };
      const manualContinue = (event) => {
        const button = JobsControlFields.continuation(
          event.composedPath?.()[0] || event.target,
        );
        if (!event.isTrusted || !button || needsReview()) return;
        if (lastRun) lastRun.controller.abort("manual_navigation");
        ownedRun = null;
        publish(
          /submit/i.test(button.textContent)
            ? "submitting"
            : "awaiting-transition",
        );
      };
      document.addEventListener("click", manualContinue, true);
      const stop = () => {
        active = false;
        stopWatching();
        failureObserver.disconnect();
        document.removeEventListener("click", manualContinue, true);
        if (lastRun) JobsAIReview.release?.(lastRun.root);
      };
      options.ctx?.onInvalidated?.(stop);
      window.addEventListener("pagehide", stop, { once: true });
      function publish(message, metadata = undefined) {
        if (!active || checkFailure()) return;
        stopWatching();
        let publication;
        if (page.phase !== message || metadata) {
          page.phase = message;
          publication = options.setMessage(message, metadata);
        }
        if (
          !ownedRun &&
          (stoppedPhases.has(message) || transitionPhases.has(message))
        )
          watch();
        return publication;
      }
      function watch() {
        stopWatching();
        const root = lastRun?.root.isConnected
          ? lastRun.root
          : JobsPageSession?.root();
        if (!root) return;
        const url = location.href,
          reader = JobsControlFields.create(document, () => root);
        let errorTimer,
          refreshTimer,
          completionKey = "";
        const refresh = () => {
          if (checkFailure()) return;
          if (!active || !reader.visible(root) || location.href !== url) {
            stopWatching();
            return;
          }
          if (ownedRun || needsReview()) return;
          const state = reader.state({ review: lastRun?.review });
          if (state.busy) {
            clearTimeout(errorTimer);
            errorTimer = null;
            return;
          }
          if (
            transitionPhases.has(page.phase) &&
            state.phase !== "human-verification"
          ) {
            if (!validationPhases.has(state.phase)) {
              clearTimeout(errorTimer);
              errorTimer = null;
              return;
            }
            // Submit temporarily changes validation while the ATS saves. Only
            // an error that survives a quiet interval is an actionable failure.
            if (!errorTimer)
              errorTimer = setTimeout(() => {
                errorTimer = null;
                const currentState = reader.state();
                if (
                  active &&
                  !ownedRun &&
                  reader.visible(root) &&
                  location.href === url &&
                  !currentState.busy &&
                  validationPhases.has(currentState.phase)
                ) {
                  publish(currentState.phase);
                }
              }, 350);
            return;
          }
          // A missing review control is not proof that its answer is complete.
          // Reuse the confirmation check until this run's fields are readable.
          if (
            state.phase === "page-complete" &&
            lastRun?.hasIncompleteReview?.()
          ) {
            if (page.phase !== "complete-required") {
              page.phase = "complete-required";
              options.setMessage(page.phase);
            }
            return;
          }
          const next =
            state.phase === "page-complete"
              ? state.rows.length || lastRun?.review
                ? page.phase === "autofill-complete"
                  ? page.phase
                  : readyPhase(lastRun)
                : "unsupported-fields"
              : state.phase;
          const nextKey = stableStringify(
            completionIssues(state.rows, JobsControlFields.blocksCompletion),
          );
          if (next !== page.phase || nextKey !== completionKey) {
            completionKey = nextKey;
            page.phase = next;
            options.setMessage(next);
          }
        };
        // Coalesce passive DOM/input updates; active readiness stays immediate.
        const scheduleRefresh = () => {
          if (refreshTimer != null) return;
          refreshTimer = setTimeout(() => {
            refreshTimer = null;
            refresh();
          }, 100);
        };
        const stopVerification = watchHumanVerification(root, scheduleRefresh);
        const observer = new MutationObserver(scheduleRefresh);
        observer.observe(root, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        root.addEventListener("input", scheduleRefresh, true);
        root.addEventListener("change", scheduleRefresh, true);
        stopWatching = () => {
          clearTimeout(errorTimer);
          clearTimeout(refreshTimer);
          observer.disconnect();
          stopVerification();
          root.removeEventListener("input", scheduleRefresh, true);
          root.removeEventListener("change", scheduleRefresh, true);
          stopWatching = () => {};
        };
        refresh();
      }
      const wrapped = {
        ...options,
        async getProfile(...args) {
          if (checkFailure()) throw Error("Workday 页面出错，停止自动填写");
          if (
            active &&
            !ownedRun &&
            !needsReview() &&
            !page.phase?.startsWith("stopped-")
          )
            publish("in-progress");
          const profile = await options.getProfile(...args);
          if (checkFailure()) throw Error("Workday 页面出错，停止自动填写");
          return profile;
        },
        setMessage(message, metadata = undefined) {
          if (!active || checkFailure()) return;
          // Adapters report facts; only the active pipeline owns its page.phase.
          // In particular a delayed field-error callback cannot interrupt AI.
          if (ownedRun) {
            // Preserve a terminal signal from synchronous adapter navigation.
            if (message === null && transitionPhases.has(page.phase))
              publish(null);
            return;
          }
          if (
            page.phase?.startsWith("stopped-") &&
            !["confirmed", "already-applied"].includes(message)
          )
            return;
          if (needsReview()) {
            publish("ai-review");
            return;
          }
          if (transitionPhases.has(page.phase) && stoppedPhases.has(message))
            return;
          // Adapter reports update status; adapters start their own steps.
          publish(retainRunFailure(lastRun, message), metadata);
        },
      };
      owner.publish = publish;
      owners.set(wrapped.setMessage, owner);
      return wrapped;
    }
    function advance(options) {
      if (JobsPlatformConfig.appliedStatus(document)) {
        note("auto_blocked", null, "already_applied");
        options.setMessage?.("already-applied");
        return Promise.resolve(false);
      }
      const root = options.root || JobsPageSession?.root();
      const owner = owners.get(options.setMessage);
      if (!options.resolveAnswers)
        options = { ...options, resolveAnswers: JobsAnswerResolver?.resolve };
      if (owner && !owner.current()) return Promise.resolve(false);
      if (!root) {
        options.setMessage?.("plugin-error");
        note("auto_blocked", null, "Missing or ambiguous application form");
        return Promise.resolve(false);
      }
      // The adapter may name a Workday step while observation names its parent.
      // They are one operation, not two independently billable supplement runs.
      for (const record of pendingRuns)
        if (
          record.current() &&
          (record.root.contains(root) || root.contains(record.root))
        ) {
          // A run without the step's fill (a queue resume, a page-control command)
          // must not swallow the adapter's run that brings it: cancel that run and
          // start the step's complete run once it has ended.
          if (options.fill && !record.fill) {
            record.superseded = true;
            record.controller.abort("cancelled");
            JobsAIReview.release?.(record.root);
            note("auto_run_superseded", null, record.action);
            return record.task.then(() => advance(options));
          }
          return adoptNavigation(record, options, note);
        }
      // Each form/step owns one attempt. No repeated AI bill or repeated submit.
      const key = fieldKey(root);
      const old = runs.get(root) || owner?.previous(root, key);
      if (old?.requestFailed && (options.retry || old.owner !== owner)) {
        JobsAIReview.release(root);
        old.superseded = true;
      }
      if (old?.current() && old.key === key && needsReview())
        return adoptNavigation(old, options, note);
      const retry = canRetryRun(old, options, needsReview());
      if (
        old &&
        !old.superseded &&
        ((!retry &&
          old.owner === owner &&
          old.key === key &&
          (old.action === (options.action || "submit") ||
            options.action === "fill")) ||
          (old.submitted &&
            (old.url === location.href ||
              JobsJobMatch?.same(old.url, location.href))))
      ) {
        if (old.phase && stoppedPhases.has(old.phase))
          owner?.publish(old.phase);
        return old.task;
      }
      const url = location.href,
        canProceed = options.canProceed || (() => true);
      const visibility = JobsControlFields.create(document, () => root);
      const { flow, controller } = createRunState(root, (from, to) =>
        note("auto_state_transition", null, JSON.stringify({ from, to })),
      );
      const record = {
        controller,
        root,
        key,
        url,
        owner,
        flow,
        fill: !!options.fill,
        review: options.review === true,
        action: options.action || "submit",
        stopBefore: options.stopBefore,
        submitted: false,
        requestFailed: false,
        hasIncompleteReview: /** @type {(() => boolean) | null} */ (null),
        current: diagnosticGuard(
          [
            ["cancelled", () => !controller.signal.aborted],
            ["form_hidden", () => visibility.visible(root)],
            ["url_changed", () => location.href === url],
            [
              "owner_changed",
              () => !owner || (owner.current() && owner.owns(record)),
            ],
            ["caller_invalid", canProceed],
          ],
          (value) => reportRunStop(record, value),
        ),
      };
      const setMessage = (message) => {
        if (
          record.current() ||
          (message === "profile-unavailable" && canReportProfileFailure(record))
        ) {
          record.phase = message;
          return (owner ? owner.publish : options.setMessage)?.(message);
        }
      };
      owner?.begin(record);
      pendingRuns.add(record);
      note(
        "auto_step_started",
        null,
        JSON.stringify({
          step:
            record.root.getAttribute("data-automation-id") ||
            record.root.tagName,
          action: record.action,
        }),
      );
      const task = Promise.resolve()
        .then(() =>
          run({
            ...options,
            resume: record.resume,
            root,
            flow,
            controller,
            canProceed: record.current,
            setMessage,
            navigation: () => record.navigation,
            onReviewCheck: (check) => {
              record.hasIncompleteReview = check;
            },
            onNavigate: () => {
              record.key = fieldKey(root);
              record.submitted = record.action === "submit";
            },
          }),
        )
        .catch((error) => {
          record.requestFailed = error.answerRequestFailed === true;
          if (!record.current()) controller.abort("invalidated");
          else if (!needsReview()) flow.block();
          note("auto_blocked", null, error.message || String(error));
          setMessage(failurePhase(root, error, needsReview()));
          return false;
        })
        .finally(() => {
          note("auto_step_finished", null, record.phase || "cancelled");
          pendingRuns.delete(record);
          owner?.end(record);
        });
      record.task = task;
      runs.set(root, record);
      latest = record;
      return task;
    }
    // What a field's one decision offers its option reader later (before AI):
    // the spec (search terms, the rule that picks), the answer, several answers.
    const hint = (result) => {
      const value = result.profileAnswer,
        optionSpec = result.optionSpec || value?.optionSpec,
        answer = result.answer ?? value?.answer,
        answers = value?.answers;
      return {
        ...(optionSpec ? { optionSpec } : {}),
        ...(typeof answer === "string" && answer
          ? { answer: optionSpec?.query ?? answer }
          : {}),
        ...(Array.isArray(answers) ? { answers } : {}),
      };
    };
    async function run({
      root,
      profile,
      flow,
      controller,
      selector,
      target,
      action = "submit",
      // With action "fill": the click ("submit" or "next") the settings held.
      stopBefore,
      canProceed = () => true,
      setMessage = (_message) => {},
      review = false,
      resolveAnswers,
      autoConfirm = true,
      onNavigate = () => {},
      fill,
      recover = false,
      resume = false,
      navigation,
      onReviewCheck = (_check) => {},
    }) {
      const reader = createAttemptReader(root, controller.signal);
      const book = JobsFormPipeline.ledger(root);
      const canFill = automaticFillPolicy(root, reader, book);
      const operation = JobsOperationContext.create({
        root,
        profile,
        controller,
        canProceed,
      });
      const { current, assertCurrent, stamp } = operation;
      bindCorpusPage(root, profile, reader, () => review);
      const drafts = createDraftReview?.(
        root,
        reader,
        JobsAIReview,
        assertCurrent,
      );
      if (drafts)
        operation.signal.addEventListener("abort", drafts.dispose, {
          once: true,
        });
      const started = Date.now(),
        scans = JobsControlFields.scans?.() || 0,
        structuralScans = JobsControlFields.structuralScans?.() || 0;
      // The adapter already fetched the Profile; reuse this step's bound snapshot.
      const binding = () => operation.verify({ fresh: false });
      const literal = (answer) =>
        JobsProfileAnswers.literalSpec("known-answer", answer);
      // The direct path has two answerers and no rule layer between them: the
      // page's bindings by position, then the answer service for every other
      // field. One application keeps one path (the adapter names it).
      const direct = JobsControlFields.directAnswers(
        root.ownerDocument || document,
      );
      if (direct) resolveAnswers = null;
      note("auto_answer_flow", null, direct ? "direct" : "rules");
      const wants = (row) =>
        direct
          ? JobsControlFields.needsAnswer({
              ...row.public,
              required: true,
              supplement: true,
            })
          : supplement(row);
      const isCheckbox = (row) =>
        ["checkbox", "custom-checkbox"].includes(row.public.type);
      // A fill step can report what it could not complete (an upload never
      // confirmed). Rules, AI and review still run; the step never navigates.
      let hold = null;
      function toCard(row, options = {}) {
        book.entry(row).card = {
          shape: reviewShape(row),
        };
        options.profileStamp = operation.reviewScope();
        JobsAIReview.add(root, reader, row, { ...options, defer: autoConfirm });
      }
      const leave = (row, reason, options = {}) => {
        if (optionalBlank(row.public)) return book.omit(row, reason, reason);
        if (!book.leave(row, reason)) return;
        toCard(row, {
          needsInput: true,
          source: "unknown",
          ...reviewFailure(reason),
          ...options,
        });
      };
      // A value the page already holds states something else than the
      // Profile. It stays; the review card shows the Profile's value and the
      // person decides.
      const conflict = (node, intended, kind = "value") => {
        const row = reader
          .scan()
          .find((item) => item.node === node || item.group?.includes(node));
        if (!row || book.taken(row.node)) return false;
        const record = book.entry(row);
        if (record.card) return true;
        record.reason = "record_conflict";
        const shown = String(intended ?? "").slice(0, 200);
        toCard(row, {
          source: "unknown",
          needsConfirmation: true,
          reason:
            kind === "duplicate"
              ? `这一行和前面的另一行说的是资料里的同一条经历（${shown}）。请在网页上删掉多余的一行，或确认保留。`
              : kind === "unmatched"
                ? `分不清这一行对应资料里的哪一条经历。请在网页上核对这一行；资料里的经历有：${shown}。`
                : `页面上已有的值和资料不同。资料里是「${shown}」。保留页面上的值就直接确认；要改成资料的值，请在这里修改。`,
        });
        return true;
      };
      // A search that found nothing: the list had not answered, the term was
      // wrong for this catalog, or the catalog does not offer the answer.
      function searchGap(row, answer) {
        const state = JobsControlFields.searchState(row.node);
        if (!state || state === "results") return false;
        if (state === "unavailable") {
          leave(row, "readiness_timeout", { questionZh: answer.questionZh });
          return true;
        }
        const record = book.entry(row);
        record.searched = [...(record.searched || []), String(answer.value)];
        if (record.searched.length >= 3) {
          leave(row, "not_offered", {
            questionZh: answer.questionZh,
            reason: `搜索了「${record.searched.join("」「").slice(0, 200)}」都没有结果，这个列表里可能没有对应的选项，请在网页上查看。`,
          });
          return true;
        }
        record.aiTried = false;
        note("auto_search_retry", row.node, String(record.searched.length));
        return true;
      }
      function omit(row, answer) {
        if (!book.omit(row, answer.reason, answer.interruptionReason)) return;
        toCard(row, {
          omitted: true,
          source: answer.source,
          questionZh: answer.questionZh,
          needsConfirmation: answer.needsConfirmation,
        });
        JobsAnswerMemory?.remember(row.public.question, row.node, {
          requireReview: true,
          learn: false,
        });
      }
      // The row is still the one the answer was resolved for; otherwise the
      // answer is obsolete and this field is looked at again.
      async function unchanged(row, expected) {
        await binding();
        assertCurrent();
        const live = reader.scan().find((item) => item.node === row.node);
        if (live && shape(live) === expected && !live.public.filled)
          return live;
        note(
          "auto_answer_obsolete",
          row.node,
          live?.public.filled ? "already_filled" : "control_changed",
        );
        return null;
      }
      // A rule answer in the form its control is written with.
      function ruleAnswer(row, result) {
        if (isChoice(row))
          return { specs: [result.optionSpec || literal(result.answer)] };
        if (isCheckbox(row))
          return /^(yes|no)$/i.test(result.answer)
            ? { value: /^yes$/i.test(result.answer) }
            : null;
        if (row.dateParts) {
          const date = JobsControlFields.calendarDate(result.answer);
          return date ? { value: date.iso } : null;
        }
        return { value: result.answer };
      }
      const ready = () =>
        current() && reader.state({ review, next: action === "next" }).ready;
      const beforeReady = async () => {
        await binding();
        if (!(await reader.verify(current)))
          throw Error("页面显示的答案尚未确认保存，请检查填写诊断");
        if (action !== "fill")
          await JobsSubmissionGuard?.beforeNavigate(
            action,
            root,
            target || document.querySelector(selector),
          );
      };
      async function finish(prepared, canProceed = () => true) {
        if (JobsPlatformConfig.appliedStatus(document)) {
          flow.block();
          setMessage("already-applied");
          return false;
        }
        flow.move("checking");
        const next = navigation?.();
        if (next && action !== next.action) {
          action = next.action;
          selector = next.selector;
          target = next.target;
          review = next.review;
          prepared = null;
        }
        if (await drafts?.beforeTarget(action, review, target, selector)) {
          flow.move("review");
          setMessage("ai-review");
          return false;
        }
        // Wait for stable committed values on every step; never retry a click.
        if (review)
          note(
            "auto_review_waiting",
            null,
            "Waiting for stable review and submit button",
          );
        const settled =
          prepared ||
          (await reader.settle({
            review,
            next: action === "next",
            selector: action === "fill" ? undefined : selector,
            target: action === "fill" ? undefined : target,
            canProceed: () => current() && canProceed(),
            beforeReady,
          }));
        if (!settled) throw Error("页面尚未就绪，请检查校验提示和继续按钮");
        // settle includes navigation authorization and revalidates its snapshot.
        // Keep the accepted barrier and click in one synchronous continuation.
        if (!ready()) throw Error("仍有必填、校验错误或不支持的控件");
        // A field its operator took over hands the page back to them as well.
        if (hold || book.handedOver()) {
          flow.block();
          note("auto_navigation_held", null, hold || "operator_took_field");
          setMessage(hold ? "plugin-error" : "complete-manually");
          return false;
        }
        captureCorpusPage();
        if (action === "fill") {
          flow.move("complete");
          setMessage(readyPhase({ action, stopBefore }));
          return true;
        }
        const buttons = (
          target ? [target] : [...document.querySelectorAll(selector)]
        ).filter(
          (node) =>
            reader.visible(node) &&
            !node.disabled &&
            node.getAttribute("aria-disabled") !== "true",
        );
        if (buttons.length !== 1 || buttons[0] !== settled.button)
          throw Error("继续按钮已变化");
        assertCurrent();
        if (!canProceed()) throw Error("补答命令已过期或页面已变化");
        if (JobsPlatformConfig.appliedStatus(document)) {
          flow.block();
          setMessage("already-applied");
          return false;
        }
        flow.navigate(action);
        note("auto_navigation_attempt", null, action);
        onNavigate();
        setMessage(action === "submit" ? "submitting" : "awaiting-transition");
        if (
          !(JobsSubmissionGuard
            ? JobsSubmissionGuard.clickNavigate(action, buttons[0])
            : JobsPageActions.click(buttons[0]))
        )
          throw Error("Navigation cancelled before click");
        return true; // Attempt only. The original ATS success observer owns receipts.
      }
      let resumeFields;
      async function approve(
        nodes,
        release,
        { automatic = false, canProceed = () => true } = {},
      ) {
        // User corrections during the review are intentional. Guard fresh edits
        // during this confirmation and recheck the original tab Profile.
        operation.resume();
        try {
          flow.move("verifying");
          if (!canProceed()) throw Error("补答命令已过期或页面已变化");
          await binding();
          if (!canProceed()) throw Error("补答命令已过期或页面已变化");
          const rows = reader.scan(),
            on = (node) => ({
              row: rows.find((item) => item.node === node),
              card: book.peek(node)?.card,
            });
          const accepted = nodes.filter((node) => {
            const { row, card } = on(node);
            return (
              row &&
              card &&
              reviewShape(row) === card.shape &&
              !row.public.invalid &&
              reader.response(row)
            );
          });
          const incomplete = (checkShape = true) => {
            const currentRows = reader.scan();
            return nodes.some((node) => {
              const row = currentRows.find((item) => item.node === node),
                card = book.peek(node)?.card;
              return (
                !row ||
                !card ||
                (checkShape && reviewShape(row) !== card.shape) ||
                row.public.invalid ||
                (!reader.response(row) &&
                  (row.public.required || row.public.requiredKnown === false))
              );
            });
          };
          onReviewCheck(incomplete);
          // Resolve newly revealed fields without retiring the existing review.
          await JobsFormPipeline.settled(root, { canProceed: current });
          const state = reader.state();
          const discovered = state.rows.some(
            (row) =>
              row.public.required &&
              canFill(row.node, row.public) &&
              supplement(row) &&
              !book.peek(row.node)?.card &&
              !book.peek(row.node)?.aiTried,
          );
          if (discovered && resumeFields) {
            flow.move("checking");
            return await resumeFields();
          }
          if (incomplete() || state.blockers.length || state.errors.length) {
            if (automatic) {
              flow.move("review");
              note("auto_blocked", null, "补答尚未完成，请检查当前页面");
              setMessage("ai-review");
              return false;
            }
            // Release stale review without accepting drafts or navigating.
            release();
            onReviewCheck(() => incomplete(false));
            flow.block();
            note("auto_navigation_held", null, "review_incomplete_manual");
            setMessage(
              action === "fill" ? "complete-manually" : "review-unconfirmed",
            );
            return false;
          }
          if (automatic) JobsAnswerMemory?.discardReview?.(nodes);
          else JobsAnswerMemory?.confirmReview(accepted);
          await drafts?.confirm();
          // Publish progress before retiring the separately delivered card.
          await setMessage("checking");
          release();
          note("auto_review_confirmed", null, String(nodes.length));
          try {
            return await finish(undefined, canProceed);
          } catch (error) {
            flow.block();
            note("auto_blocked", null, error.message);
            setMessage(failurePhase(root, error));
            return false;
          }
        } finally {
          if (needsReview()) {
            if (flow.state === "verifying") flow.move("review");
            attachReview();
          } else {
            operation.release();
            drafts?.dispose();
          }
        }
      }
      function attachReview() {
        operation.pause();
        JobsAIReview.ready(approve, action, {
          validate: async () => {
            operation.resume();
            try {
              await binding();
            } finally {
              operation.pause();
            }
          },
        });
      }
      try {
        flow.move("verifying");
        await binding();
        flow.move("filling");
        touchPage();
        setMessage("in-progress");
        if (recover || resume) {
          await reader.verify(current);
          assertCurrent();
          await restoreReview(root, operation, reader, toCard, resume);
        }
        if (recover) {
          finishRecovery(reader, review, flow, needsReview, setMessage);
          return false;
        }
        if (fill && !resume) {
          note(
            "auto_adapter_fill_started",
            null,
            root.getAttribute("data-automation-id") || root.tagName,
          );
          const filled = await operation.write(() =>
            JobsFormPipeline.within(
              { root, ledger: book, canProceed: current, canFill, conflict },
              () => {
                assertCurrent();
                return fill(current);
              },
            ),
          );
          if (filled?.hold) {
            hold = String(filled.hold).slice(0, 80);
            note("auto_fill_held", null, hold);
          }
          note("auto_adapter_fill_finished", null);
          await binding();
        }
        let prepared;
        const open = (row) =>
          canFill(row.node, row.public) &&
          !row.public.filled &&
          row.public.supported &&
          !row.public.dependencyBlocked &&
          row.public.commitState !== "unconfirmed" &&
          (!row.public.conditional || row.public.conditional.active === true) &&
          !["file", "contenteditable"].includes(row.public.type);
        // Not yet seen by any layer: the rules come first.
        const unruled = (row) => {
          const record = book.peek(row.node);
          return !record || (!record.ruled && record.state === "open");
        };
        // Every visible empty field visits the resolver once, required or optional.
        // Choices carry their spec to one open/search-and-commit transaction.
        async function fillByRules() {
          if (!resolveAnswers) return 0;
          const rows = reader.scan().filter((row) => open(row) && unruled(row));
          if (!rows.length) return 0;
          for (const row of rows) book.entry(row).ruled = true;
          const items = rows.map((row) => ({ row, shape: shape(row) })),
            reports = [];
          flow.move("resolving");
          const known = await resolveAnswers(
            rows.map((row) => ({
              ...row.public,
              node: row.node,
              inputType: row.public.type,
              options: (row.public.options || [])
                .filter((option) => option.value && option.label)
                .map((option) => option.label),
            })),
            profile,
            { root, onDecision: (decision) => reports.push(decision) },
          );
          await binding();
          let written = 0;
          for (const result of reports.length ? reports : known || []) {
            const item = items[result.index];
            if (!item) continue;
            book.entry(item.row).hint = hint(result);
            const row = reader.scan().find((row) => row.node === item.row.node);
            if (!row || !open(row) || shape(row) !== item.shape) {
              note("auto_answer_obsolete", item.row.node, "control_changed");
              continue;
            }
            if (result.status === "omit") {
              if (row.public.required)
                omit(row, { ...result, needsConfirmation: false });
              else book.entry(row).state = "omitted";
              continue;
            }
            if (
              (result.status && result.status !== "answered") ||
              typeof result.answer !== "string"
            )
              continue;
            if (
              !row.public.required &&
              !(
                result.source === "profile" ||
                (result.source === "saved" &&
                  result.reason === "saved_exact_question")
              )
            )
              continue;
            const answer = ruleAnswer(row, result);
            if (!answer) continue;
            flow.move("writing");
            await binding();
            assertCurrent();
            const outcome = await operation.write(() =>
              JobsFormPipeline.write(row.node, answer, {
                ledger: book,
                root,
                decider: result.source === "saved" ? "saved" : "rule",
                source: "rule:" + result.source,
                reason: result.reason,
                canProceed: current,
              }),
            );
            assertCurrent();
            if (outcome.ok) {
              written++;
              note("auto_known_answer_applied", row.node, result.reason);
            } else
              note(
                row.public.required
                  ? "auto_rule_abstained"
                  : "auto_optional_skipped",
                row.node,
                outcome.reason.slice(0, 120),
              );
          }
          if (written)
            await JobsFormPipeline.settled(root, { canProceed: current });
          return written;
        }
        async function prepareSupplement(candidates) {
          return prepareAnswerBatch(candidates, {
            book,
            reader,
            binding,
            operation,
            current,
            assertCurrent,
            isChoice,
            leave,
            note,
            ...(direct
              ? {
                  retryOptions: true,
                  extras: (row, record) => {
                    const held = JobsFormPipeline.placeOf(row.node);
                    return {
                      ...(held ? { record: held } : {}),
                      ...(record.place || {}),
                      ...(record.searched?.length
                        ? { searched: record.searched.slice(-5) }
                        : {}),
                    };
                  },
                }
              : {}),
          });
        }
        // Request one bounded batch and commit each answer through the shared ledger.
        async function applySupplement(submitted) {
          // Shared page text is model input; freshness is checked per field below.
          const form = captureFormDocument(root, reader, submitted, book);
          const formContext = form.fields.map(({ question, answer }) => ({
            question,
            answer,
          }));
          const initial = new Map(
            submitted.map((item) => [item.field.fieldId, item]),
          );
          for (const { row } of submitted)
            note("auto_luna_requested", row.node);
          flow.move("resolving");
          setMessage("ai-thinking");
          const answers = await requestAnswerBatch(
            {
              type: "jobs:auto-answers",
              profileStamp: stamp,
              fields: submitted.map((item) => item.field),
              ...(direct ? { entryAnswers: true } : {}),
              formContext,
              formDocument: form,
              jobTitle: (
                document.querySelector(
                  'h1,[data-automation-id="jobTitleHeading"]',
                )?.textContent || document.title
              )
                .trim()
                .slice(0, 500),
            },
            (usage) => note("auto_answer_batch", null, JSON.stringify(usage)),
          ).catch(async (error) => {
            await binding();
            for (const previous of submitted) {
              if (!previous.field.required) continue;
              const row = await unchanged(previous.row, previous.shape);
              if (row) leave(row, "ai_unavailable");
            }
            throw Object.assign(error, { answerRequestFailed: true });
          });
          await binding();
          flow.move("writing");
          setMessage("ai-filling");
          for (let answer of answers) {
            const rationale =
              answer.interruptionReason ||
              (answer.kind === "draft" ? "draft" : "ai_answer");
            const previous = initial.get(answer.fieldId);
            // Site updates can finish the original fill while AI is pending; keep
            // that result. Trusted user edits still stop via assertCurrent.
            const row = await unchanged(previous.row, previous.shape);
            if (!row) {
              book.entry(previous.row).aiTried = false;
              continue;
            }
            // The service chose a Profile entry; this page's snapshot holds
            // its value.
            if (direct && answer.kind === "entry") {
              const value = matchesAnswerRequest(answer, previous.field)
                ? profileEntry(profile, answer.entry)
                : null;
              if (value === null) {
                if (row.public.required)
                  leave(row, "missing_fact", { questionZh: answer.questionZh });
                else book.entry(row).state = "omitted";
                continue;
              }
              answer = {
                ...answer,
                kind: "answer",
                value,
                requestBinding: {
                  ...answer.requestBinding,
                  kind: "answer",
                  value: stableStringify(value),
                },
              };
            }
            // A declared optional blank takes a recorded fact or the person's
            // own earlier answer, never an inferred one.
            if (
              direct &&
              !row.public.required &&
              row.public.supplement === false &&
              !book.entry(row).place?.bound &&
              !["profile", "saved"].includes(answer.source)
            ) {
              book.entry(row).state = "omitted";
              note("auto_optional_skipped", row.node, "unsupported_optional");
              continue;
            }
            if (
              !row.public.required &&
              (!["answer", "draft"].includes(answer.kind) ||
                !matchesAnswerRequest(answer, previous.field))
            ) {
              book.entry(row).state = "omitted";
              note(
                "auto_optional_skipped",
                row.node,
                answer.interruptionReason || "unsupported_optional",
              );
              continue;
            }
            if (answer.kind === "unknown") {
              leave(row, answer.interruptionReason || "answer_unknown", {
                source: undefined,
                questionZh: answer.questionZh,
                reason: answer.reasonZh,
              });
              continue;
            }
            if (!["answer", "draft"].includes(answer.kind)) {
              leave(row, "answer_invalid");
              continue;
            }
            if (
              answer.value === "" &&
              !row.public.required &&
              !isChoice(row) &&
              !isCheckbox(row) &&
              answer.reasonZh?.trim()
            ) {
              omit(row, answer);
              continue;
            }
            if (isChoice(row) && previous.field.type !== "search-choice") {
              const values =
                row.public.type === "select-multiple"
                  ? answer.value
                  : [answer.value];
              if (
                !Array.isArray(values) ||
                values.some(
                  (value) =>
                    !previous.field.options.some(
                      (option) => option.value === value,
                    ),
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
            // On the direct path the searched phrase is only a query; the
            // candidates it lists are chosen from afterwards.
            const searchSpec = !direct
              ? searchAnswerSpec(answer, previous.field, profile)
              : previous.field.type === "search-choice" &&
                  matchesAnswerRequest(answer, previous.field) &&
                  typeof answer.value === "string" &&
                  answer.value.trim()
                ? {
                    tiers: [[answer.value]],
                    answer: answer.value,
                    query: answer.value,
                  }
                : null;
            if (previous.field.type === "search-choice" && !searchSpec) {
              leave(row, "control_failure");
              continue;
            }
            const needsConfirmation = answerNeedsReview(
              answer,
              row,
              book.entry(row),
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
            const after =
              reader.scan().find((item) => item.node === row.node) || row;
            // Changed candidates get a fresh answer; one field never stops the others.
            if (!outcome.ok) {
              if (
                direct &&
                previous.field.type === "search-choice" &&
                searchGap(after, answer)
              )
                continue;
              handleAnswerWriteFailure(
                after,
                previous.field,
                { ...answer, needsConfirmation },
                outcome.reason,
                { book, note, leave },
              );
              continue;
            }
            note("auto_field_applied", row.node, answer.kind);
            const deferredDraft =
              !!drafts &&
              answer.kind === "draft" &&
              matchesAnswerRequest(answer, previous.field) &&
              JobsOperator?.read().mode === "person";
            if (deferredDraft) {
              try {
                await drafts?.add(previous.field, after, answer);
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
              reason: answer.reasonZh,
              source: answer.source,

              questionZh: answer.questionZh,
              answerZh: answer.answerZh,
              needsConfirmation,
            });
            if (needsConfirmation)
              note("auto_answer_needs_confirmation", row.node);
            JobsAnswerMemory?.remember(after.public.question, after.node, {
              requireReview: true,
              learn: answer.source === "suggestion",
            });
          }
          // Late site validation of the written answers decides review below.
          await JobsFormPipeline.quiet(root);
          assertCurrent();
        }
        resumeFields = async () => {
          // Bounded dependency waves; large forms may need several batches but
          // known Profile answers do not consume the provider's 30-field limit.
          for (let round = 0; round < 10; round++) {
            // An optional Profile answer can reveal a required conditional field.
            // Keep it inside the same settle/scan wave so that field is resolved
            // before this step can navigate.
            flow.move("scanning");
            assertCurrent();
            const written = await fillByRules();
            assertCurrent();
            flow.move("scanning");
            if (written) continue;
            const rows = reader.scan();
            const pending = (row) => {
              const record = book.peek(row.node);
              return (
                canFill(row.node, row.public) &&
                wants(row) &&
                !record?.aiTried &&
                !record?.card &&
                record?.state !== "omitted"
              );
            };
            // A row of a repeated section that holds none of the Profile's
            // records is the person's: no other record answers its blanks.
            if (direct)
              for (const row of rows)
                if (
                  pending(row) &&
                  JobsFormPipeline.placeOf(row.node)?.index === null
                )
                  leave(row, "record_unplaced");
            note(
              "auto_fields_scanned",
              null,
              JSON.stringify({
                fields: rows.length,
                candidates: rows.filter(pending).length,
                round,
              }),
            );
            if (needsReview() && !rows.some(pending)) break;
            const settled = await reader.settle({
              review,
              next: action === "next",
              selector: action === "fill" ? undefined : selector,
              target: action === "fill" ? undefined : target,
              canProceed: current,
              pending,
              beforeReady,
            });
            if (!settled) {
              const reason = await gapReason(reader, current, assertCurrent);
              for (const row of reader.scan().filter(pending))
                leave(row, reason);
              if (needsReview()) break;
              throw Error("页面尚未就绪，请检查校验提示和继续按钮");
            }
            if (!settled.pending) {
              prepared = settled;
              break;
            }
            const candidates = settled.state.rows.filter(pending);
            if (resolveAnswers && candidates.some(unruled)) {
              note("auto_fields_discovered", null, String(candidates.length));
              continue;
            }
            if (!rows.some(pending))
              note("auto_fields_discovered", null, String(candidates.length));
            for (const row of candidates)
              note("auto_gap_stable", row.node, row.public.type);
            const submitted = await prepareSupplement(candidates);
            if (!submitted.length) continue;
            await applySupplement(submitted);
          }
          if (needsReview()) {
            // Review earlier drafts together with this step's unanswered questions.
            await drafts?.beforeTarget(action, review, target, selector);
            flow.move("review");
            if (autoConfirm && ready() && JobsAIReview.canAutoConfirm(root)) {
              setMessage("checking");
              note("auto_review_automatic", null, "Complete answers validated");
              return await approve(
                book.carded().map((record) => record.node),
                () => JobsAIReview.release(root),
                { automatic: true },
              );
            }
            setMessage("ai-review");
            note(
              "auto_awaiting_review",
              null,
              "Unresolved answers require attention",
            );
            return false;
          }
          return await finish(prepared);
        };
        return await resumeFields();
      } finally {
        // One timing record per run: where its time went.
        note(
          "auto_run_timing",
          null,
          JSON.stringify({
            ms: Date.now() - started,
            scans: (JobsControlFields.scans?.() || 0) - scans,
            structuralScans:
              (JobsControlFields.structuralScans?.() || 0) - structuralScans,
            writes: book.stats,
            profileChecks: operation.checks(),
          }),
        );
        if (needsReview()) {
          if (
            ![
              "review",
              "cancelled",
              "blocked",
              "navigation-attempted",
              "complete",
            ].includes(flow.state)
          )
            flow.move("review");
          attachReview();
        } else {
          operation.release();
          drafts?.dispose();
        }
      }
    }
    JobsAutomatic = Object.freeze({
      advance,
      observe,
      createFlow,
      state: (root) => runs.get(root)?.flow.snapshot() || null,
      // The root the page's latest run owns, while that page is still shown.
      root: () =>
        latest && latest.root.isConnected && latest.url === location.href
          ? latest.root
          : null,
      release(root) {
        JobsAutomatic.cancel(root);
        for (const record of pendingRuns) {
          if (record.root === root || root?.contains(record.root)) {
            runs.delete(record.root);
            JobsFormPipeline.release?.(record.root);
          }
        }
        runs.delete(root);
        JobsFormPipeline.release?.(root);
        if (latest?.root === root || root?.contains(latest?.root))
          latest = null;
      },
      cancel(root) {
        for (const record of pendingRuns)
          if (
            record.root === root ||
            record.root.contains(root) ||
            root?.contains(record.root)
          ) {
            record.controller.abort("cancelled");
            JobsAIReview.release?.(record.root);
          }
        const record = runs.get(root);
        if (record) {
          record.controller.abort("cancelled");
          JobsAIReview.release?.(root);
        }
      },
    });
  })();
}
