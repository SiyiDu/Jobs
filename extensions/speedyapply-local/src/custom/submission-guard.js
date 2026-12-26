import { JobsOperator, permitsSubmit } from "./operator-state.js";
import { pageLifetime } from "./page-lifetime.js";

import { humanVerification } from "./human-verification.js";
import { readEmailVerification } from "./email-verification.js";

import { JobsPageActions } from "./page-actions.js";
import { JobsAvailability } from "./job-availability.js";
export let JobsSubmissionGuard;
export function initializeSubmissionGuard() {
  if (JobsSubmissionGuard || location.protocol !== "https:") return;
  let bridge = {};
  pageLifetime.start();
  const stop = () => {
    if (pageLifetime.stop()) bridge.cancel?.();
  };
  function verify() {
    if (!pageLifetime.available()) throw Error("岗位已失效或页面已关闭");
  }
  const visible = (node) => {
    if (
      !node?.isConnected ||
      node.closest('[hidden],[inert],[aria-hidden="true"]')
    )
      return false;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
    }
    return true;
  };
  function blocker(root, filled) {
    const challenge = readEmailVerification(root || document);
    if (challenge && challenge.id !== filled?.id)
      return "等待邮箱验证码，请填写后在网页提交";
    if (humanVerification(root || document).pending)
      return "等待你完成人机验证，请在网页操作";
    if (
      [
        ...document.querySelectorAll(
          'input[autocomplete="one-time-code"],input[name*="verificationCode" i],input[name*="otp" i]',
        ),
      ].some((node) => visible(node) && !filled?.fields.includes(node))
    )
      return "等待验证码／邮箱验证";
    if (
      [...document.querySelectorAll('[role="alert"],h1,h2')].some(
        (node) =>
          visible(node) &&
          /verify (?:that )?you are human|security challenge|complete the captcha/i.test(
            node.textContent,
          ),
      )
    )
      return "等待验证码处理";
    return "";
  }
  let submissionGuard,
    submitEpoch,
    submitTarget,
    pendingForm,
    submissionAttempted = false,
    clickingSubmit = false,
    clickValidation = false,
    manualSubmit = false;
  async function beforeNavigate(
    action,
    root,
    target,
    filled = undefined,
    commandEpoch = undefined,
  ) {
    verify();
    const signal = pageLifetime.signal;
    const actorEpoch = JobsOperator.read().epoch;
    if (action === "submit") submitTarget = null;
    if (
      action === "submit" &&
      !permitsSubmit(JobsOperator.read(), actorEpoch, commandEpoch)
    )
      throw Object.assign(Error("请由本人在网页确认提交"), {
        code: "operator_blocked",
      });
    // Returning to a newly mounted step may create a new run in this document.
    // That permits filling/Next, never a second automatic final submission.
    if (action === "submit" && (submissionAttempted || manualSubmit))
      throw Object.assign(Error("此前提交结果待核实，不能重复自动提交"), {
        code: "submission_pending",
      });
    if (JobsAvailability?.unavailable()) stop();
    signal.throwIfAborted();
    if (action === "submit" && !submissionGuard) {
      const url = location.href;
      const reply = await chrome.runtime.sendMessage({
        type: "jobs:submission-prepare",
        actorEpoch,
        commandEpoch,
        url,
      });
      if (reply?.error || !reply?.data?.id)
        throw Object.assign(Error(reply?.error || "无法建立提交保护"), {
          code: reply?.code,
        });
      submissionGuard = reply.data.id;
      pendingForm = { root, url };
    }
    signal.throwIfAborted();
    if (action === "submit") {
      if (pendingForm.url !== location.href) throw Error("提交前页面已变化");
      if (!permitsSubmit(JobsOperator.read(), actorEpoch, commandEpoch))
        throw Object.assign(Error("提交前操作人已变化"), {
          code: "operator_changed",
        });
      submitEpoch = actorEpoch;
    }
    const reason = blocker(root, filled);
    if (reason) throw Error(reason);
    verify();
    if (action === "submit") submitTarget = target;
  }
  function afterNavigate() {
    if (submissionGuard) {
      submissionAttempted = true;
      bridge.attempted?.();
      void chrome.runtime
        .sendMessage({
          type: "jobs:submission-attempted",
          id: submissionGuard,
          url: location.href,
        })
        .catch(() => {});
      if (clickValidation) validationError();
    }
  }
  function clickNavigate(action, target, commandEpoch = undefined) {
    if (JobsAvailability?.unavailable()) stop();
    if (!JobsPageActions.allowed()) return false;
    if (
      action === "submit" &&
      (submissionAttempted ||
        manualSubmit ||
        !submitEpoch ||
        target !== submitTarget ||
        !permitsSubmit(JobsOperator.read(), submitEpoch, commandEpoch) ||
        pendingForm?.url !== location.href)
    )
      return false;
    clickingSubmit = action === "submit";
    clickValidation = false;
    let dispatched = false;
    const observeClick = (event) => {
      if (event.composedPath().includes(target)) dispatched = true;
    };
    window.addEventListener("click", observeClick, true);
    try {
      const clicked = JobsPageActions.click(target);
      return clicked && dispatched;
    } finally {
      window.removeEventListener("click", observeClick, true);
      // A method return or exception alone is not an executed click. Retain
      // preparation if dispatch is unproven; never manufacture an attempt.
      if (dispatched && action === "submit") afterNavigate();
      clickingSubmit = false;
      clickValidation = false;
    }
  }
  // Greenhouse can request the code in response to the first Submit. Finish
  // that same attempt without preparing or recording another application.
  async function confirmEmail(filled, root, target, current) {
    const continued =
      submissionAttempted &&
      pendingForm?.root === root &&
      pendingForm.url === location.href;
    const action = filled.numeric || continued ? "next" : "submit";
    // Greenhouse's second Submit still completes an application even though
    // the journal treats it as a continuation. Oracle's numeric Verify does not.
    const epoch = continued ? submitEpoch : JobsOperator.read().epoch;
    const authorized = () =>
      filled.numeric || permitsSubmit(JobsOperator.read(), epoch);
    if (!authorized() || !current() || blocker(root, filled)) return false;
    await beforeNavigate(action, root, target, filled);
    return current() && authorized() && clickNavigate(action, target);
  }
  function validationError() {
    if (clickingSubmit && !submissionAttempted) {
      clickValidation = true;
      return;
    }
    if (manualSubmit) {
      void chrome.runtime
        .sendMessage({
          type: "jobs:submission-observed",
          url: location.href,
          validationError: true,
        })
        .catch(() => {});
      return;
    }
    if (submissionGuard && submissionAttempted)
      void chrome.runtime
        .sendMessage({
          type: "jobs:submission-validation-error",
          id: submissionGuard,
          url: location.href,
        })
        .catch(() => {});
  }
  document.addEventListener("invalid", validationError, true);
  const manualRoots = new WeakSet();
  function trackManualSubmit(root, text) {
    if (!root || manualRoots.has(root)) return;
    manualRoots.add(root);
    root.addEventListener(
      "click",
      (event) => {
        if (clickingSubmit || pageLifetime.disposed) return;
        const target = event
          .composedPath()
          .find(
            (node) =>
              node instanceof Element &&
              node.matches('button,input[type="submit"],[role="button"]'),
          );
        if (
          !(target instanceof HTMLElement) ||
          !root.contains(target) ||
          !visible(target) ||
          target.matches(':disabled,[aria-disabled="true"]') ||
          !text.test(
            (target instanceof HTMLInputElement
              ? target.value
              : target.textContent
            ).trim(),
          )
        )
          return;
        manualSubmit = true;
        bridge.attempted?.();
        // The worker owns the full observe -> persist transaction. This page
        // must not await a prepare ACK before sending the executed attempt.
        void chrome.runtime
          .sendMessage({
            type: "jobs:submission-observed",
            url: location.href,
          })
          .catch(() => {});
      },
      true,
    );
  }

  window.addEventListener(
    "pagehide",
    () => {
      pageLifetime.dispose();
      bridge.cancel?.();
    },
    { once: true },
  );
  JobsSubmissionGuard = Object.freeze({
    stopUnavailable: stop,
    verify,
    beforeNavigate,
    afterNavigate,
    clickNavigate,
    confirmEmail,
    trackManualSubmit,
    validationError,
    attach: (value) => {
      bridge = value;
    },
  });
}
