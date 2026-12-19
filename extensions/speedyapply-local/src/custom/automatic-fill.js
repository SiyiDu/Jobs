import {
  isCoverLetter,
  isDraftField,
  isTranscript,
  wantsDocument,
  usableDocument,
} from "./application-documents.js";
import { jobsPdfFileFromBase64, uploadPdf } from "./pdf-upload.js";
import { requestAnswerBatch } from "./request-answers.js";
import {
  applicationDialogIssues,
  completionIssues,
  optionalBlank,
} from "./completion-issues.js";
import { stableStringify } from "./stable-value.js";
import {
  humanVerification,
  watchHumanVerification,
} from "./human-verification.js";
import { JobsDOMWait } from "./dom-wait.js";
import {
  navigationAction,
  effectiveAutofillSettings,
} from "./autofill-settings.js";
import { bindCorpusPage, captureCorpusPage } from "./corpus-content.js";
import { searchAnswerSpec } from "./search-answer.js";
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
  failureCause,
  holdStatus,
  createAttemptReader,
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
      // Adapters waiting on a form and a run waiting on review share the same switches.
      const settings = options.autofillSettings;
      const onSettings = (changes, area) => {
        if (area !== "local" || !changes.settings || !settings) return;
        const updated = effectiveAutofillSettings({
          settings: changes.settings.newValue,
        }).autofillSettings;
        settings.autoSubmit = updated.autoSubmit;
        settings.autoClickNextPage = updated.autoClickNextPage;
      };
      if (settings) chrome.storage?.onChanged?.addListener(onSettings);
      const owner = {
        allowsNavigation: (action) =>
          !settings || navigationAction(settings, action) === action,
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
                "recognizing",
                "ai-thinking",
                "ai-filling",
                "checking",
                "waiting-form",
                "profile-unavailable",
                "human-verification-submit",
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
        ownedRun?.controller.abort("page_left");
        stopWatching();
        failureObserver.disconnect();
        if (settings) chrome.storage?.onChanged?.removeListener(onSettings);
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
          verifyingSubmission = false,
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
            state.phase !== "human-verification" &&
            state.phase !== "application-dialog"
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
          // A challenge can interrupt the receipt wait after a submit click.
          // Its disappearance resumes only the wait, never the click. A real
          // validation error or another step ends that wait as usual.
          if (state.phase === "human-verification") {
            if (page.phase === "submitting") verifyingSubmission = true;
          } else if (verifyingSubmission) {
            verifyingSubmission = false;
            if (state.phase === "page-complete") {
              publish("submitting");
              return;
            }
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
          const nextKey = stableStringify([
            ...applicationDialogIssues(state.dialog),
            ...completionIssues(
              state.rows,
              JobsControlFields.blocksCompletion,
              JobsFormPipeline.outcome,
            ),
          ]);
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
        const stopDialog = JobsPlatformConfig.watchApplicationDialog?.(
          root,
          scheduleRefresh,
        );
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
          stopDialog?.();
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
            // A failed batch can leave manual input cards with no answer to
            // confirm. A delayed adapter event must not erase the reason.
            if (!lastRun?.requestFailed) publish("ai-review");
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
    const observedOutcome = () =>
      JobsPageSession?.receiptPhase?.() ||
      (JobsPlatformConfig.appliedStatus(document) ? "already-applied" : null);
    function advance(options) {
      const outcome = observedOutcome();
      if (outcome) {
        note("auto_blocked", null, "already_applied");
        options.setMessage?.(outcome);
        return Promise.resolve(false);
      }
      const root = options.root || JobsPageSession?.root();
      const owner = owners.get(options.setMessage);
      if (!options.resolveAnswers)
        options = { ...options, resolveAnswers: JobsAnswerResolver?.resolve };
      if (owner && !owner.current()) return Promise.resolve(false);
      if (!root) {
        options.setMessage?.("plugin-error", { reason: "no_form" });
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
          return adoptNavigation(record, options, note, () =>
            JobsAIReview.update?.(record.root),
          );
        }
      // Each form/step owns one attempt. No repeated AI bill or repeated submit.
      const key = fieldKey(root);
      const old = runs.get(root) || owner?.previous(root, key);
      if (old?.requestFailed && (options.retry || old.owner !== owner)) {
        JobsAIReview.release(root);
        old.superseded = true;
      }
      if (old?.current() && old.key === key && needsReview())
        return adoptNavigation(old, options, note, () =>
          JobsAIReview.update?.(old.root),
        );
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
      // metadata may carry why the step stopped (reason or detail).
      const setMessage = (message, metadata = undefined) => {
        if (
          record.current() ||
          (message === "profile-unavailable" && canReportProfileFailure(record))
        ) {
          record.phase = message;
          return (owner ? owner.publish : options.setMessage)?.(
            message,
            metadata,
          );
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
            allowsNavigation: owner?.allowsNavigation,
            canProceed: record.current,
            setMessage,
            navigation: () =>
              record.navigation || options.resolveNavigation?.(),
            onReviewCheck: (check) => {
              record.hasIncompleteReview = check;
            },
            onNavigate: (action) => {
              record.action = action;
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
          const failed = failurePhase(root, error, needsReview());
          setMessage(failed, failureCause(failed, error));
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
      // With action "fill": the kind of click left to the person.
      stopBefore,
      canProceed = () => true,
      setMessage = (_message, _metadata = undefined) => {},
      review = false,
      resolveAnswers,
      autoConfirm = true,
      onNavigate = (_action) => {},
      resolveNavigation,
      allowsNavigation = (_action) => true,
      fill,
      repairOnResume,
      recover = false,
      resume = false,
      navigation,
      verifyNavigation,
      onReviewCheck = (_check) => {},
    }) {
      const reader = createAttemptReader(root, controller.signal);
      const book = JobsFormPipeline.ledger(root);
      const canFill = automaticFillPolicy(root, reader, book);
      // An optional omission is settled only while the field is optional.
      // A later answer can make the same control required, even during review.
      const pending = (row) => {
        const record = book.peek(row.node);
        return (
          canFill(row.node, row.public) &&
          (isTranscript(row)
            ? !!profile.transcriptData?.transcriptBase64 &&
              !!profile.transcriptData?.fileName &&
              wantsDocument(row)
            : isDraftField(row)
              ? wantsDocument(row)
              : supplement(row)) &&
          !record?.card &&
          (record?.state === "omitted" ? row.public.required : !record?.aiTried)
        );
      };
      const operation = JobsOperationContext.create({
        root,
        profile,
        controller,
        canProceed,
      });
      const { current, assertCurrent, stamp } = operation;
      const onWaiting = () => setMessage("waiting-form");
      async function waitForLoad() {
        if (!(await reader.waitForLoad(current, operation.signal, onWaiting))) {
          assertCurrent();
          throw Error("网页加载中断，请检查网页提示");
        }
      }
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
      let recognitionMs = 0;
      // The adapter already fetched the Profile; reuse this step's bound snapshot.
      const binding = () => operation.verify({ fresh: false });
      const literal = (answer) =>
        JobsProfileAnswers.literalSpec("known-answer", answer);
      const isCheckbox = (row) =>
        ["checkbox", "custom-checkbox"].includes(row.public.type);
      // A fill step can report what it could not complete (an upload never
      // confirmed). Rules, AI and review still run; the step never navigates.
      let hold = null;
      function toCard(row, options = {}) {
        book.entry(row).card = {
          shape: reviewShape(row),
          ...(options.reconfirm
            ? {
                reconfirm: options.reconfirm,
                // Recovered: no write of this run decided the field.
                recovered: !!options.recoveryShape,
              }
            : {}),
        };
        options.profileStamp = operation.reviewScope();
        JobsAIReview.add(root, reader, row, { ...options, defer: autoConfirm });
      }
      const leave = (row, reason, options = {}) => {
        if (optionalBlank(row.public)) return book.omit(row, reason, reason);
        if (!book.leave(row, reason)) return;
        // A file has no text response. Keep it on the page checklist, where
        // a manual upload can resolve it without a stale answer card.
        if (row.public.type === "file") return;
        toCard(row, {
          needsInput: true,
          source: "unknown",
          ...reviewFailure(reason),
          ...options,
        });
      };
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
        const live = reader.read(row);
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
      const employmentReview = new WeakMap();
      let employmentHeldPreparation = false;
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
          const answer = JobsProfileAnswers.resolve(
            row.public.question,
            profile,
            {
              ...initial.public,
              ...initial.answerContext,
            },
          );
          if (!answer?.answer && answer?.reason !== "optional_skipped")
            continue;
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
      function pendingEmploymentReview() {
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
      const applySwitch = () => {
        if (action !== "fill" && !allowsNavigation(action)) {
          stopBefore = action;
          action = "fill";
        }
      };
      let waitedForVerification = false;
      const beforeReady = async () => {
        await binding();
        if (await reconcileResumeEmployment()) return;
        if (!(await reader.verify(current)))
          throw Error("页面显示的答案尚未确认保存，请检查填写诊断");
        if (waitedForVerification && action === "submit") {
          const settings = effectiveAutofillSettings(
            await chrome.storage.local.get(["settings", "autofillEnabled"]),
          );
          if (
            !settings.enabled ||
            navigationAction(settings.autofillSettings, "submit") !== "submit"
          ) {
            action = "fill";
            stopBefore = "submit";
          }
          assertCurrent();
        }
        applySwitch();
        // A held step can finish reading fields, but has no click to reserve.
        employmentHeldPreparation = pendingEmploymentReview().length > 0;
        if (
          action !== "fill" &&
          !hold &&
          !book.handedOver() &&
          !employmentHeldPreparation
        ) {
          if (verifyNavigation) {
            await verifyNavigation(action);
            assertCurrent();
          }
          await JobsSubmissionGuard?.beforeNavigate(
            action,
            root,
            target || document.querySelector(selector),
          );
        }
      };
      // The step the person confirmed (approve), pinned to the click: its
      // action, whether a key press sent it, and whom to tell if it changed.
      let confirmed = null;
      let stopSubmitWatch = () => {};
      // A step other than the confirmed one (a submit attached to a fill or
      // next review, any submit after a key press) needs its own pointer
      // confirmation.
      const stepMoved = (next) =>
        !!confirmed &&
        (next !== confirmed.action ||
          (confirmed.keyboard && next === "submit"));
      async function finish(prepared, canProceed = () => true) {
        const outcome = observedOutcome();
        if (outcome) {
          flow.block();
          setMessage(outcome);
          return false;
        }
        flow.move("checking");
        const next = navigation?.();
        if (
          next &&
          (action !== next.action ||
            (resolveNavigation &&
              (target !== next.target || stopBefore !== next.stopBefore)))
        ) {
          if (resolveNavigation) stopBefore = next.stopBefore;
          action = next.action;
          selector = next.selector;
          target = next.target;
          review = next.review ?? review;
          prepared = null;
        }
        // A step adopted after the person confirmed another one (a submit
        // after a fill or next, any submit after a key press) is shown for
        // its own pointer confirmation, never clicked.
        applySwitch();
        if (stepMoved(action)) {
          const step = confirmed;
          confirmed = null;
          if (!(await drafts?.beforeTarget(action, review, target, selector)))
            JobsAIReview.summary(root, reader, []);
          step.changed?.(action);
          JobsAIReview.stepChanged?.(root, action);
          flow.move("review");
          setMessage("ai-review");
          return false;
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
        const waitForVerification = async () => {
          if (action !== "submit" || hold || book.handedOver() || needsReview())
            return false;
          // The site or the person may submit while we wait, including via a
          // declared link rather than a button. Retire this intent on either.
          stopSubmitWatch();
          const manual = (event) => {
            const button =
              target || (selector && document.querySelector(selector));
            if (flow.state === "navigation-attempted") return;
            if (
              (event.type === "click" &&
                button &&
                event.composedPath().includes(button)) ||
              (event.type === "submit" &&
                (root.contains(event.target) ||
                  event.target.contains(root) ||
                  event.target === button?.form))
            ) {
              setMessage("submitting");
              controller.abort("manual_navigation");
            }
          };
          document.addEventListener("click", manual, true);
          document.addEventListener("submit", manual, true);
          stopSubmitWatch = () => {
            document.removeEventListener("click", manual, true);
            document.removeEventListener("submit", manual, true);
          };
          setMessage("human-verification-submit");
          waitedForVerification = true;
          const verified = await JobsDOMWait.until(
            () => {
              if (!current() || !canProceed() || book.handedOver())
                return { present: false };
              const state = humanVerification(root);
              return state.pending ? null : state;
            },
            { root, signal: controller.signal },
          );
          assertCurrent();
          if (!canProceed()) return false;
          if (!verified?.present) {
            action = "fill";
            stopBefore = "submit";
          }
          setMessage("checking");
          return true;
        };
        const settled =
          (!employmentHeldPreparation && prepared) ||
          (await reader.settle({
            review,
            next: action === "next",
            selector: action === "fill" ? undefined : selector,
            target: action === "fill" ? undefined : target,
            canProceed: () => current() && canProceed(),
            beforeReady,
            onVerification: waitForVerification,
          }));
        if (!settled)
          throw Object.assign(Error("页面尚未就绪，请检查校验提示和继续按钮"), {
            reason: "not_ready",
          });
        // settle includes navigation authorization and revalidates its snapshot.
        // Keep the accepted barrier and click in one synchronous continuation.
        if (!ready())
          throw Object.assign(Error("仍有必填、校验错误或不支持的控件"), {
            reason: "not_ready",
          });
        // A field its operator took over hands the page back to them as well.
        if (hold || book.handedOver()) {
          flow.block();
          note(
            "auto_navigation_held",
            null,
            hold?.reason || "operator_took_field",
          );
          setMessage(hold?.phase || "complete-manually", hold?.cause);
          return false;
        }
        const employmentConflicts = pendingEmploymentReview();
        if (employmentConflicts.length) {
          for (const row of employmentConflicts) {
            employmentReview.set(row.node, null);
            toCard(row, {
              source: "employment_review",
              needsConfirmation: true,
              reason: "网页上的答案与资料中已结束的任职一致，请核对当前任职。",
            });
          }
          flow.move("review");
          setMessage("ai-review");
          return false;
        }
        if (employmentHeldPreparation) {
          // A website edit after readiness cannot use a skipped preparation.
          flow.block();
          setMessage("complete-manually");
          return false;
        }
        captureCorpusPage();
        applySwitch();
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
        const currentStep = resolveNavigation?.();
        if (
          currentStep &&
          (currentStep.action !== action ||
            currentStep.target !== settled.button)
        )
          throw Error("继续按钮已变化");
        if (buttons.length !== 1 || buttons[0] !== settled.button)
          throw Error("继续按钮已变化");
        assertCurrent();
        if (!canProceed()) throw Error("补答命令已过期或页面已变化");
        const navigationOutcome = observedOutcome();
        if (navigationOutcome) {
          flow.block();
          setMessage(navigationOutcome);
          return false;
        }
        flow.navigate(action);
        note("auto_navigation_attempt", null, action);
        onNavigate(action);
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
        { automatic = false, canProceed = () => true, step = null } = {},
      ) {
        // User corrections during the review are intentional. Guard fresh edits
        // during this confirmation and recheck the original tab Profile.
        operation.resume();
        confirmed = automatic ? null : step;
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
          if (state.dialog) {
            flow.move("review");
            setMessage("ai-review");
            return false;
          }
          const discovered = state.rows.some(
            (row) => row.public.required && pending(row),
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
              action === "fill" ? { reason: "review_incomplete" } : undefined,
            );
            return false;
          }
          // A step the run adopted while this confirmation was checked keeps
          // this review: it shows that step, says why, and waits for its own
          // confirmation (finish() also checks after the review is released).
          const keep = () => {
            const next = navigation?.()?.action || action;
            if (!stepMoved(next)) return false;
            const step = confirmed;
            confirmed = null;
            step.changed?.(next);
            flow.move("review");
            setMessage("ai-review");
            return true;
          };
          if (keep()) return false;
          if (automatic) JobsAnswerMemory?.discardReview?.(nodes);
          else {
            for (const node of accepted) {
              if (!employmentReview.has(node)) continue;
              const row = rows.find((item) => item.node === node);
              employmentReview.set(node, reader.response(row)?.response);
            }
            JobsAnswerMemory?.confirmReview(accepted);
            // A stale saved answer the person confirmed unchanged is renewed.
            JobsAnswerMemory?.reconfirm?.(
              accepted.flatMap((node) => {
                const record = book.peek(node);
                // The automatic preselection, or the same card recovered after
                // a restart; never a field an operator changed.
                return record?.card?.reconfirm &&
                  (record.decider === "ai" || record.card.recovered) &&
                  !record.taken
                  ? [{ node, ...record.card.reconfirm }]
                  : [];
              }),
            );
          }
          await drafts?.confirm();
          // Publish progress before retiring the separately delivered card.
          await setMessage("checking");
          if (keep()) return false;
          release();
          note("auto_review_confirmed", null, String(nodes.length));
          try {
            return await finish(undefined, canProceed);
          } catch (error) {
            flow.block();
            note("auto_blocked", null, error.message);
            const failed = failurePhase(root, error);
            setMessage(failed, failureCause(failed, error));
            return false;
          } finally {
            stopSubmitWatch();
          }
        } finally {
          confirmed = null;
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
        // The active fill stops tracking direct page edits during review.
        resumeEmploymentFields = [];
        operation.pause();
        // A navigation adopted later (adoptNavigation) is what confirming does.
        JobsAIReview.ready(approve, () => navigation?.()?.action || action, {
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
        const fillStep = resume ? repairOnResume : fill;
        if (fillStep && !recover) {
          await waitForLoad();
          note(
            "auto_adapter_fill_started",
            null,
            root.getAttribute("data-automation-id") || root.tagName,
          );
          const filled = await operation.write(() =>
            JobsFormPipeline.within(
              { root, ledger: book, canProceed: current, canFill },
              () => {
                assertCurrent();
                return fillStep(current, captureResumePrefill);
              },
            ),
          );
          if (filled?.hold) {
            hold = {
              reason: String(filled.hold).slice(0, 80),
              ...holdStatus(filled),
            };
            note("auto_fill_held", null, hold.reason);
            // A live parser can still replace contact/history values. Wait for
            // attachment confirmation before either adapter or supplemental writes.
            if (filled.waitForAttachment) {
              flow.block();
              setMessage(hold.phase, hold.cause);
              return false;
            }
          }
          note("auto_adapter_fill_finished", null);
          await binding();
        }
        if (recover || resume) {
          await reader.verify(current);
          assertCurrent();
          await restoreReview(root, operation, reader, toCard, resume);
        }
        if (recover) {
          finishRecovery(reader, review, flow, needsReview, setMessage);
          return false;
        }
        let prepared;
        const open = (row) =>
          canFill(row.node, row.public) &&
          !row.public.filled &&
          row.public.supported &&
          !isDraftField(row) &&
          !row.public.dependencyBlocked &&
          row.public.commitState !== "unconfirmed" &&
          (!row.public.conditional || row.public.conditional.active === true) &&
          !["file", "contenteditable"].includes(row.public.type);
        // Not yet seen by any layer: the rules come first.
        const unruled = (row) => {
          const record = book.peek(row.node);
          return (
            !isDraftField(row) &&
            (!record || (!record.ruled && record.state === "open"))
          );
        };
        // Every visible empty field visits the resolver once, required or optional.
        // Choices carry their spec to one open/search-and-commit transaction.
        async function fillByRules() {
          if (!resolveAnswers) return 0;
          const rows = reader.scan().filter((row) => open(row) && unruled(row));
          if (!rows.length) return 0;
          const items = rows.map((row) => {
            book.entry(row).ruled = true;
            return { row, shape: shape(row) };
          });
          const reports = [];
          let written = 0;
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
            {
              root,
              onDecision: (decision) => reports.push(decision),
              async onPending(request) {
                const since = Date.now();
                let waiting = true;
                request.then(() => {
                  recognitionMs += Date.now() - since;
                  waiting = false;
                });
                if (reports.length)
                  written = await writeRules(items, reports.splice(0));
                if (waiting) {
                  flow.move("resolving");
                  setMessage("recognizing");
                  await request;
                  assertCurrent();
                  setMessage("in-progress");
                }
              },
            },
          );
          written += await writeRules(
            items,
            reports.length ? reports : known || [],
          );
          if (written)
            await JobsFormPipeline.settled(root, { canProceed: current });
          return written;
        }
        async function writeRules(items, results) {
          await binding();
          let written = 0;
          for (const result of results) {
            const item = items[result.index];
            if (!item) continue;
            const row = reader.read(item.row);
            const record = book.entry(item.row);
            // A local write may have repurposed the control. Resolve the
            // new question next scan instead of carrying across its old hint.
            const same = row && shape(row) === item.shape;
            if (same)
              Object.assign(record, {
                hint: hint(result),
                questionType: result.questionType || null,
                theme: result.profileAnswer?.theme || null,
                profileField:
                  result.field || result.profileAnswer?.field || null,
              });
            else record.ruled = false;
            if (!same || !open(row)) {
              note("auto_answer_obsolete", item.row.node, "control_changed");
              continue;
            }
            const employment =
              result.reason === "no_current_employment" ||
              result.reason === "current_employment_unknown";
            const reviewEmployment = () =>
              leave(row, "answer_unknown", {
                source: "employment_review",
                reason:
                  result.reason === "current_employment_unknown"
                    ? "根据档案无法确定当前任职，请补充。"
                    : "档案显示目前没有在职岗位，这个字段无法自动填写。",
              });
            if (employment && result.status === "unmatched") {
              reviewEmployment();
              continue;
            }
            if (result.status === "omit") {
              if (
                result.reason === "optional_skipped" &&
                !optionalBlank(row.public)
              )
                continue;
              if (row.public.required)
                omit(row, { ...result, needsConfirmation: false });
              else if (result.reason === "optional_skipped")
                book.omit(row, result.reason, result.reason);
              else record.state = "omitted";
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
            if (!answer) {
              if (employment) reviewEmployment();
              continue;
            }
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
            } else {
              note(
                row.public.required
                  ? "auto_rule_abstained"
                  : "auto_optional_skipped",
                row.node,
                outcome.reason.slice(0, 120),
              );
              if (employment && (await unchanged(row, item.shape)))
                reviewEmployment();
            }
          }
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
          });
        }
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
              !(attachmentCurrent
                ? attachmentCurrent()
                : node.files?.[0] === file) ||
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
            hold = {
              reason: "document_upload_unconfirmed",
              phase: "complete-manually",
              cause: {
                detail: draft
                  ? "PDF 未能生成或确认上传，请检查附件。"
                  : "未能确认成绩单上传，请检查附件。",
              },
            };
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
          for (const { row } of submitted)
            note("auto_luna_requested", row.node);
          flow.move("resolving");
          setMessage("ai-thinking");
          const documentUploads = submitted
            .filter(
              (item) => item.documentDraft && item.row.public.type === "file",
            )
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
          // A search popup can temporarily hide the rest of the form from
          // accessibility. Apply independent answers before opening one, still
          // rechecking each field against its original request before writing.
          const search = (answer) =>
            initial.get(answer.fieldId).field.type === "search-choice";
          answers.sort((a, b) => Number(search(a)) - Number(search(b)));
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
            if (answer.kind === "unknown") {
              leave(row, answer.interruptionReason || "answer_unknown", {
                source: undefined,
                questionZh: answer.questionZh,
                optionsZh: answer.optionsZh,
                translation,
                reason: answer.reasonZh || answer.reason,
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
            const after = reader.read(row) || row;
            // Changed candidates get a fresh answer; one field never stops the others.
            if (!outcome.ok) {
              handleAnswerWriteFailure(
                after,
                previous.field,
                { ...answer, needsConfirmation, translation },
                outcome.reason,
                { book, note, leave },
              );
              continue;
            }
            note("auto_field_applied", row.node, answer.kind);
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
            if (needsConfirmation)
              note("auto_answer_needs_confirmation", row.node);
            JobsAnswerMemory?.remember(after.public.question, after.node, {
              requireReview: true,
              learn: !previous.documentDraft && answer.source === "suggestion",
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
            await waitForLoad();
            const written = await fillByRules();
            assertCurrent();
            flow.move("scanning");
            if (written) continue;
            const rows = reader.scan();
            note(
              "auto_fields_scanned",
              null,
              JSON.stringify({
                fields: rows.length,
                candidates: rows.filter(pending).length,
                round,
              }),
            );
            if (needsReview() && !rows.some(pending)) {
              await reconcileResumeEmployment();
              break;
            }
            const settled = await reader.settle({
              review,
              next: action === "next",
              selector: action === "fill" ? undefined : selector,
              target: action === "fill" ? undefined : target,
              canProceed: current,
              pending,
              signal: operation.signal,
              onWaiting,
              beforeReady,
            });
            assertCurrent();
            if (settled?.blocked) {
              flow.block();
              setMessage(settled.blocked);
              return false;
            }
            if (!settled) throw Error("页面尚未就绪，请检查校验提示和继续按钮");
            if (!settled.pending) {
              prepared = settled.state.ready ? settled : null;
              break;
            }
            const candidates = settled.state.rows.filter(pending);
            const transcript = candidates.find(isTranscript);
            if (transcript) {
              const expected = shape(transcript);
              book.entry(transcript).aiTried = true;
              await binding();
              flow.move("writing");
              await attachDocument(transcript, expected);
              continue;
            }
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
            if (
              autoConfirm &&
              current() &&
              reader.state({ review, next: action === "next" })
                .readyExceptVerification &&
              JobsAIReview.canAutoConfirm(root)
            ) {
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
        stopSubmitWatch();
        note(
          "auto_run_timing",
          null,
          JSON.stringify({
            ms: Date.now() - started,
            entryToFormMs: JobsPageSession?.entryToFormMs?.(started, root),
            firstWriteMs: book.firstWriteAt && book.firstWriteAt - started,
            recognitionMs,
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
      cancelPage() {
        // A receipt can replace the whole form while its review is still open.
        for (const record of new Set([...pendingRuns, latest])) {
          if (!record) continue;
          record.controller.abort("cancelled");
          JobsAIReview.release?.(record.root);
        }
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
