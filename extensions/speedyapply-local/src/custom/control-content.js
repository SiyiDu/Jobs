import { pageCommands } from "./page-commands.js";
import {
  applicationDialogFieldId,
  applicationDialogIssues,
  completionIssues,
} from "./completion-issues.js";
import { locateField } from "./field-location.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsAutomatic } from "./automatic-fill.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsAnswerMemory } from "./answer-memory.js";
import { JobsDiagnostics } from "./diagnostics.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsFormPipeline } from "./form-pipeline.js";
import { JobsSubmissionGuard } from "./submission-guard.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { failureCause } from "./automatic-field-policy.js";
export var JobsPageSession;
let initialized = false;
export function initializeControlContent() {
  if (initialized) return;
  initialized = true;
  (() => {
    const documentId = crypto.randomUUID();
    const phaseBusy = new Set([
      "in-progress",
      "recognizing",
      "ai-thinking",
      "ai-filling",
      "checking",
      "ai-review",
      "human-verification-submit",
      "submitting",
      "awaiting-transition",
      "uploading-resume",
      "reloading",
      "select-profile",
      "awaiting_transition",
    ]);
    const session = {
      adapter: undefined,
      profile: undefined,
      profileId: null,
      refill: undefined,
      phase: "idle",
      busy: false,
      submitted: false,
      pipelineOptions: undefined,
    };
    let profileVersion = null,
      runId = crypto.randomUUID(),
      sessionStartedAt = Date.now();
    const pageState = {
      documentId,
      get runId() {
        return runId;
      },
      get phase() {
        return session.phase;
      },
      set phase(value) {
        session.phase = value;
      },
      get profileName() {
        return session.profile?.profileName || "";
      },
      get startedAt() {
        return sessionStartedAt;
      },
    };
    let execution = Promise.resolve();
    let statusPresenter;
    let receiptJob;
    // A site can update history after rendering its receipt. Follow that
    // receipt only while the same visible marker and posting survive.
    const currentReceipt = () => {
      if (!receiptJob) return;
      const { marker, jobUrl, url } = receiptJob;
      if (
        marker &&
        JobsPlatformConfig.confirmation(document, session.adapter?.ats) !==
          marker
      )
        return;
      if (
        url === location.href ||
        (marker &&
          JobsJobMatch.same(jobUrl, url) &&
          JobsJobMatch.same(jobUrl, location.href))
      )
        return receiptJob;
    };
    const receiptPhase = () => currentReceipt()?.phase || null;
    let releaseSession;
    let generation = 0;
    // A platform's declared root wins; otherwise the root its adapter's run
    // owns, and before any run the page's single visible form.
    const root = () => {
      return JobsPlatformConfig.root(
        document,
        session.adapter?.ats,
        session.adapter && JobsAutomatic?.root?.(),
      );
    };
    const fields = JobsControlFields.create(document, root);
    JobsDiagnostics?.useReader(fields);
    const {
      snapshot,
      execute,
      clear: clearCommands,
    } = pageCommands({
      session,
      documentId,
      fields,
      root,
      receiptPhase,
      phaseBusy,
    });
    function run(script, options) {
      return start(script, options);
    }
    function start(script, options) {
      if (typeof options.jobsAdapterId !== "string" || !options.jobsAdapterId)
        throw Error("An explicit ATS adapter ID is required");
      const owner = { ats: options.jobsAdapterId };
      const lifecycleId = crypto.randomUUID();
      session.adapter = owner;
      JobsDiagnostics?.start(owner.ats, { ...options, pageSession: pageState });
      JobsAnswerMemory?.configure(
        options.autofillSettings?.saveResponses,
        options.ctx,
      );
      let heartbeat,
        stopped = false;
      const stopHeartbeat = () => {
        stopped = true;
        clearInterval(heartbeat);
        window.removeEventListener("pagehide", onPageHide);
      };
      const stop = (notify = true) => {
        if (!stopped && notify !== false) {
          try {
            void chrome.runtime
              .sendMessage({
                type: "jobs:control-unregister",
                documentId,
                lifecycleId,
              })
              .catch(() => {});
          } catch {}
        }
        stopHeartbeat();
        if (session.adapter === owner) {
          for (const node of document.querySelectorAll("[data-jobs-ai-review]"))
            node.setAttribute("data-jobs-review-pending", "");
          JobsAutomatic?.release?.(root());
          JobsAIReview?.release?.(root());
          clearCommands();
          session.adapter = null;
          releaseSession = null;
          session.profile = null;
          session.profileId = null;
          profileVersion = null;
          session.refill = null;
          JobsDiagnostics?.clear?.();
          JobsAnswerMemory?.stop();
          session.pipelineOptions = null;
          JobsControlFields.dispose();
        }
      };
      const onPageHide = () => stop();
      releaseSession = () => {
        if (session.adapter !== owner) return;
        for (const node of document.querySelectorAll("[data-jobs-ai-review]"))
          node.setAttribute("data-jobs-review-pending", "");
        JobsAutomatic?.release?.(root());
        JobsAIReview?.release?.(root());
        JobsAnswerMemory?.stop({ discard: true });
        stop();
        options.ctx?.abort?.("连接已改变，请重新开始填写");
        session.phase = "profile-unavailable";
        releaseSession = null;
      };
      const live = () => {
        try {
          return !!chrome.runtime?.id && options.ctx?.isInvalid !== true;
        } catch {
          return false;
        }
      };
      const invalidate = () => {
        if (stopped) return;
        stop(false);
        // Notify the existing lifecycle so its observers/timers stop as well.
        options.ctx?.abort?.("Extension context invalidated");
      };
      const register = async () => {
        if (stopped) return null;
        try {
          if (!live()) {
            invalidate();
            return null;
          }
          return await chrome.runtime.sendMessage({
            type: "jobs:control-register",
            documentId,
            lifecycleId,
          });
        } catch (error) {
          // sendMessage can throw synchronously before returning a Promise.
          // A live worker's temporary connection failure should still retry.
          if (
            !live() ||
            /Extension context invalidated/i.test(
              String(error?.message || error),
            )
          )
            invalidate();
          return null;
        }
      };
      options.ctx?.onInvalidated?.(stop);
      const registration = register();
      if (stopped) return;
      // Loading notifications or a restarted worker can forget a live SPA frame.
      // Renew the read-only registration; this never restarts autofill.
      heartbeat = setInterval(() => {
        if (session.adapter === owner) return register();
      }, 10000);
      window.addEventListener("pagehide", onPageHide, { once: true });
      const setMessage = (message, metadata = undefined) => {
        const outcome =
          receiptPhase() ||
          (JobsPlatformConfig.appliedStatus(document)
            ? "already-applied"
            : null);
        if (outcome) {
          session.phase = outcome;
          options.setMessage(session.phase);
          return;
        }
        session.phase = message || (session.submitted ? session.phase : "idle");
        options.setMessage(message, metadata);
        JobsDiagnostics?.phase(session.phase);
      };
      const getProfile = async () => {
        await registration;
        await JobsSubmissionGuard?.verify();
        if (stopped)
          throw Error("Extension context invalidated; refresh this page");
        if (profileVersion) JobsDiagnostics?.finishRun();
        session.phase = "in-progress";
        session.profileId = null;
        profileVersion = null;
        runId = crypto.randomUUID();
        sessionStartedAt = Date.now();
        JobsDiagnostics?.beginRun();
        try {
          // The original reader begins one fresh round; all later readers verify
          // that same version instead of silently replacing it mid-fill.
          const current = await options.getProfile();
          if (stopped) throw Error("连接已改变，请重新开始填写");
          const after = await chrome.runtime.sendMessage({
            type: "jobs:tab-profile",
          });
          if (stopped) throw Error("连接已改变，请重新开始填写");
          if (after?.error) throw Error(after.error);
          const signature = JobsProfileAnswers?.signature || JSON.stringify;
          if (
            !after?.data?.id ||
            signature(current) !== signature(after.data.profile)
          )
            throw Error("本页 Profile 已改变");
          const scope = root();
          const previousId = scope?.getAttribute("data-jobs-profile-id");
          if (
            options.jobsRecovery &&
            previousId &&
            previousId !== after.data.id
          )
            throw Error("恢复页面的 Profile 不一致，请核对已有填写内容");
          scope?.setAttribute("data-jobs-profile-id", after.data.id);
          session.profile = current;
          session.profileId = after.data.id;
          profileVersion = after.data.lastSync || after.data.revision || null;
          return session.profile;
        } catch (error) {
          if (/Profile|资料/.test(error.message || ""))
            setMessage(
              "profile-unavailable",
              failureCause("profile-unavailable", error),
            );
          throw error;
        }
      };
      // Remote capability does not change the user's normal adapter settings.
      // Commands are explicit, serialized and refused while the adapter is busy;
      // fill_answers only invokes the field writer, never a continuation.
      const wrapped = {
        ...options,
        pageSession: pageState,
        setMessage,
        getProfile,
      };
      session.pipelineOptions = JobsAutomatic
        ? JobsAutomatic.observe(wrapped)
        : wrapped;
      // Reattach the adapter's step/receipt observers in both modes. The first
      // recovered run preserves the current form instead of replaying its fill.
      return script(session.pipelineOptions);
    }
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (
        ![
          "jobs:control-inspect",
          "jobs:control-execute",
          "jobs:document-check",
          "jobs:private-session-invalidated",
        ].includes(message?.type)
      )
        return;
      if (sender.id !== chrome.runtime.id || sender.tab) {
        reply({ error: "Extension background only" });
        return;
      }
      if (message.type === "jobs:private-session-invalidated") {
        generation++;
        releaseSession?.();
        reply({ ok: true });
        return;
      }
      if (message.type === "jobs:document-check") {
        reply({ active: !!session.adapter, url: location.href });
        return;
      }
      if (message.type === "jobs:control-inspect") {
        try {
          reply({ data: snapshot() });
        } catch (error) {
          reply({ error: error.message });
        }
        return;
      }
      const task = execution.then(() => execute(message.command));
      execution = task.catch(() => {});
      task.then(reply, (error) =>
        reply({
          id: message.command?.id,
          state: "failed",
          error: error.message,
        }),
      );
      return true;
    });
    async function advance(target, action = "next", { review = false } = {}) {
      const scope = root();
      if (
        !session.adapter ||
        !session.profile ||
        !scope ||
        !fields.visible(target) ||
        !session.pipelineOptions ||
        !JobsAutomatic
      ) {
        JobsDiagnostics?.note(
          "auto_blocked",
          target,
          "Application scope or bound Profile unavailable",
        );
        session.pipelineOptions?.setMessage(
          "plugin-error",
          scope ? undefined : { reason: "no_form" },
        );
        return false;
      }
      return JobsAutomatic.advance({
        root: scope,
        profile: session.profile,
        action,
        target,
        review,
        setMessage: session.pipelineOptions.setMessage,
      });
    }
    // Both local surfaces prepare only the current form. Never click a step
    // button here; review confirmation owns continuation and submission guards.
    async function prepareAnswers() {
      if (
        session.busy ||
        phaseBusy.has(session.phase) ||
        session.submitted ||
        JobsAIReview?.pending()
      )
        throw Error("当前填写或审核尚未结束，请先检查当前状态。");
      const scope = root(),
        owner = session.adapter;
      if (!scope || !session.profile || !owner || !session.pipelineOptions)
        throw Error("当前没有可填写的申请表单。");
      session.busy = true;
      try {
        const ok = await JobsAutomatic.advance({
          root: scope,
          profile: session.profile,
          action: "fill",
          review: true,
          canProceed: () => session.adapter === owner && !session.submitted,
          setMessage: session.pipelineOptions.setMessage,
        });
        return {
          ok,
          phase: session.phase,
          pendingReview: !!JobsAIReview?.pending(),
        };
      } finally {
        session.busy = false;
      }
    }
    JobsPageSession = {
      run,
      entryToFormMs(started, form) {
        if (
          !session.pipelineOptions?.entryAt ||
          !session.pipelineOptions.formPage ||
          session.pipelineOptions.entryUrl !== location.href ||
          !form?.isConnected ||
          !root()?.contains(form)
        )
          return;
        const elapsed = started - session.pipelineOptions.entryAt;
        delete session.pipelineOptions.entryAt;
        if (Number.isSafeInteger(elapsed) && elapsed >= 0 && elapsed < 10000)
          return elapsed;
      },
      draft: prepareAnswers,
      refill: prepareAnswers,
      get state() {
        return pageState;
      },
      get profileVersion() {
        return profileVersion;
      },
      root,
      receiptPhase,
      savedReceiptUrl(jobUrl) {
        if (!jobUrl || !receiptJob?.saved || receiptJob.jobUrl !== jobUrl)
          return;
        return currentReceipt() ? location.href : "";
      },
      blockers: () => [
        ...applicationDialogIssues(
          JobsPlatformConfig.applicationDialog?.(root()),
        ),
        ...completionIssues(
          fields.scan(),
          JobsControlFields.blocksCompletion,
          JobsFormPipeline.outcome,
        ),
      ],
      locate: (fieldId) =>
        locateField(
          fieldId === applicationDialogFieldId
            ? { node: JobsPlatformConfig.applicationDialog?.(root())?.node }
            : fields.scan().find((row) => row.public.id === fieldId),
        ),
      advance,
      profile: () => session.profile,
      setAutofill: (callback) => {
        session.refill = callback;
      },
      attachStatus(presenter) {
        statusPresenter = presenter;
        const receipt = currentReceipt();
        if (session.submitted && (!receiptJob || receipt))
          presenter(
            ["confirmed", "already-applied"].includes(session.phase)
              ? session.phase
              : "submitting",
            {
              reportedUrl: receipt?.url || "",
              jobUrl: receipt?.jobUrl,
              receiptSaved: receipt?.saved,
            },
          );
      },
      attempted: () => {
        session.submitted = true;
        if (!["confirmed", "already-applied"].includes(session.phase))
          session.phase = "submitting";
        (statusPresenter || session.pipelineOptions?.setMessage)?.(
          session.phase,
        );
      },
      confirmed: (outcome = "confirmed", jobUrl = undefined) => {
        session.submitted = true;
        session.phase = outcome;
        const receipt = {
          url: location.href,
          jobUrl,
          phase: outcome,
          saved: false,
          marker:
            jobUrl &&
            JobsPlatformConfig.confirmation(document, session.adapter?.ats),
        };
        receiptJob = receipt;
        JobsAutomatic?.cancelPage?.();
        // The site's receipt is the page's outcome; show it in the side panel
        // and the answer console instead of a blank or "ready" state.
        (statusPresenter || session.pipelineOptions?.setMessage)?.(
          outcome,
          jobUrl ? { jobUrl } : undefined,
        );
        // Only this observation can acknowledge its own asynchronous write.
        return () => {
          if (currentReceipt() !== receipt) return;
          receipt.saved = true;
          (statusPresenter || session.pipelineOptions?.setMessage)?.(outcome, {
            jobUrl,
            reportedUrl: receipt.url,
            receiptSaved: true,
          });
        };
      },
    };
    JobsSubmissionGuard?.attach({
      cancel: () => JobsAutomatic?.cancel(root()),
      attempted: () => JobsPageSession.attempted(),
    });
  })();
}
