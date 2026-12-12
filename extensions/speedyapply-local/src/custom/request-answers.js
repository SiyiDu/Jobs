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
      ids = new Set(message.fields.map((field) => field.fieldId));
    if (
      !Array.isArray(answers) ||
      answers.length !== ids.size ||
      new Set(answers.map((answer) => answer.fieldId)).size !== ids.size ||
      answers.some((answer) => !ids.has(answer.fieldId))
    )
      throw Object.assign(Error("回答结果和本页问题不匹配，请重试"), {
        answerFailure: "answer_invalid",
      });
    return answers;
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
    return message.fields.map((field) => ({
      fieldId: field.fieldId,
      kind: "unknown",
      value: null,
      source: "unknown",
      interruptionReason: "control_failure",
    }));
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
