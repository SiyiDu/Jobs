import { completionPhase } from "./completion-issues.js";
import { readFormErrors } from "./retained-form-errors.js";
import { humanVerification } from "./human-verification.js";
import { readEmailVerification } from "./email-verification.js";
import { stableStringify } from "./stable-value.js";
import { controlNote } from "./control-observations.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { navigationEnabled } from "./platform-navigation.js";
import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";

export function formReadiness({
  visible,
  platform,
  root,
  pageFailure,
  scan,
  errorSummary,
  completion,
  blocksCompletion,
  verify,
  doc,
}) {
  const loadingSelector = '[aria-busy="true"],[role="progressbar"]';
  function loadingControls(scope) {
    if (!scope) return [];
    const controls = [...scope.querySelectorAll(loadingSelector)];
    if (scope.matches?.(loadingSelector)) controls.unshift(scope);
    return controls.filter(visible);
  }
  const pageLoader = (node) => !platform.loadingField?.(node);
  // A reported load belongs to the page, never to an unanswered question.
  // Read only the loading indicators while waiting, including on a form
  // whose actual fields have not mounted yet.
  async function waitForLoad(canProceed, signal, onWaiting) {
    const scope = root();
    const live = () =>
      !signal?.aborted &&
      JobsPageActions.live(canProceed) &&
      scope &&
      scope === root() &&
      scope.isConnected &&
      visible(scope);
    const busy = () => loadingControls(scope).some(pageLoader);
    if (!live()) return false;
    if (!busy()) return true;
    onWaiting?.();
    await JobsDOMWait.until(() => !live() || pageFailure() || !busy(), {
      root: scope,
      signal,
    });
    return live() && !pageFailure();
  }
  function state({ review = false, next = false } = {}) {
    const scope = root(),
      rows = scan();
    const failure = pageFailure(),
      dialog = JobsPlatformConfig.applicationDialog?.(scope),
      verification = humanVerification(scope),
      emailVerification = !!readEmailVerification(scope);
    const errors = readFormErrors(
      scope,
      platform,
      visible,
      errorSummary().nodes,
      rows,
    );
    const invalid = rows.filter(
      (row) =>
        row.public.invalid ||
        (row.public.required &&
          row.public.type === "file" &&
          row.public.commitState === "unconfirmed") ||
        (completion(row.public) === "required-empty" &&
          (!next || row.public.supported || row.public.type === "file")),
    );
    const loading = loadingControls(scope);
    const busy = loading.length > 0;
    const unsupported = rows.some(
      (row) => blocksCompletion(row.public) && !invalid.includes(row),
    );
    const blockers = rows
      .filter((row) => blocksCompletion(row.public))
      .map((row) => ({
        fieldId: row.public.id,
        component: row.public.component,
        reason: completion(row.public),
      }));
    const completedSummary =
      !!scope && !rows.length && !!platform.completedSummary?.(scope, visible);
    const readyExceptVerification =
      !!scope &&
      (rows.length > 0 || review || completedSummary) &&
      !failure &&
      !dialog &&
      !busy &&
      !errors.length &&
      !invalid.length &&
      (!unsupported || next);
    return {
      rows,
      errors,
      invalid,
      busy,
      pageBusy: loading.some(pageLoader),
      failure,
      dialog,
      verification,
      blockers,
      completedSummary,
      readyExceptVerification,
      ready:
        readyExceptVerification && !verification.pending && !emailVerification,
      phase: failure
        ? "site-error"
        : emailVerification
          ? "email-verification"
          : verification.pending
            ? "human-verification"
            : dialog
              ? "application-dialog"
              : completionPhase(invalid, errors, unsupported),
    };
  }
  async function settle(
    {
      review = false,
      next = false,
      selector,
      target,
      resolveTarget,
      canProceed = /** @type {() => boolean} */ (() => true),
      timeout = 2500,
      pending,
      signal,
      onWaiting,
      beforeReady,
      onVerification,
    } = /** @type {{review?:boolean, next?:boolean, selector?:string, target?:HTMLButtonElement|HTMLInputElement, resolveTarget?:()=>Element|null, canProceed?:()=>boolean, timeout?:number, pending?:(row:ReturnType<typeof scan>[number])=>boolean, signal?:AbortSignal, onWaiting?:()=>void, beforeReady?:(button?:Element)=>unknown, onVerification?:()=>Promise<boolean>}} */ ({}),
  ) {
    canProceed = JobsPageActions.guard(canProceed);
    // Reconcile a previously pending save before using cached completion.
    // This reads acknowledgements only; it never retries the write.
    if (!(await verify(canProceed)))
      return pending
        ? {
            state: state({ review, next }),
            blocked: "page-save-unconfirmed",
          }
        : null;
    const quietMs = 200;
    let hadTarget = false;
    let deadline = Date.now() + timeout;
    let previous = "",
      since = Date.now(),
      reads = 0;
    const buttonsNow = () => {
      const button = resolveTarget ? resolveTarget() : target;
      const buttons = button
        ? [button]
        : !resolveTarget && selector
          ? [...doc.querySelectorAll(selector)]
          : [];
      return buttons.filter((node) => visible(node) && navigationEnabled(node));
    };
    const fingerprintOf = (rows) =>
      stableStringify(rows.map((row) => [row.public, row.raw]));
    const live = () =>
      JobsPageActions.live(canProceed) && root() && visible(root());
    while (live()) {
      const current = state({ review, next });
      reads++;
      if (current.failure) return null;
      if (pending && current.pageBusy) {
        if (!(await waitForLoad(canProceed, signal, onWaiting))) return null;
        previous = "";
        since = Date.now();
        deadline = since + timeout;
        reads = 0;
        continue;
      }
      if (pending && current.rows.some(pending)) {
        // Discovery waits on the questions we can act on. An unrelated
        // field changing or a background timer waking late is not an answer.
        let shape = null,
          stableSince = 0,
          notified = false;
        const started = Date.now();
        let first = current;
        const result = await JobsDOMWait.until(
          () => {
            if (!live()) return { stopped: true };
            const observed = first || state({ review, next });
            first = null;
            if (observed.failure) return { stopped: true };
            if (observed.pageBusy) return { rescan: true };
            const fields = observed.rows.filter(pending);
            if (!fields.length) return { rescan: true };
            const now = Date.now();
            const key = fingerprintOf(fields);
            if (key === shape && now - stableSince >= quietMs)
              return { state: observed, pending: true };
            if (key !== shape) stableSince = now;
            shape = key;
            if (!notified && now - started >= timeout) {
              notified = true;
              onWaiting?.();
            }
            return null;
          },
          { root: root(), signal, interval: quietMs },
        );
        if (!result || result.stopped) return null;
        if (result.pending) return result;
        // Loading resumed or the last candidate disappeared. Re-evaluate
        // the page before authorizing any write or navigation.
        previous = "";
        since = Date.now();
        deadline = since + timeout;
        reads = 0;
        continue;
      }
      const buttons = buttonsNow();
      hadTarget ||= buttons.length === 1;
      const fingerprint = fingerprintOf(current.rows);
      if (
        current.dialog ||
        current.verification.pending ||
        current.phase === "email-verification"
      ) {
        // Field discovery is complete. Let the run show any answer or
        // draft review before waiting for verification at final submit.
        if (pending) return { state: current, pending: false };
        if (current.dialog || current.phase === "email-verification")
          return null;
        if (!current.readyExceptVerification || !(await onVerification?.()))
          return null;
        previous = "";
        since = Date.now();
        deadline = since + timeout;
        continue;
      }
      // An empty intermediate render is no more authoritative than a filled
      // one. Both must survive the same quiet interval before acting.
      if (
        current.busy ||
        fingerprint !== previous ||
        !current.ready ||
        ((selector || target) && buttons.length !== 1)
      ) {
        since = Date.now();
        previous = fingerprint;
      } else if (Date.now() - since >= quietMs) {
        // A throttled tab may wake past the deadline. This current read
        // matched the last one and still passes authorization below.
        // Async authorization belongs inside the readiness barrier. Its
        // result cannot authorize a DOM snapshot that changed while waiting.
        // Network authorization has its own timeout. Its elapsed time must
        // not consume the DOM stability budget; always re-read afterwards.
        if (beforeReady) {
          const checking = Date.now();
          await beforeReady(buttons[0]);
          deadline += Date.now() - checking;
          if (!JobsPageActions.live(canProceed) || !root() || !visible(root()))
            return null;
          const verified = state({ review, next }),
            verifiedButtons = buttonsNow();
          if (
            !verified.ready ||
            fingerprintOf(verified.rows) !== fingerprint ||
            verifiedButtons.length !== buttons.length ||
            verifiedButtons[0] !== buttons[0]
          ) {
            controlNote(
              "auto_readiness_changed",
              null,
              JSON.stringify({
                fields: verified.rows.length,
                invalid: verified.invalid.length,
                errors: verified.errors.length,
                busy: verified.busy,
                buttons: verifiedButtons.length,
              }),
            );
            previous = "";
            since = Date.now();
            continue;
          }
          return { state: verified, button: verifiedButtons[0] };
        }
        return { state: current, button: buttons[0] };
      }
      // One throttled sleep can outlast the budget: read a changed page again.
      if (Date.now() >= deadline && reads > 2) break;
      await new Promise((resolve) => doc.defaultView.setTimeout(resolve, 50));
    }
    if (JobsPageActions.live(canProceed) && root() && visible(root())) {
      const blocked = state({ review, next });
      const buttons = buttonsNow().length;
      // A temporary replacement may recover. Only diagnose a lost target
      // when the form is otherwise ready and the wait actually expires.
      const missingTarget =
        blocked.ready && (selector || target) && buttons !== 1;
      controlNote(
        !missingTarget
          ? "auto_readiness_timeout"
          : hadTarget
            ? "auto_navigation_target_changed"
            : "auto_navigation_target_unresolved",
        null,
        JSON.stringify({
          invalid: blocked.invalid.length,
          errors: blocked.errors.length,
          busy: blocked.busy,
          buttons,
        }),
      );
      for (const row of blocked.rows.filter((row) =>
        blocksCompletion(row.public),
      ))
        controlNote(
          "auto_readiness_field",
          row.node,
          JSON.stringify({
            component: row.public.component,
            reason: completion(row.public),
            required: row.public.required,
            writable: row.public.supported,
          }),
        );
    }
    return null;
  }

  return { state, waitForLoad, settle };
}
