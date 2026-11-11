import { judgedType } from "./question-types.mjs";
// Keep older fixture signatures. The question type is the one the answer
// service names for this wording (the fixture table), as in the run.
export function typedAnswer(api, question, profile, context = {}) {
  const questionType = judgedType({
    question,
    description: context.description,
    options: context.options,
  });
  return api.resolve(question, profile, {
    ...context,
    ...(questionType ? { questionType } : {}),
  });
}

export function typedResults(api, fields, profile, context = {}) {
  return fields.flatMap((field, index) => {
    const value = typedAnswer(api, field.question, profile, {
      ...context,
      ...field,
    });
    const answer = api.select(value, field.options);
    return answer
      ? [
          {
            index,
            answer,
            source: value.source || "profile",
            profileAnswer: value,
          },
        ]
      : [];
  });
}
