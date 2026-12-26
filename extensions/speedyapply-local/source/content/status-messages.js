import { JobsPageSession } from "../../src/custom/control-content.js";
import { JobsControlFields } from "../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../src/custom/dom-wait.js";
import { fillEmailVerification } from "../../src/custom/email-verification.js";
import { JobsReviewPresenter } from "../../src/custom/review-presenter.js";
import { statusText } from "../../src/custom/status-catalog.js";
import { sendPageStatus } from "../../src/custom/panel-publication.js";
import { JobsPlatformConfig } from "../../src/custom/platform-config.js";
import { JobsSubmissionGuard } from "../../src/custom/submission-guard.js";
import { JobsAIReview } from "../../src/custom/ai-review.js";
import { jobsStepControl } from "./shared/step-control.js";

async function confirmCode(challenge, code, live) {
  const { oracle, greenhouse } = JobsPlatformConfig.structure;
  const root = challenge.group.closest(
    challenge.numeric ? oracle.root : greenhouse.root,
  );
  const scope = challenge.group.closest("form") || root;
  if (!root || !root.contains(scope)) return false;
  const button = () =>
    jobsStepControl(
      challenge.numeric ? oracle.verify : greenhouse.submit,
      scope,
      true,
    );
  // Some forms enable their button only after processing the last input.
  // Resolve on that mutation, never retry a click.
  if (!button())
    await JobsDOMWait.until(() => !live() || button(), {
      root: scope,
      timeout: 1200,
    });
  const target = button();
  const current = () =>
    live() &&
    root.contains(scope) &&
    !JobsAIReview?.pending() &&
    !scope.querySelector(":invalid") &&
    button() === target &&
    challenge.fields.every((node, i) => node.value === code[i]);
  return (
    !!target &&
    JobsSubmissionGuard.confirmEmail(challenge, root, target, current)
  );
}
export function statusMessages(
  panel,
  { id, verification, fillable, perform, canRetrySignIn, relocated, present },
) {
  // One round belongs to one live challenge. Reannouncements (including
  // worker restarts) keep it. A replacement form or resend invalidates it.
  let round,
    resentAt = 0;
  const currentRound = (message) => {
    if (
      !round ||
      round.since !== message.mailSince ||
      round.url !== location.href ||
      message.documentUrl !== location.href
    )
      return false;
    return (
      panel.run === "started" &&
      (round.field
        ? verification()?.id === round.field
        : panel.last?.extra.phase === "account-verification")
    );
  };
  const resend = (event) => {
    if (!event.isTrusted || !round) return;
    const button = event.target.closest?.('button,a,[role="button"]');
    if (!button) return;
    if (
      !/\bresend\b|send (?:it )?again|(?:send|request|get) (?:a )?(?:new code|verification email)|重新发送/i.test(
        button.getAttribute("aria-label") || button.textContent,
      )
    ) {
      if (
        !round.field ||
        button
          .closest("form,#main,#application-form")
          ?.contains(verification()?.group)
      )
        round.takenOver = true;
      return;
    }
    resentAt = Math.max(Date.now(), round.since + 1);
    round = null;
    void relocated();
  };
  const takeOver = (event) => {
    if (
      !event.isTrusted ||
      !round?.field ||
      !verification()?.fields.includes(event.target)
    )
      return;
    round.manual = true;
    round.stage = "";
    void relocated();
  };
  document.addEventListener("click", resend, true);
  document.addEventListener("input", takeOver, true);
  const dispose = () => {
    document.removeEventListener("click", resend, true);
    document.removeEventListener("input", takeOver, true);
  };
  const publish = (text, extra = {}) => {
    panel.last = { text, extra };
    const challenge = verification();
    if (challenge) {
      text = challenge.length
        ? statusText("email-verification")
        : "在网页填邮箱验证码";
      extra = {
        ...extra,
        phase: "email-verification",
        canFill: false,
        ...(challenge.length
          ? {
              verification: {
                id: challenge.id,
                length: challenge.length,
                ...(challenge.numeric ? { numeric: true } : {}),
              },
            }
          : {}),
      };
    }
    const documentUrl = location.href;
    if (
      panel.run === "started" &&
      (challenge?.length || extra.phase === "account-verification")
    ) {
      if (
        !round ||
        round.field !== challenge?.id ||
        round.url !== documentUrl
      ) {
        round = {
          field: challenge?.id,
          url: documentUrl,
          since: Math.max(Date.now(), resentAt),
          stage: "",
          manual: challenge?.fields.some((node) => node.value),
        };
      }
      if (!round.manual) {
        extra = {
          ...extra,
          mailSince: round.since,
          mailResentAt: resentAt,
          mailStage: round.stage,
        };
        if (round.stage) text = statusText(round.stage);
      }
    } else round = null;
    JobsReviewPresenter?.status?.(
      {
        id,
        text,
        canFill: fillable(),
        run: panel.run,
        ...extra,
      },
      perform,
    );
    panel.transport = panel.transport
      .catch(() => {})
      .then(async () => {
        if (!panel.active) return;
        // A slow worker needs only the latest progress snapshot. Never drop
        // a decision, verification request, stop or receipt.
        if (
          extra.phase === "in-progress" &&
          extra.sections &&
          panel.last?.extra !== extra
        )
          return;
        const message = {
          type: "jobs:panel-status",
          id,
          text,
          documentUrl,
          canFill: fillable(),
          canRetrySignIn: canRetrySignIn(),
          run: panel.run,
          ...extra,
        };
        await sendPageStatus(
          message,
          () => panel.active && panel.last?.extra === extra,
        );
      })
      .catch(() => {});
    return panel.transport;
  };
  const watchResult = async (active) => {
    const pending = () =>
      panel.active && active === round && active.stage === "mail-pressed";
    const fields = verification()?.fields;
    if (!fields) return;
    await JobsDOMWait.until(
      () =>
        !pending() ||
        fields.some(
          (node) =>
            !node.isConnected ||
            !node.value ||
            node.matches(':invalid,[aria-invalid="true"]'),
        ),
      { signal: panel.signal, timeout: 30000 },
    );
    if (pending()) {
      active.stage = "mail-check";
      await relocated();
    }
  };
  const progress = async (message) => {
    const active = round;
    const next = message.stage;
    const confirm = active.confirm;
    active.confirm = null;
    if (next === "mail-filled" && active.stage !== "mail-filling") return;
    if (next === "mail-opened" && active.stage !== "mail-opening") return;
    active.stage = next;
    if (message.advance && next === "mail-filled" && confirm) {
      if (await confirm().catch(() => false)) {
        active.stage = "mail-pressed";
        void watchResult(active);
      }
    }
    if (active !== round || !panel.active) return;
    await relocated();
    if (
      message.advance &&
      next === "mail-opened" &&
      active === round &&
      !active.takenOver &&
      panel.active &&
      currentRound(message)
    )
      panel.onMailOpened?.();
  };
  const listener = (message, sender, reply) => {
    if (
      message?.type === "jobs:status-refresh" &&
      panel.active &&
      sender.id === chrome.runtime.id &&
      !sender.tab
    ) {
      Promise.resolve(relocated()).then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message?.type !== "jobs:status-command") return;
    if (
      !panel.active ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      message.id !== id
    ) {
      reply({ error: "岗位提示已过期" });
      return;
    }
    if (["draft", "refill"].includes(message.action)) {
      perform(message.action).then(reply, (error) =>
        reply({ error: error.message }),
      );
      return true;
    }
    if (["start", "pause", "resume"].includes(message.action)) {
      if (!panel.onRun || panel.available) {
        reply({ error: "当前操作不可用" });
        return;
      }
      panel.onRun(message.action).then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message.action?.startsWith("sign-in:")) {
      const method = message.action.slice("sign-in:".length);
      if (
        panel.run !== "started" ||
        verification() ||
        !panel.signInChoice?.select(method)
      )
        reply({ error: "登录选项已变化，请在网页确认。" });
      else reply({ ok: true });
      return;
    }
    if (message.action === "retry-sign-in") {
      if (!canRetrySignIn() || !panel.onSignInRetry) {
        reply({ error: "当前页面不能重新尝试登录" });
        return;
      }
      panel.onSignInRetry().then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message.action === "locate") {
      reply(
        JobsPageSession?.locate(message.fieldId) || {
          error: "当前没有可定位的表单。",
        },
      );
      return;
    }
    if (message.action === "mail-progress") {
      if (!round || round.manual || !currentRound(message)) {
        reply({ error: "验证页面已变化" });
        return;
      }
      progress(message).then(
        () => reply({ ok: true }),
        () => reply({ error: "页面已关闭" }),
      );
      return true;
    }
    if (message.action === "fill-verification") {
      if (panel.writingVerification || !JobsControlFields?.writeText) {
        reply({ error: "当前无法填写验证码，请在网页操作。" });
        return;
      }
      const automatic = message.mailSince !== undefined;
      const live = () =>
        round &&
        !round.manual &&
        currentRound(message) &&
        round.stage === "mail-filling";
      if (
        automatic &&
        (!live() || verification()?.fields.some((field) => field.value))
      ) {
        reply({ error: "请在网页检查验证码" });
        return;
      }
      if (
        !automatic &&
        round &&
        verification()?.id === message.verificationId &&
        location.href === message.documentUrl
      ) {
        round.manual = true;
        round.stage = "";
        void relocated();
      }
      panel.writingVerification = true;
      fillEmailVerification(
        document,
        message.verificationId,
        message.code,
        JobsControlFields.writeText,
        () =>
          panel.active &&
          (!automatic || live()) &&
          location.href === message.documentUrl &&
          !!verification(),
      ).then(
        (result) => {
          panel.writingVerification = false;
          if (automatic && result.ok && live()) {
            const active = round;
            // Only this automatic write can continue, after the worker has
            // checked the tab, Profile and settings again. Never persist the code.
            active.confirm = () =>
              confirmCode(
                verification(),
                message.code,
                () =>
                  panel.active &&
                  active === round &&
                  !active.manual &&
                  !active.takenOver &&
                  currentRound(message) &&
                  verification()?.length === message.code.length,
              );
          }
          reply(result);
        },
        () => {
          panel.writingVerification = false;
          reply({ error: "网页未保留完整验证码，请在网页检查。" });
        },
      );
      return true;
    }
    if (!panel.available) {
      reply({ error: "当前操作不可用" });
      return;
    }
    if (message.action === "dismiss") {
      panel.available.onDismiss();
      panel.available = null;
      present("idle");
      reply({ ok: true });
    } else reply({ error: "当前操作不可用" });
  };

  return { publish, listener, dispose };
}
