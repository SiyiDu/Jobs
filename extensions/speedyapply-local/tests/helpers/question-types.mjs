import fs from "node:fs";
import { hasAdditionalDescription } from "../../src/custom/profile-question-types.js";

// The answer service's question-type judgment as the fixtures see it: a fixed
// table from the question wordings the fixtures use to the type the service
// names (question-types.json). A wording missing from the table, or a field
// with added instructions, gets no type, as an unsure judgment would.
// Like the service's judgment, the table ignores case, spacing and a
// required-field marker.
const key = (question) =>
  String(question ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s*✱]+$/g, "")
    .replace(/\s*\((?:optional|required)\)([?:.]?)$/, "$1");
const table = Object.fromEntries(
  Object.entries(
    JSON.parse(
      fs.readFileSync(
        new URL("../fixtures/question-types.json", import.meta.url),
      ),
    ),
  ).map(([question, type]) => [key(question), type]),
);

export function judgedType(field) {
  if (
    hasAdditionalDescription(field.question, {
      description: field.description,
      options: field.options,
    })
  )
    return null;
  return table[key(field.question)] ?? null;
}

// The worker's reply to a jobs:question-types message.
export function questionTypeReply(message) {
  return {
    data: {
      types: Object.fromEntries(
        message.fields.map((field) => {
          const type = judgedType(field);
          return [field.fieldId, { type, confidence: type ? 0.97 : 0.5 }];
        }),
      ),
    },
  };
}

// A fixture transport that answers question types and passes every other
// message to the fixture's own handler.
export const withQuestionTypes =
  (send) =>
  async (message, ...rest) =>
    message?.type === "jobs:question-types"
      ? questionTypeReply(message)
      : send(message, ...rest);

// An extension runtime for fixtures whose only message is this judgment.
export const questionTypeRuntime = () => ({
  runtime: { sendMessage: withQuestionTypes(async () => ({})) },
});

// A corpus replay generator that answers question-type requests the same way
// and passes answer requests to the fixture's own generator.
export const withGeneratedTypes = (generate) => async (request) =>
  request?.questionTypes
    ? questionTypeReply({ fields: request.questionTypes }).data
    : generate(request);

// Form runs also talk to the worker about checklist state and review recovery.
// A new synthetic application has neither saved drafts nor a recovered review.
export function installFormTransport(w) {
  const send = withQuestionTypes(w.chrome.runtime.sendMessage);
  w.chrome.runtime.sendMessage = async (message, ...args) => {
    if (message.type === "jobs:drafts")
      return { data: { revision: 0, approved: -1, items: [] } };
    if (
      message.type === "jobs:review-recovery" ||
      message.type === "jobs:corpus-page"
    )
      return {};
    return send(message, ...args);
  };
}
