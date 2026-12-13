import { JobsDiagnostics } from "./diagnostics.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsControlFields } from "./control-fields.js";
import { sameValue } from "./stable-value.js";
export var JobsAnswerResolver;
let initialized = false;
export function initializeAnswerResolver() {
  if (initialized) return;
  initialized = true;
  // Adapters, canonical labels and supported questions share one Profile resolver.
  // Only missing facts, unsupported claims and unmatched options need the server.
  function decide(question, profile, context = {}) {
    if (question.descriptionIncomplete)
      return {
        status: "unmatched",
        answer: null,
        source: "none",
        field: null,
        reason: "field_description_incomplete",
      };
    if (question.conditional?.active === false)
      return {
        status: "omit",
        answer: null,
        source: "none",
        field: null,
        reason: "conditional_not_applicable",
      };
    const personal = JobsProfileAnswers;
    const value = personal.resolve(question.question, profile, context);
    // A short caption in a history editor describes that record, not the
    // applicant's home/contact identity. Let the full record context answer it.
    if (
      value?.personal &&
      /\b(?:education|academic|employment|experience|work history)\b/i.test(
        question.section || "",
      )
    )
      return {
        status: "unmatched",
        answer: null,
        source: "none",
        field: null,
        reason: "record_context_required",
      };
    if (!value)
      return {
        status: "unmatched",
        answer: null,
        source: "none",
        field: null,
        reason: "server_decision_required",
      };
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
      reason: answer ? "profile" : "server_decision_required",
      profileAnswer: value,
    };
  }
  // Which supported question each field asks, named by the answer service
  // for the fields an exact label did not place: one type, or the types an
  // unsure judgment is torn between. A field it names none for, or a failed
  // request, goes on to the answer service like any other.
  /** @param {Array<{index:number, question:any}>} asked @returns {Promise<Map<number,Array<{type:string,factChoice?:any}>>>} */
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
  /** @param {Array<any>} questions @param {object} profile @param {{onDecision?:(decision:any)=>void,root?:Document|Element|ShadowRoot}} [options] */
  async function resolve(questions, profile, { onDecision, root } = {}) {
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
    // Only a field no exact label or reader placed is named by the service.
    const asked = decisions
      .filter(
        (decision) =>
          decision.reason === "server_decision_required" &&
          !decision.profileAnswer &&
          String(questions[decision.index].question || "").trim(),
      )
      .map(({ index }) => ({ index, question: questions[index] }));
    const types = await questionTypes(asked);
    for (const [index, kinds] of types) {
      const tried = kinds.map(({ type, factChoice }) => ({
        index,
        questionType: type,
        ...decide(questions[index], profile, {
          ...contextOf(questions[index], type),
          factChoice,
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
    for (const decision of decisions) {
      if (decision.status === "answered")
        decision.optionSpec = JobsProfileAnswers.answerSpec(
          decision.profileAnswer,
        );
      onDecision?.(decision);
    }
    const results = decisions.filter(
      (decision) => decision.status === "answered",
    );
    JobsDiagnostics?.answers?.(questions, results, decisions);
    return results;
  }
  JobsAnswerResolver = Object.freeze({ resolve, decide });
}
