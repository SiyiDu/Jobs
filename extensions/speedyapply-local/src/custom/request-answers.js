const unanswered = (fieldId, interruptionReason) => ({
  fieldId,
  kind: "unknown",
  value: null,
  source: "unknown",
  interruptionReason,
});

export async function requestAnswerBatch(
  message,
  recordUsage = (_usage) => {},
) {
  const started = performance.now();
  let usage, timing;
  try {
    const reply = await chrome.runtime.sendMessage(message);
    if (!reply) throw Error("回答请求连接中断，请重试");
    usage = reply?.data?.answerUsage || reply?.answerUsage;
    timing = reply?.data?.answerTimings || reply?.answerTimings;
    if (reply?.error)
      throw Object.assign(Error(reply.error), {
        answerFailure: reply.answerFailure || "ai_unavailable",
      });
    const answers = reply?.data?.answers,
      missing = new Map(message.fields.map((field) => [field.fieldId, field]));
    // A reply must identify one requested field exactly once. Only omitted
    // optional fields may be absent from an otherwise usable batch.
    if (
      !Array.isArray(answers) ||
      missing.size !== message.fields.length ||
      answers.some((answer) => !missing.delete(answer?.fieldId)) ||
      [...missing.values()].some((field) => field.required !== false)
    )
      throw Object.assign(Error("回答结果和本页问题不匹配，请重试"), {
        answerFailure: "answer_invalid",
      });
    return missing.size
      ? answers.concat(
          [...missing.keys()].map((id) => unanswered(id, "answer_missing")),
        )
      : answers;
  } catch (error) {
    if (
      error.answerFailure === "context_changed" ||
      message.fields.some((field) => field.required)
    )
      throw Object.assign(error, {
        answerFailure: error.answerFailure || "transport",
      });
    // A failed provider cannot turn an optional question into a blocking step.
    // Required requests retain the explicit retry path on the page.
    return message.fields.map((field) =>
      unanswered(field.fieldId, "control_failure"),
    );
  } finally {
    // Observability must never change an answer or hide the original error.
    // Missing counters (transport failure/older service) are unknown, not zero.
    try {
      recordUsage({
        ...(usage || { unavailable: true }),
        timing: {
          ...timing,
          requestMs: Math.max(0, Math.round(performance.now() - started)),
        },
      });
    } catch {}
  }
}
