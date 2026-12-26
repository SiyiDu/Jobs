import { pageFacts, fillState } from "./page-state.js";
import { releaseLedger } from "./field-ledger.js";
import { createFillPass } from "./fill-pass.js";
import { observeFill } from "./fill-observer.js";
import { resumeEmployment } from "./resume-employment.js";
import {
  createFillNavigation,
  confirmationChanged,
} from "./fill-navigation.js";
import { createFillReview } from "./fill-review.js";
import { bindCorpusPage } from "./corpus-content.js";
import { createDraftReview } from "./draft-review.js";
import { createRunState } from "./run-state.js";
import { createFlow, adoptNavigation } from "./automatic-flow.js";
import { touchPage } from "./site-error-reload.js";
import { diagnosticGuard } from "./diagnostic-evidence.js";
import { canReportProfileFailure, reportRunStop } from "./run-stop.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsAnswerResolver } from "./answer-resolver.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsOperationContext } from "./operation-context.js";
import { JobsFormPipeline } from "./form-pipeline.js";

import { restoreReview, finishRecovery } from "./recover-review.js";
import {
  automaticFillPolicy,
  reportFailure,
  canRetryRun,
  stoppedPhases,
  holdStatus,
  createAttemptReader,
} from "./automatic-field-policy.js";
const runs = new WeakMap(),
  ids = new WeakMap(),
  owners = new WeakMap(),
  pendingRuns = new Set();
let serial = 0;
const note = (type, node, detail) => JobsDiagnostics?.note(type, node, detail);
// Only fixed event names survive redaction. Never forward an arbitrary code.
const navigationErrors = new Set([
  "operator_changed",
  "operator_blocked",
  "target_changed",
  "click_cancelled",
  "switch_off",
]);
function noteBlocked(error) {
  const code = error.code;
  if (navigationErrors.has(code)) note("auto_navigation_" + code, null, "");
  else note("auto_blocked", null, error.message || String(error));
}
const needsReview = () => JobsAIReview.pending();
const fieldKey = (root) =>
  JobsControlFields.create(document, () => root)
    .scan()
    .map((row) => {
      if (!ids.has(row.node)) ids.set(row.node, ++serial);
      return ids.get(row.node);
    })
    .join(",");
const observe = (options) =>
  observeFill(options, { owners, note, needsReview });
const observedOutcome = () =>
  pageFacts.receiptPhase() ||
  (JobsPlatformConfig.appliedStatus(document) ? "already-applied" : null);
