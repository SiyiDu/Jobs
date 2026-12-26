import { shape } from "./automatic-field-policy.js";
import { ledgerFor, fieldDecision } from "./field-ledger.js";
import { stableStringify } from "./stable-value.js";
import { avatureMethodChooser } from "./avature-site.js";
import { publicPageUrl } from "./public-job-url.js";
import { JobsControlConfig } from "./control-config.js";
import { JobsAutomatic } from "./automatic-fill.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsAIReview } from "./ai-review.js";
import { claimAgentOperator } from "./operator-state.js";
import { JobsOperationContext } from "./operation-context.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsSubmissionGuard } from "./submission-guard.js";
import { JobsPlatformConfig } from "./platform-config.js";
export function pageCommands({
  session,
  hasProfile,
  documentId,
  fields,
  root,
  receiptPhase,
  phaseBusy,
}) {
  let revision = 0,
    signature = "",
    transition,
    nextWasRejected = false;
  const results = new Map();
  const safeUrl = () => publicPageUrl(location.href);
  function button(action) {
    return root()
      ? JobsPlatformConfig.navigation(document, session.adapter?.ats, action)
      : null;
  }
  function snapshot() {
    if (!session.adapter) throw Error("No active ATS adapter");
    const state = fields.state(),
      rows = state.rows,
      unresolved = rows.filter(
        (row) => !JobsControlFields.complete(row.public),
      );
    if (
      session.submitted &&
      !receiptPhase() &&
      !JobsPlatformConfig.appliedStatus(document) &&
      (state.errors.length || rows.some((row) => row.public.invalid))
    ) {
      session.phase = "submission-error";
      JobsSubmissionGuard?.validationError?.();
    }
    if (transition) {
      const identity = stableStringify(
        rows.map((row) => [row.public.id, row.public.question]),
      );
      if (
        location.href !== transition.url ||
        root() !== transition.root ||
        identity !== transition.identity ||
        rows.some((row) => row.public.invalid) ||
        Array.from(
          root()?.querySelectorAll('[role="alert"],[aria-live="assertive"]') ||
            [],
        ).some((node) => fields.visible(node) && node.textContent.trim())
      ) {
        nextWasRejected =
          rows.some((row) => row.public.invalid) || state.errors.length > 0;
        transition = null;
        session.phase = state.errors.length ? state.phase : "complete-required";
      }
    }
    const reportedPhase =
      receiptPhase() ||
      (fields.pageFailure()
        ? "site-error"
        : session.phase === "site-error"
          ? session.phase
          : root()
            ? state.phase === "email-verification" &&
              !["confirmed", "already-applied"].includes(session.phase)
              ? state.phase
              : session.phase
            : session.adapter.ats === "avature" &&
                avatureMethodChooser(document)
              ? session.phase
              : "unsupported_form");
    // A command may arrive before the SPA's location change notification.
    const { profile, profileId } = hasProfile()
      ? session
      : { profile: null, profileId: null };
    const review = profile ? JobsAIReview?.remoteState?.(root()) : null;
    const fingerprint = stableStringify([
      location.href,
      reportedPhase,
      profileId,
      profile?.profileName,
      rows.map((row) => [row.public, row.raw]),
      review,
    ]);
    if (signature !== fingerprint) {
      signature = fingerprint;
      revision++;
    }
    const actions = ["inspect"];
    if (
      JobsControlConfig?.enabled === true &&
      profile &&
      !session.busy &&
      !session.submitted &&
      reportedPhase === "ai-review" &&
      review?.ready
    ) {
      if (
        review.items.some((item) =>
          rows.some(
            (row) => row.public.id === item.fieldId && row.public.supported,
          ),
        )
      )
        actions.push("answer_review");
      actions.push("confirm_review");
    }
    if (
      JobsControlConfig?.enabled === true &&
      profile &&
      reportedPhase !== "site-error" &&
      reportedPhase !== "email-verification" &&
      !session.busy &&
      !phaseBusy.has(session.phase) &&
      !session.submitted &&
      root()
    ) {
      if (session.refill && !rows.some((row) => row.public.filled))
        actions.push("autofill");
      if (rows.some((row) => row.public.supported))
        actions.push("fill_answers");
      // Unknown controls are not proof of completeness. A supervised caller
      // can inspect them; this first version refuses automatic advancement.
      if (!JobsAIReview?.pending()) {
        if (button("next") && fields.state({ next: true }).ready)
          actions.push("next");
        if (button("submit") && state.ready) actions.push("submit");
      }
    }
    return {
      documentId,
      revision,
      url: safeUrl(),
      title: document.title.slice(0, 500),
      profileId,
      profileName: profile?.profileName || "",
      ats: session.adapter.ats,
      phase: reportedPhase,
      visibility: document.visibilityState,
      coverage: "partial",
      fields: rows
        .map((row) => {
          // Internal field semantics evolve independently of the remote
          // contract. Export its explicit fields, never a rest-object that
          // leaks new section/adapter metadata into an older server schema.
          const field = Object.fromEntries(
            [
              "id",
              "question",
              "type",
              "required",
              "filled",
              "invalid",
              "supported",
              "options",
            ]
              .filter((key) => key in row.public)
              .map((key) => [key, row.public[key]]),
          );
          return {
            ...field,
            ...(row.public.type === "file" ? {} : { value: row.raw }),
            // Who decided this field and why it was left, from the run's ledger.
            outcome: fieldDecision(row.node),
          };
        })
        .slice(0, 150),
      ...(JobsDiagnostics ? { events: JobsDiagnostics.recentEvents() } : {}),
      counts: {
        total: rows.length,
        unfilled: unresolved.length,
        unsupported: rows.filter((row) => !row.public.supported).length,
      },
      ...(review ? { review } : {}),
      actions,
      observedAt: Date.now(),
    };
  }
  const outcome = (action, extra = {}) => ({
    action,
    phase: session.phase,
    evidence: { type: "none", text: "" },
    ...extra,
  });
  async function execute(command) {
    if (JobsControlConfig?.enabled !== true)
      throw Error("Remote execution is disabled");
    if (!session.adapter || command?.target?.documentId !== documentId)
      throw Error("Page was replaced");
    if (!Number.isFinite(command.expiresAt) || command.expiresAt <= Date.now())
      throw Error("Command expired");
    if (
      typeof command.id !== "string" ||
      command.id.length > 128 ||
      !command.id
    )
      throw Error("Invalid command ID");
    const key = stableStringify(command),
      existing = results.get(command.id);
    if (existing) {
      if (existing.key !== key) throw Error("Command ID reused");
      return existing.result;
    }
    const current = snapshot();
    if (command.target.revision !== current.revision)
      throw Error("Page changed; inspect it again");
    if (!current.actions.includes(command.action))
      throw Error("Action is unavailable in the current page state");
    const record = {
      key,
      result:
        /** @type {{id:string,state:string,error?:string,data?:object}} */ ({
          id: command.id,
          state: "unknown",
          error: "Action interrupted; do not repeat automatically",
        }),
    };
    results.set(command.id, record);
    session.busy = true;
    let operation, submitCommandEpoch;
    try {
      let data;
      if (command.action === "inspect") data = outcome("inspect");
      else {
        const actor = await claimAgentOperator();
        if (command.action === "submit") submitCommandEpoch = actor.epoch;
        const owner = session.adapter;
        const reviewAction = ["answer_review", "confirm_review"].includes(
          command.action,
        );
        operation = JobsOperationContext.create({
          root: root(),
          getRoot: root,
          profile: session.profile,
          profileId: session.profileId,
          expiresAt: command.expiresAt,
          canProceed: () =>
            session.adapter === owner &&
            hasProfile() &&
            !session.submitted &&
            (!JobsAIReview?.pending() ||
              (reviewAction &&
                JobsAIReview.matches(root(), current.review?.id))),
        });
        await operation.verify();
        if (snapshot().revision !== command.target.revision)
          throw Error("Page changed while checking Profile");
      }
      if (command.action === "answer_review") {
        const answers = command.args?.answers;
        if (
          !Array.isArray(answers) ||
          !answers.length ||
          answers.length > 100 ||
          new Set(answers.map((answer) => answer.fieldId)).size !==
            answers.length
        )
          throw Error("Invalid review answers");
        const appliedFieldIds = [],
          failedFieldIds = [];
        for (const answer of answers) {
          const item = current.review.items.find(
            (item) => item.fieldId === answer.fieldId,
          );
          try {
            await operation.verify();
            if (!item) throw Error("Answer is not in the current review");
            const result = await operation.write(() =>
              JobsAIReview.remoteAnswer(
                root(),
                current.review.id,
                item.itemId,
                { version: item.version, value: answer.value },
                operation.current,
              ),
            );
            if (!result?.ok)
              throw Error(result?.error || "Review did not accept answer");
            appliedFieldIds.push(answer.fieldId);
          } catch (error) {
            failedFieldIds.push(answer.fieldId);
            JobsDiagnostics?.note(
              "auto_remote_review_failed",
              null,
              String(error.message || error),
            );
          }
        }
        data = outcome(command.action, { appliedFieldIds, failedFieldIds });
      } else if (command.action === "confirm_review") {
        await operation.verify();
        if (snapshot().revision !== command.target.revision)
          throw Error("Review changed while checking Profile");
        const ok = await operation.write(() =>
          JobsAIReview.remoteConfirm(
            root(),
            current.review.id,
            operation.current,
          ),
        );
        if (!ok) throw Error("Review confirmation failed");
        if (
          current.review.action === "submit" &&
          session.phase === "submitting"
        )
          session.submitted = true;
        data = outcome(command.action);
      } else if (command.action === "autofill") {
        session.phase = "in-progress";
        await operation.write(() => session.refill(operation.current));
        await operation.verify();
        session.phase = "autofill-complete";
        data = outcome("autofill");
      } else if (command.action === "fill_answers") {
        const answers = command.args?.answers;
        if (
          !Array.isArray(answers) ||
          !answers.length ||
          answers.length > 100 ||
          new Set(answers.map((answer) => answer.fieldId)).size !==
            answers.length
        )
          throw Error("Invalid answer list");
        const appliedFieldIds = [],
          failedFieldIds = [];
        const canProceed = operation.current;
        const initial = new Map(
          fields.scan().map((row) => [row.public.id, shape(row)]),
        );
        for (const answer of answers) {
          let row;
          try {
            await operation.verify();
            row = fields
              .scan()
              .find((item) => item.public.id === answer.fieldId);
            if (
              !row ||
              !canProceed() ||
              initial.get(answer.fieldId) !== shape(row) ||
              JSON.stringify(answer.value).length > 10000
            )
              throw Error("Field changed or answer expired");
            const scope = root();
            const ledger = ledgerFor(scope) || JobsFormPipeline.ledger(scope);
            const written = await operation.write(() =>
              JobsFormPipeline.write(
                row.node,
                { value: answer.value },
                {
                  ledger,
                  root: scope,
                  decider: "remote",
                  source: "remote",
                  replace: answer.replace === true,
                  canProceed,
                },
              ),
            );
            if (!written.ok)
              throw Error(
                written.reason || "Page did not keep the remote answer",
              );
            appliedFieldIds.push(answer.fieldId);
          } catch (error) {
            failedFieldIds.push(answer.fieldId);
            JobsDiagnostics?.note(
              "auto_remote_field_failed",
              row?.node,
              String(error.message || error),
            );
          }
        }
        data = outcome("fill_answers", { appliedFieldIds, failedFieldIds });
      } else if (command.action !== "inspect") {
        const target = button(command.action);
        if (!target || !fields.state({ next: command.action === "next" }).ready)
          throw Error("Button is missing or page changed");
        // Remote and automatic navigation share the same finish barrier and
        // durable submission guard. A remote command is never a second writer.
        const advanced = await JobsAutomatic.advance({
          root: root(),
          profile: session.profile,
          action: command.action,
          submitCommandEpoch,
          target,
          retry: true,
          retryAfterValidation: command.action === "next" && nextWasRejected,
          canProceed: operation.current,
          setMessage: (message) => {
            session.phase = message;
            if (message === "submitting") session.submitted = true;
            if (message === "awaiting-transition") {
              nextWasRejected = false;
              transition = {
                url: location.href,
                root: root(),
                identity: JSON.stringify(
                  current.fields.map((row) => [row.id, row.question]),
                ),
              };
            }
            session.pipelineOptions?.setMessage(message);
          },
        });
        if (!advanced) throw Error("Page did not permit continuation");
        if (command.action === "submit" && !session.submitted)
          throw Error("Page did not authorize submission");
        data = outcome(command.action);
      }
      record.result = { id: command.id, state: "completed", data };
    } catch (error) {
      record.result = {
        id: command.id,
        state: session.submitted ? "unknown" : "failed",
        error: String(error.message || error).slice(0, 500),
      };
      if (session.phase === "in-progress") session.phase = "complete-required";
    } finally {
      operation?.release();
      session.busy = false;
    }
    return record.result;
  }

  return { snapshot, execute, clear: () => results.clear() };
}
