import { JobsOperator, permitsSubmit } from "./operator-state.js";
import { humanVerification } from "./human-verification.js";
import { JobsDOMWait } from "./dom-wait.js";
import {
  navigationAction,
  effectiveAutofillSettings,
} from "./autofill-settings.js";
import { captureCorpusPage } from "./corpus-content.js";
import { JobsPageActions } from "./page-actions.js";
import { navigationEnabled } from "./platform-navigation.js";
import { JobsSubmissionGuard } from "./submission-guard.js";
import { JobsAIReview } from "./ai-review.js";
import { readyPhase } from "./automatic-field-policy.js";

// A keyboard confirmation can never authorize a final submit. A click
// authorizes only the step shown when the person confirmed the review.
export function confirmationChanged(confirmed, next) {
  return (
    !!confirmed &&
    (next !== confirmed.action || (confirmed.keyboard && next === "submit"))
  );
}

// One step owns its target, preparation and manual-submit watch. The
// document run may adopt another step while a review is open.
export function createFillNavigation(
  {
    root,
    flow,
    operation,
    reader,
    book,
    employment,
    drafts,
    setMessage,
    note,
    controller,
  },
  {
    selector = undefined,
    target = undefined,
    action = "submit",
    stopBefore = undefined,
    switchOff = false,
    review = false,
    onNavigate = (_action) => {},
    resolveNavigation = undefined,
    allowsNavigation = (_action) => true,
    navigation = undefined,
    verifyNavigation = undefined,
    submitCommandEpoch = undefined,
    observedOutcome,
    cards,
  },
) {
  const { current, assertCurrent } = operation;
  const operatorEpoch = JobsOperator.read().epoch;
  function operatorBlock(step) {
    if (step !== "submit") return;
    const operator = JobsOperator.read();
    if (permitsSubmit(operator, operatorEpoch, submitCommandEpoch)) return;
    return operator.epoch !== operatorEpoch
      ? "auto_navigation_operator_changed"
      : "auto_navigation_operator_blocked";
  }
  let hold = null;
  let stopSubmitWatch = () => {};
  const beforeTarget = () =>
    drafts?.beforeTarget(action, review, target, selector);
  const settleOptions = () => {
    // A switch turned off during fill no longer has a navigation target to await.
    applySwitch();
    // An unsaved editor may disable Next/Submit until review. Settle the
    // fields only, then resolve the live target again once the hold clears.
    const requested = hold ? "fill" : action;
    // A footer may be remounted while the adapter fills fields. Follow only
    // the same action. A different stage must go through finish and review.
    const resolveTarget = () => {
      const step = resolveNavigation();
      return step?.action === requested ? step.target : null;
    };
    return {
      review,
      next: requested === "next",
      selector: requested === "fill" ? undefined : selector,
      target: requested === "fill" ? undefined : target,
      resolveTarget:
        requested !== "fill" && resolveNavigation && target
          ? resolveTarget
          : undefined,
      beforeReady,
    };
  };
  const pendingEmploymentReview = () =>
    employment.pendingEmploymentReview(action, stopBefore);
  let employmentHeldPreparation = false;
  // History retains event types but drops free text. Keep only the deciding
  // reason, and emit it once if the step actually ends without a click.
  let stopEvent;
  function stopAtStep(event) {
    stopEvent = event;
    stopBefore = action;
    action = "fill";
  }
  const applySwitch = () => {
    if (action === "fill") return;
    const blocked = operatorBlock(action);
    if (blocked) stopAtStep(blocked);
    else if (!allowsNavigation(action))
      stopAtStep("auto_navigation_switch_off");
  };
  applySwitch();
  let waitedForVerification = false;
  const beforeReady = async (button) => {
    if (resolveNavigation && button) target = button;
    await operation.verify({ fresh: false });
    if (await employment.reconcileResumeEmployment()) return;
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
        stopAtStep("auto_navigation_switch_off");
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
      applySwitch();
      if (action === "fill") return;
      await JobsSubmissionGuard?.beforeNavigate(
        action,
        root,
        target || document.querySelector(selector),
        undefined,
        submitCommandEpoch,
      );
    }
  };
  async function waitForVerification() {
    if (
      action !== "submit" ||
      hold ||
      book.handedOver() ||
      JobsAIReview.pending()
    )
      return false;
    // The site or the person may submit while we wait, including via a
    // declared link rather than a button. Retire this intent on either.
    stopSubmitWatch();
    const manual = (event) => {
      const button = target || (selector && document.querySelector(selector));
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
        if (!current() || book.handedOver()) return { present: false };
        const state = humanVerification(root);
        return state.pending ? null : state;
      },
      { root, signal: controller.signal },
    );
    assertCurrent();
    if (!verified?.present) stopAtStep("auto_navigation_verification_lost");
    setMessage("checking");
    return true;
  }
  async function finish(prepared, confirmed = null) {
    const outcome = observedOutcome();
    if (outcome) {
      flow.block();
      setMessage(outcome);
      return false;
    }
    flow.move("checking");
    let next = navigation?.();
    // Some sites mount their footer only after the last field validates.
    // Wait for the adapter's unique live step, never replay a navigation.
    if (next?.pendingNavigation && !hold && !book.handedOver() && !confirmed) {
      await JobsDOMWait.until(
        () => !current() || !navigation()?.pendingNavigation,
        { root, signal: controller.signal, timeout: 1500 },
      );
      assertCurrent();
      next = navigation();
    }
    if (
      next &&
      (action !== next.action ||
        (resolveNavigation &&
          (target !== next.target || stopBefore !== next.stopBefore)))
    ) {
      if (resolveNavigation) stopBefore = next.stopBefore;
      stopEvent = undefined;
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
    if (confirmationChanged(confirmed, action)) {
      if (!(await beforeTarget())) JobsAIReview.summary(root, reader, []);
      confirmed.changed?.(action);
      JobsAIReview.stepChanged?.(root, action);
      flow.move("review");
      setMessage("ai-review");
      return false;
    }
    if (await beforeTarget()) {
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
      (!employmentHeldPreparation && prepared) ||
      (await reader.settle({
        ...settleOptions(),
        canProceed: current,
        onVerification: waitForVerification,
      }));
    if (!settled)
      throw Object.assign(Error("页面尚未就绪，请检查校验提示和继续按钮"), {
        reason: "not_ready",
      });
    // settle includes navigation authorization and revalidates its snapshot.
    // Keep the accepted barrier and click in one synchronous continuation.
    if (!current() || !reader.state({ review, next: action === "next" }).ready)
      throw Object.assign(Error("仍有必填、校验错误或不支持的控件"), {
        reason: "not_ready",
      });
    // A field its operator took over hands the page back to them as well.
    if (hold || book.handedOver()) {
      flow.block();
      if (hold) note("auto_navigation_held", null, hold.reason);
      else note("auto_navigation_field_taken", null);
      setMessage(hold?.phase || "complete-manually", hold?.cause);
      return false;
    }
    const employmentConflicts = pendingEmploymentReview();
    if (employmentConflicts.length) {
      cards.requestEmploymentReview(employmentConflicts);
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
      if (stopEvent) note(stopEvent, null);
      else if (next?.pendingNavigation)
        note("auto_navigation_target_unresolved", null);
      else if (stopBefore === "next" || stopBefore === "submit")
        note(
          (next ? next.switchOff : switchOff)
            ? "auto_navigation_switch_off"
            : "auto_navigation_adapter_hold",
          null,
        );
      setMessage(readyPhase({ action, stopBefore }));
      return true;
    }
    return navigateOnce(settled);
  }
  function navigateOnce(settled) {
    const buttons = (
      target ? [target] : [...document.querySelectorAll(selector)]
    ).filter((node) => reader.visible(node) && navigationEnabled(node));
    const currentStep = resolveNavigation?.();
    if (
      (currentStep &&
        (currentStep.action !== action ||
          currentStep.target !== settled.button)) ||
      buttons.length !== 1 ||
      buttons[0] !== settled.button
    ) {
      throw Object.assign(Error("继续按钮已变化"), {
        code: currentStep?.switchOff ? "switch_off" : "target_changed",
      });
    }
    assertCurrent();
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
    // A replacement extension context loses the in-memory click latch. A
    // marker on this step can only veto a repeat, never confirm a receipt.
    root.setAttribute?.("data-jobs-navigation", action);
    if (
      !(JobsSubmissionGuard
        ? JobsSubmissionGuard.clickNavigate(
            action,
            buttons[0],
            submitCommandEpoch,
          )
        : JobsPageActions.click(buttons[0]))
    ) {
      root.removeAttribute?.("data-jobs-navigation");
      throw Object.assign(Error("Navigation cancelled before click"), {
        code: "click_cancelled",
      });
    }
    return true; // Attempt only. The original ATS success observer owns receipts.
  }

  return {
    finish,
    settleOptions,
    beforeTarget,
    get action() {
      return action;
    },
    get nextAction() {
      const step = navigation?.()?.action || action;
      return operatorBlock(step) ? "fill" : step;
    },
    get review() {
      return review;
    },
    hold(reason) {
      hold = reason;
    },
    stopWatching() {
      stopSubmitWatch();
    },
  };
}
