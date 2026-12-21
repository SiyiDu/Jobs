import { explicitReply } from "./fixture-provider.mjs";
import { withQuestionTypes } from "./question-types.mjs";
const transports = new WeakMap();
// Old component fixtures now exercise the sole runtime answer stage. Only the
// Profile/provider transport is replaced; resolution and writing are real.
export function runAnswerStage(w, options) {
  w.chrome ||= {};
  w.chrome.runtime ||= {};
  w.initializeReviewPresenter();
  w.initializeAiReview();
  const current = w.chrome?.runtime?.sendMessage;
  const installed = transports.get(w);
  const old =
    installed && installed.wrapped === current ? installed.previous : current;
  w.chrome.runtime.sendMessage = withQuestionTypes(async (message) =>
    message.type === "jobs:tab-profile"
      ? { data: { id: "fixture", profile: options.profile } }
      : old
        ? old(message)
        : {
            data: {
              answers: (message.fields || []).map((field) =>
                explicitReply(
                  w.JobsProfileAnswers,
                  field,
                  options.profile,
                  options.replies || [],
                  [...message.fields, ...message.formDocument.fields],
                ),
              ),
            },
          },
  );
  transports.set(w, { previous: old, wrapped: w.chrome.runtime.sendMessage });
  const root =
    options.root.nodeType === 9
      ? options.root.querySelector("form") || options.root.body
      : options.root;
  return w.JobsAutomatic.advance({
    ...options,
    root,
    action: "fill",
    retry: true,
  });
}