function advance(options) {
  const outcome = observedOutcome();
  if (outcome) {
    note("auto_blocked", null, "already_applied");
    options.setMessage?.(outcome);
    return Promise.resolve(false);
  }
  const root = options.root || pageFacts.root();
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
  // Some SPAs also reuse every input node between distinct postings.
  const previous = runs.get(root) || owner?.previous(root, key);
  const old =
    previous &&
    (previous.url === location.href ||
      JobsJobMatch?.same(previous.url, location.href))
      ? previous
      : null;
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
      old.submitted)
  ) {
    if (old.phase && stoppedPhases.has(old.phase)) owner?.publish(old.phase);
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
  // The panel is a snapshot of this pass. Only section keys and counts leave
  // the page. A later pass always reads the form again.
  const sections = new Map();
  const setMessage = (message, metadata = undefined) => {
    if (
      record.current() ||
      (message === "profile-unavailable" && canReportProfileFailure(record))
    ) {
      record.phase = message;
      record.phaseMetadata = sections.size
        ? { ...metadata, sections: [...sections.values()] }
        : metadata;
      return (owner ? owner.publish : options.setMessage)?.(
        message,
        record.phaseMetadata,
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
        record.root.getAttribute("data-automation-id") || record.root.tagName,
      action: record.action,
    }),
  );
  const task = Promise.resolve()
    .then(() =>
      run({
        ...options,
        // A detached review/control record has no verified adapter to resume.
        recover: options.recover || record.readOnly,
        resume: record.resume,
        root,
        flow,
        controller,
        allowsNavigation: owner?.allowsNavigation,
        canProceed: record.current,
        setMessage,
        onSection(name, state, count) {
          if (state === "skipped") return sections.delete(name);
          sections.set(name, { ...sections.get(name), name, state, ...count });
          // The next section or the final page status carries completed steps.
          if (state === "running") setMessage("in-progress", { reason: name });
        },
        navigation: () => record.navigation || options.resolveNavigation?.(),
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
      noteBlocked(error);
      reportFailure(setMessage, error, root, needsReview());
      return false;
    })
    .finally(() => {
      note("auto_step_finished", null, record.phase || "cancelled");
      pendingRuns.delete(record);
      owner?.end(record);
    });
  record.task = task;
  runs.set(root, record);
  fillState.latest = record;
  return task;
}
async function run({
  root,
  profile,
  flow,
  controller,
  canProceed = () => true,
  setMessage = (_message, _metadata = undefined) => {},
  resolveAnswers,
  autoConfirm = true,
  fill,
  recover = false,
  resume = false,
  onSection = undefined,
  onReviewCheck = (_check) => {},
  ...stepOptions
}) {
  const attempted =
    resume && !recover && root.getAttribute?.("data-jobs-navigation");
  if (
    attempted === "submit" ||
    (attempted === "next" &&
      (stepOptions.action === "next" ||
        (stepOptions.action === "fill" && stepOptions.resolveNavigation)))
  ) {
    flow.block();
    if (attempted === "submit") setMessage("submission-unconfirmed");
    else setMessage("plugin-error", { reason: "next_unanswered" });
    return false;
  }
  const reader = createAttemptReader(root, controller.signal);
  const book = JobsFormPipeline.ledger(root);
  const canFill = automaticFillPolicy(root, reader, book);
  // A remote review command can expire during a follow-up lookup. Keep
  // its guard on the whole pass, including writers and the final click.
  let confirmationValid = null;
  const operation = JobsOperationContext.create({
    root,
    profile,
    controller,
    canProceed: () =>
      canProceed() && (!confirmationValid || confirmationValid()),
  });
  const { current, assertCurrent } = operation;
  const drafts = createDraftReview?.(root, reader, JobsAIReview, assertCurrent);
  if (drafts)
    operation.signal.addEventListener("abort", drafts.dispose, {
      once: true,
    });
  const started = Date.now(),
    scans = JobsControlFields.scans?.() || 0,
    structuralScans = JobsControlFields.structuralScans?.() || 0;
  // The adapter already fetched the Profile; reuse this step's bound snapshot.
  const binding = () => operation.verify({ fresh: false });
  const employment = resumeEmployment({
    profile,
    reader,
    book,
    canFill,
    operation,
    root,
    current,
  });
  const attempt = {
    root,
    reader,
    book,
    flow,
    operation,
    controller,
    drafts,
    employment,
    setMessage,
    note,
  };
  const cards = createFillReview(attempt, { autoConfirm, onReviewCheck });
  const navigation = createFillNavigation(attempt, {
    ...stepOptions,
    observedOutcome,
    cards,
  });
  bindCorpusPage(root, profile, reader, () => navigation.review);
  // An adapter may pause an owned editor for additional questions.
  // Re-enter it only after the normal answer/review pass has finished.
  let continueFill, canSupplement;
  async function runAdapter(fillStep) {
    const filled = await operation.write(() =>
      JobsFormPipeline.within(
        {
          root,
          ledger: book,
          resume,
          onSection,
          canProceed: current,
          canFill,
          planRules: fields.planRules,
        },
        () => {
          assertCurrent();
          return fillStep(current, employment.captureResumePrefill);
        },
      ),
    );
    const continuing = !!continueFill;
    continueFill = filled?.continueFill;
    canSupplement = filled?.canSupplement;
    if (filled?.reviewFields?.length) {
      const pending = new Map(
        filled.reviewFields.map(({ node, reason }) => [node, reason]),
      );
      for (const row of reader.scan()) {
        if (!pending.has(row.node)) continue;
        const reason = pending.get(row.node);
        if (
          row?.public.supported &&
          canFill(row.node, row.public) &&
          !book.peek(row.node)?.card
        )
          cards.leave(row, "answer_unknown", { reason, editorPending: true });
      }
    }
    if (filled?.hold) {
      const hold = {
        reason: String(filled.hold).slice(0, 80),
        ...holdStatus(filled),
      };
      navigation.hold(hold);
      note("auto_fill_held", null, hold.reason);
      // An unfinished section can still change the form. A generic scan
      // can't decide whether its editor or parser actually finished.
      if (filled.waitForAttachment || filled.stopForSection) {
        flow.block();
        setMessage(hold.phase, hold.cause);
        return false;
      }
    } else if (continuing) navigation.hold(null);
    return true;
  }
  const fields = createFillPass(attempt, {
    profile,
    canFill: (node, field) =>
      canFill(node, field) && canSupplement?.(node, field) !== false,
    binding,
    resolveAnswers,
    cards,
    needsReview,
    onHold: (reason) => {
      // A later hold (e.g. a document failure) supersedes the editor.
      continueFill = null;
      navigation.hold(reason);
    },
  });
  async function approve(
    nodes,
    release,
    { canProceed = () => true, step = null } = {},
  ) {
    confirmationValid = canProceed;
    try {
      return await progress({ nodes, release }, step);
    } finally {
      confirmationValid = null;
      navigation.stopWatching();
      endPass();
    }
  }

  function reviewFollowup() {
    // Existing blanks retain their review. Only new required work reopens filling.
    const seen = new Set(
      reader
        .scan()
        .filter((row) => row.public.required)
        .map((row) => row.public.id),
    );
    const newlyRequired = (row) =>
      row.public.required && !seen.has(row.public.id);
    const candidates = (rows) =>
      rows.filter((row) => newlyRequired(row) && fields.pending(row));
    return {
      pending: (rows) =>
        flow.state === "review" && current() && candidates(rows).length > 0,
      async run() {
        const rows = candidates(reader.scan());
        if (!rows.length || flow.state !== "review" || !current()) return;
        operation.resume();
        try {
          flow.move("checking");
          await binding();
          setMessage("in-progress");
          await fields.resolve(
            () => ({ review: navigation.review }),
            newlyRequired,
          );
        } finally {
          for (const row of rows) seen.add(row.public.id);
          if (current() && !["blocked", "cancelled"].includes(flow.state)) {
            flow.move("review");
            setMessage("ai-review");
          }
          operation.pause();
        }
      },
    };
  }

  // A review may reveal more required fields. Return to the same pass,
  // preserving the confirmed action. Only the outer entry pauses/releases
  // the operation, including when an automatic review completes inline.
  async function progress(approval = null, confirmed = null) {
    for (;;) {
      if (!approval) {
        const result = await fields.resolve(navigation.settleOptions);
        if (!result) return false;
        if (!needsReview()) {
          if (continueFill && !book.handedOver()) {
            flow.move("checking");
            await binding();
            if (!(await runAdapter(continueFill))) return false;
            // Saving an editor invalidates the settled form and target.
            continue;
          }
          return navigation.finish(result.prepared, confirmed);
        }
        await navigation.beforeTarget();
        approval = cards.present(navigation.review, navigation.action);
        if (!approval) return false;
      }
      const { nodes, release, automatic = false } = approval;
      // Corrections made while the card was open are intentional.
      operation.resume();
      flow.move("verifying");
      await binding();
      const { decision, incomplete, ...selection } = await cards.check(
        nodes,
        fields.pending,
        !recover,
        automatic,
      );
      assertCurrent();
      if (decision === "resume") {
        flow.move("checking");
        approval = null;
        continue;
      }
      if (decision === "dialog" || decision === "hold") {
        flow.move("review");
        if (decision === "hold")
          note("auto_blocked", null, "补答尚未完成，请检查当前页面");
        setMessage("ai-review");
        return false;
      }
      if (decision === "handoff") {
        // Release stale review without accepting drafts or navigating.
        release();
        onReviewCheck(() => incomplete(false));
        flow.block();
        note("auto_navigation_held", null, "review_incomplete_manual");
        setMessage(
          navigation.action === "fill"
            ? "complete-manually"
            : "review-unconfirmed",
          navigation.action === "fill"
            ? { reason: "review_incomplete" }
            : undefined,
        );
        return false;
      }
      // A step the run adopted while this confirmation was checked keeps
      // this review: it shows that step, says why, and waits for its own
      // confirmation (finish() also checks after the review is released).
      const keep = () => {
        const next = navigation.nextAction;
        if (!confirmationChanged(confirmed, next)) return false;
        confirmed.changed?.(next);
        flow.move("review");
        setMessage("ai-review");
        return true;
      };
      if (keep()) return false;
      await cards.accept(nodes, selection, automatic);
      // Publish progress before retiring the separately delivered card.
      await setMessage("checking");
      assertCurrent();
      if (keep()) return false;
      release();
      note("auto_review_confirmed", null, String(nodes.length));
      try {
        if (continueFill && !book.handedOver()) {
          flow.move("checking");
          approval = null;
          continue;
        }
        return await navigation.finish(undefined, confirmed);
      } catch (error) {
        flow.block();
        noteBlocked(error);
        reportFailure(setMessage, error, root);
        return false;
      }
    }
  }

  function endPass() {
    if (!needsReview()) {
      operation.release();
      drafts?.dispose();
      return;
    }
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
    // The active fill stops tracking direct page edits during review.
    employment.clearPrefill();
    operation.pause();
    // A navigation adopted later (adoptNavigation) is what confirming does.
    JobsAIReview.ready(approve, () => navigation.nextAction, {
      advanceOnAnswer: autoConfirm,
      followup: recover ? undefined : reviewFollowup(),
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
    // Reconcile the actual sections before considering the form ready.
    // A scan alone cannot see missing rows or an unfinished attachment.
    if (fill && !recover) {
      await fields.waitForLoad();
      note(
        "auto_adapter_fill_started",
        null,
        root.getAttribute("data-automation-id") || root.tagName,
      );
      if (!(await runAdapter(fill))) return false;
      note("auto_adapter_fill_finished", null);
      await binding();
    }
    if (recover || resume) {
      await reader.verify(current);
      assertCurrent();
      await restoreReview(root, operation, reader, cards.toCard, resume);
    }
    if (recover) {
      finishRecovery(reader, navigation.review, flow, needsReview, setMessage);
      return false;
    }
    return await progress();
  } finally {
    // One timing record per run: where its time went.
    navigation.stopWatching();
    note(
      "auto_run_timing",
      null,
      JSON.stringify({
        ms: Date.now() - started,
        entryToFormMs: pageFacts.entryToFormMs(started, root),
        firstWriteMs: book.firstWriteAt && book.firstWriteAt - started,
        recognitionMs: fields.recognitionMs,
        scans: (JobsControlFields.scans?.() || 0) - scans,
        structuralScans:
          (JobsControlFields.structuralScans?.() || 0) - structuralScans,
        writes: book.stats,
        profileChecks: operation.checks(),
      }),
    );
    endPass();
  }
}
export const JobsAutomatic = Object.freeze({
  advance,
  observe,
  createFlow,
  state: (root) => runs.get(root)?.flow.snapshot() || null,
  release(root) {
    JobsAutomatic.cancel(root);
    for (const record of pendingRuns) {
      if (record.root === root || root?.contains(record.root)) {
        runs.delete(record.root);
        releaseLedger(record.root);
      }
    }
    runs.delete(root);
    releaseLedger(root);
    if (
      fillState.latest?.root === root ||
      root?.contains(fillState.latest?.root)
    )
      fillState.latest = null;
  },
  cancelPage() {
    // A receipt can replace the whole form while its review is still open.
    for (const record of new Set([...pendingRuns, fillState.latest])) {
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
