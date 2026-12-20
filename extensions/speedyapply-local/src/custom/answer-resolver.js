import { JobsDiagnostics } from "./diagnostics.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsControlFields } from "./control-fields.js";
import { sameValue } from "./stable-value.js";
export var JobsAnswerResolver;
let initialized = false;
export function initializeAnswerResolver() {
  if (initialized) return;
  initialized = true;
  const noAnswer = (reason, status = "unmatched") => ({
    status,
    answer: null,
    source: "none",
    field: null,
    reason,
  });
  // Adapters, canonical labels and supported questions share one Profile resolver.
  // Only missing facts, unsupported claims and unmatched options need the server.
  function decide(question, profile, context = {}) {
    if (question.descriptionIncomplete)
      return noAnswer("field_description_incomplete");
    if (question.conditional?.active === false)
      return noAnswer("conditional_not_applicable", "omit");
    const personal = JobsProfileAnswers;
    const value = personal.resolve(question.question, profile, context);
    // A short caption such as "Email Address" can belong to a reference
    // or a history record. Let the full record context answer it.
    if (
      value?.personal &&
      /\b(?:education|academic|employment|experience|work history|references?)\b/i.test(
        question.section || "",
      )
    )
      return noAnswer("record_context_required");
    if (!value) return noAnswer("server_decision_required");
    if (
      question.required === false &&
      ((value.profileOnly && value.answer === "") ||
        (value.kind === "boolean" &&
          value.answer === "No" &&
          ["checkbox", "custom-checkbox"].includes(context.inputType)))
    )
      return {
        status: "omit",
        answer: "",
        source: "profile",
        field: value.field,
        reason: value.reason,
        profileAnswer: value,
      };
    let answer = personal.select(value, question.options);
    if (answer && !question.options?.length) {
      if (context.inputType === "month")
        answer =
          value.aliases?.find((alias) => /^\d{4}-\d{2}$/.test(alias)) || answer;
      else if (context.inputType === "number" && value.kind === "month")
        answer =
          value.aliases?.find((alias) => /^\d{1,2}$/.test(alias)) || answer;
    }
    return {
      status: answer ? "answered" : "unmatched",
      answer: answer || null,
      source: value.fillingDefault ? "default" : value.source || "profile",
      field: value.field || null,
      reason:
        value.currentOnly && value.reason !== "profile"
          ? value.reason
          : answer
            ? "profile"
            : "server_decision_required",
      profileAnswer: value,
    };
  }
  // Which supported question each field asks, named by the answer service
  // for the fields an exact label did not place: one type, or the types an
  // unsure judgment is torn between. A field it names none for, or a failed
  // request, goes on to the answer service like any other.
  /** @param {Array<{index:number, question:any}>} asked @returns {Promise<Map<number,Array<{type:string,factChoice?:any,parameters?:any}>>>} */
  async function questionTypes(asked) {
    const types = new Map();
    for (let start = 0; start < asked.length; start += 100) {
      const batch = asked.slice(start, start + 100);
      try {
        const reply = await chrome.runtime.sendMessage({
          type: "jobs:question-types",
          fields: batch.map(({ index, question }) => ({
            fieldId: String(index),
            question: String(question.question).slice(0, 2000),
            description: String(question.description || "").slice(0, 4000),
            section: String(question.section || "").slice(0, 300),
            type: question.inputType || question.type || "text",
            options: (question.options || [])
              .map((option) =>
                typeof option === "string" ? option : option?.label,
              )
              .filter(Boolean)
              .slice(0, 255)
              .map((label) => String(label).slice(0, 500)),
          })),
        });
        if (reply?.error) throw Error(reply.error);
        for (const { index } of batch) {
          const named = reply?.data?.types?.[String(index)];
          if (typeof named?.type === "string") types.set(index, [named]);
          else if (
            named?.parameters !== null &&
            Array.isArray(named?.candidates) &&
            named.candidates.length > 1 &&
            named.candidates.every((type) => typeof type === "string")
          )
            types.set(
              index,
              named.candidates.map((type) => ({ type })),
            );
        }
      } catch (error) {
        JobsDiagnostics?.note?.(
          "auto_question_types_failed",
          null,
          String(error?.message || error).slice(0, 120),
        );
      }
    }
    return types;
  }
  /** @param {Array<any>} questions @param {object} profile @param {{onDecision?:(decision:any)=>void,onPending?:(request:Promise<unknown>)=>Promise<void>,root?:Document|Element|ShadowRoot}} [options] */
  async function resolve(
    questions,
    profile,
    { onDecision, onPending, root } = {},
  ) {
    questions =
      JobsControlFields?.describeQuestions?.(questions, { root }) || questions;
    const country = JobsProfileAnswers.scope(questions);
    const contextOf = (question, questionType) => ({
      ...question,
      country: question.country || country,
      inputType: question.inputType || question.type,
      ...(questionType ? { questionType } : {}),
    });
    /** @type {any[]} */
    const decisions = questions.map((question, index) => ({
      index,
      ...decide(question, profile, contextOf(question)),
    }));
    // Preserve the original field indexes when recording each batch before
    // its writes. The writer snapshots this decision when the control changes.
    function report(batch) {
      if (!batch.length) return;
      const fields = [],
        answers = [];
      for (const decision of batch) {
        fields[decision.index] = questions[decision.index];
        if (decision.profileAnswer?.answer)
          decision.optionSpec = JobsProfileAnswers.answerSpec(
            decision.profileAnswer,
          );
        if (decision.status === "answered") {
          answers.push(decision);
        }
        onDecision?.(decision);
      }
      JobsDiagnostics?.answers?.(fields, answers, batch);
    }
    // One snapshot and index space. The writer drains local decisions while
    // types are in flight; callers without a writer keep page order.
    const asked = [],
      local = [];
    for (const decision of decisions) {
      const { index } = decision,
        question = questions[index];
      if (
        decision.reason === "server_decision_required" &&
        !decision.profileAnswer &&
        !question.questionType &&
        String(question.question || "").length <= 2000 &&
        String(question.description || "").length <= 4000 &&
        String(question.section || "").length <= 300 &&
        !question.options?.some((label) => String(label).length > 500) &&
        String(question.question || "").trim()
      )
        asked.push({ index, question });
      else local.push(decision);
    }
    const split = asked.length && onPending;
    if (split) report(local);
    const pending = questionTypes(asked);
    if (split) await onPending(pending);
    for (const [index, kinds] of await pending) {
      const tried = kinds.map(({ type, factChoice, parameters }) => ({
        index,
        questionType: type,
        ...decide(questions[index], profile, {
          ...contextOf(questions[index], type),
          factChoice,
          parameters,
        }),
      }));
      // Types the service is torn between count as one when each gives this
      // person the same answer from these options; otherwise the field goes
      // on to the answer service.
      if (
        tried.length === 1 ||
        tried.every(
          (decision) =>
            decision.status === "answered" &&
            sameValue(decision.answer, tried[0].answer),
        )
      )
        decisions[index] = tried[0];
    }
    report(split ? asked.map(({ index }) => decisions[index]) : decisions);
    return decisions.filter((decision) => decision.status === "answered");
  }
  JobsAnswerResolver = Object.freeze({ resolve, decide });
}
