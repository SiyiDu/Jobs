import { fillRules } from "./fill-rules.js";
import { fillSupplement } from "./fill-supplement.js";
import { observeFill } from "./fill-observer.js";
import { resumeEmployment } from "./resume-employment.js";
import {
  isDraftField,
  isTranscript,
  wantsDocument,
} from "./application-documents.js";
import { optionalBlank } from "./completion-issues.js";
import { humanVerification } from "./human-verification.js";
import { JobsDOMWait } from "./dom-wait.js";
import {
  navigationAction,
  effectiveAutofillSettings,
} from "./autofill-settings.js";
import { bindCorpusPage, captureCorpusPage } from "./corpus-content.js";
import { createDraftReview } from "./draft-review.js";
import { createRunState } from "./run-state.js";
import { createFlow, adoptNavigation } from "./automatic-flow.js";
import { touchPage } from "./site-error-reload.js";
import { diagnosticGuard } from "./diagnostic-evidence.js";
import { canReportProfileFailure, reportRunStop } from "./run-stop.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsPlatformConfig } from "./platform-config.js";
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
  reviewFailure,
  failurePhase,
  readyPhase,
  canRetryRun,
  stoppedPhases,
  failureCause,
  holdStatus,
  createAttemptReader,
} from "./automatic-field-policy.js";
export var JobsAutomatic;
let initialized = false;
export function initializeAutomaticFill(runtime) {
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
    const observe = (options) =>
      observeFill(options, { runtime, owners, note, needsReview });
    const observedOutcome = () =>
      runtime.JobsPageSession?.receiptPhase?.() ||
      (JobsPlatformConfig.appliedStatus(document) ? "already-applied" : null);
    function advance(options) {
      const outcome = observedOutcome();
      if (outcome) {
        note("auto_blocked", null, "already_applied");
        options.setMessage?.(outcome);
        return Promise.resolve(false);
      }
      const root = options.root || runtime.JobsPageSession?.root();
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
      const employment = resumeEmployment({
        profile,
        reader,
        book,
        canFill,
        operation,
        root,
        current,
      });
      const {
        employmentReview,
        captureResumePrefill,
        reconcileResumeEmployment,
      } = employment;
      const pendingEmploymentReview = () =>
        employment.pendingEmploymentReview(action, stopBefore);
      let employmentHeldPreparation = false;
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
        employment.clearPrefill();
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
        const fields = {
          canFill,
          book,
          reader,
          flow,
          profile,
          root,
          setMessage,
          assertCurrent,
          current,
          binding,
          note,
          leave,
          operation,
          unchanged,
          isChoice,
        };
        const { fillByRules, unruled, prepareSupplement } = fillRules({
          ...fields,
          resolveAnswers,
          onRecognized: (ms) => {
            recognitionMs += ms;
          },
          hint,
          omit,
          ruleAnswer,
        });
        const { attachDocument, applySupplement } = fillSupplement({
          ...fields,
          drafts,
          onHold: (reason) => {
            hold = reason;
          },
          stamp,
          toCard,
        });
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
            entryToFormMs: runtime.JobsPageSession?.entryToFormMs?.(
              started,
              root,
            ),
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
