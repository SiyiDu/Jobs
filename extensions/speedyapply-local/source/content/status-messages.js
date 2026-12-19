import { JobsPageSession } from "../../src/custom/control-content.js";
import { JobsControlFields } from "../../src/custom/control-fields.js";
import { fillEmailVerification } from "../../src/custom/email-verification.js";
import { JobsReviewPresenter } from "../../src/custom/review-presenter.js";
import { statusText } from "../../src/custom/status-catalog.js";
export function statusMessages(
  panel,
  { id, verification, fillable, perform, canRetrySignIn, relocated, present },
) {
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
        // Retry only the status delivery, never a submission or receipt write.
        const reply = await chrome.runtime
          .sendMessage(message)
          .catch(() => null);
        if (
          (!reply || reply.error) &&
          extra.receiptSaved === true &&
          panel.active &&
          panel.last?.extra === extra &&
          location.href === documentUrl
        )
          await chrome.runtime.sendMessage(message);
      })
      .catch(() => {});
    return panel.transport;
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
    if (message.action === "fill-verification") {
      if (panel.writingVerification || !JobsControlFields?.writeText) {
        reply({ error: "当前无法填写验证码，请在网页操作。" });
        return;
      }
      panel.writingVerification = true;
      fillEmailVerification(
        document,
        message.verificationId,
        message.code,
        JobsControlFields.writeText,
        () =>
          panel.active &&
          location.href === message.documentUrl &&
          !!verification(),
      ).then(
        (result) => {
          panel.writingVerification = false;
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

  return { publish, listener };
}
