import { pageFacts } from "./page-state.js";
import { fieldDecision } from "./field-ledger.js";
import {
  editingAnotherField,
  revealField,
  rowContains,
  watchFieldCommits,
} from "./field-location.js";
import {
  applicationDialogIssues,
  completionIssues,
} from "./completion-issues.js";
import { stableStringify } from "./stable-value.js";
import {
  pendingVerificationWidget,
  watchHumanVerification,
} from "./human-verification.js";
import {
  navigationAction,
  effectiveAutofillSettings,
} from "./autofill-settings.js";
import { reloadOnce } from "./site-error-reload.js";
import { retainRunStop } from "./run-stop.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsAIReview } from "./ai-review.js";
import { JobsPlatformConfig } from "./platform-config.js";
import {
  validationPhases,
  stoppedPhases,
  readyPhase,
  retainRunFailure,
} from "./automatic-field-policy.js";

const transitionPhases = new Set(["submitting", "awaiting-transition"]);
// Subscribe for the lifetime of the page. The fill run owns decisions and writes.
export function observeFill(options, { owners, note, needsReview }) {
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
      record.readOnly = resume && !options.getProfile;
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
          (stoppedPhases.has(page.phase) || transitionPhases.has(page.phase))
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
      /submit/i.test(button.textContent) ? "submitting" : "awaiting-transition",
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
    const root = lastRun?.root.isConnected ? lastRun.root : pageFacts.root();
    if (!root) return;
    const url = location.href,
      reader = JobsControlFields.create(document, () => root);
    let errorTimer,
      refreshTimer,
      verifyingSubmission = false,
      completionKey = "";
    let pending = [],
      watching = true;
    const refresh = () => {
      if (checkFailure()) return;
      if (!active || !reader.visible(root) || location.href !== url) {
        stopWatching();
        return;
      }
      if (ownedRun || needsReview()) return;
      if (commits.editing()) return;
      const state = reader.state({ review: lastRun?.review });
      pending = state.rows.filter((row) =>
        JobsControlFields.blocksCompletion(row.public),
      );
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
      if (state.phase === "page-complete" && lastRun?.hasIncompleteReview?.()) {
        if (page.phase !== "complete-required") {
          page.phase = "complete-required";
          options.setMessage(page.phase);
        }
        return;
      }
      if (
        retainRunFailure(lastRun, state.phase) !== state.phase &&
        page.phase === lastRun?.phase
      )
        return;
      const next =
        state.phase === "page-complete"
          ? state.rows.length || lastRun?.review || state.completedSummary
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
          fieldDecision,
        ),
      ]);
      if (next !== page.phase || nextKey !== completionKey) {
        completionKey = nextKey;
        page.phase = next;
        options.setMessage(
          next,
          next === lastRun?.phase ? lastRun.phaseMetadata : undefined,
        );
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
    const commits = watchFieldCommits(
      root,
      (node) => {
        if (needsReview() || ownedRun) return;
        // A text field may already have left the live blocker list while typing.
        const phase = page.phase;
        queueMicrotask(() => {
          if (
            !watching ||
            ownedRun ||
            needsReview() ||
            location.href !== url ||
            !root.isConnected
          )
            return;
          refresh();
          if (
            !watching ||
            page.phase !== phase ||
            pending.some((row) => rowContains(row, node))
          )
            return;
          const next = pending[0] || { node: pendingVerificationWidget(root) };
          if (!editingAnotherField(root, node, next)) revealField(next);
        });
      },
      (node) => pending.find((row) => rowContains(row, node)),
    );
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
      watching = false;
      clearTimeout(errorTimer);
      clearTimeout(refreshTimer);
      observer.disconnect();
      commits.stop();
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
        if (message === null && transitionPhases.has(page.phase)) publish(null);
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
      const next = retainRunFailure(lastRun, message);
      publish(next, next === message ? metadata : lastRun?.phaseMetadata);
    },
  };
  owner.publish = publish;
  owners.set(wrapped.setMessage, owner);
  return wrapped;
}
