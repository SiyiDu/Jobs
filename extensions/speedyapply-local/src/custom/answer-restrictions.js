import { captureFormProse } from "./form-context.js";

export const independentAnswerReason = "independent_answer_required";
export const independentAnswerMessage = "雇主要求本人独立作答，请在官网填写。";

const ai = String.raw`(?:AI\b|artificial intelligence\b|ChatGPT\b|(?:large language models?|LLMs?)\b)`;
const use = String.raw`(?:use|using|rely on|relying on)\s+(?:any\s+|the use of\s+)?(?:generative\s+)?${ai}`;
const prohibitions = new RegExp(
  [
    String.raw`\b(?:do not|don't|must not|may not|should not|cannot|can't|refrain from|(?:are|is) not (?:allowed|permitted) to)\s+${use}`,
    String.raw`\b(?:use of\s+)?${ai}(?:[- ](?:generated|assisted|tools?|assistants?|assistance|answers?|content|use)){0,4}\s+(?:is|are)\s+(?:strictly\s+)?(?:forbidden|prohibited|(?:not|never) (?:allowed|permitted))\b`,
    String.raw`\b(?:complete|fill out|prepare|write|answer|submit)\s+[^.!?;]{0,65}?\s+without\s+(?:(?:the\s+)?(?:use|help|assistance)\s+of\s+)?(?:generative\s+)?${ai}`,
    String.raw`\b(?:I|you)\s+(?:certify|confirm|attest|declare|agree|affirm|acknowledge)\b[^.!?;]{0,55}?\b(?:did not|have not|will not)\s+${use}`,
    String.raw`\bno\s+(?:generative\s+)?${ai}(?:[- ](?:generated|assisted)\s+(?:answers?|responses?|content)|\s+(?:tools?|assistants?|assistance|use))\b`,
  ].join("|"),
  "i",
);
const applicationScope =
  /\b(?:(?:this|your|the) (?:job )?application|application (?:process|form|answers?|questions?|materials?|responses?))\b/i;
const otherStage =
  /\b(?:interviews?|interviewing|onsite|(?:coding|technical|take[- ]home) (?:tests?|assessments?|assignments?))\b/i;
const answerScope = /\b(?:this|your) (?:answer|response|question)\b/i;

function restrictions(text) {
  return text
    .replace(/\bA\.I\./gi, "AI")
    .replace(/’/g, "'")
    .split(/\n+|[.!?;](?=\s|$)|\b(?:but|however)\b/i)
    .map((clause) => clause.replace(/\s+/g, " ").trim())
    .flatMap((clause) => {
      const match = prohibitions.exec(clause);
      if (!match) return [];
      const before = clause.slice(0, match.index),
        after = clause.slice(match.index);
      // An employer describing its own screening practice is not instructing applicants.
      if (
        /\b(?:we|our (?:team|recruiters?|reviewers?))\s*$/i.test(before) &&
        /^(?:do not|don't|will not)\b/i.test(after)
      )
        return [];
      return [{ before, after }];
    });
}

function scopedBeforeOtherStage(scope, { before, after }) {
  const context = scope.test(after) || otherStage.test(after) ? after : before;
  const current = scope.exec(context),
    later = otherStage.exec(context);
  return !!current && (!later || current.index < later.index);
}

function coversApplication(restriction) {
  const answer = answerScope.exec(restriction.after),
    application = applicationScope.exec(restriction.after);
  return (
    (!answer || (application && application.index < answer.index)) &&
    scopedBeforeOtherStage(applicationScope, restriction)
  );
}

export function independentQuestion(row) {
  return restrictions(
    [row?.public.question || "", row?.description || ""].join("\n"),
  ).some(
    (restriction) =>
      !otherStage.test(restriction.before + restriction.after) ||
      scopedBeforeOtherStage(answerScope, restriction),
  );
}

// A single content snapshot per form, invalidated when its visible prose changes.
// Input values and the browser operator's own answers are never inspected here.
const pages = new WeakMap();
export function independentApplication(root, reader) {
  const scope = root.body || root;
  let page = pages.get(scope);
  if (!page) {
    page = { dirty: true, restricted: false, observer: null };
    page.observer = new scope.ownerDocument.defaultView.MutationObserver(() => {
      page.dirty = true;
    });
    page.observer.observe(scope, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-hidden", "inert", "class", "style"],
    });
    pages.set(scope, page);
  }
  if (page.observer.takeRecords().length || page.dirty) {
    page.restricted = restrictions(captureFormProse(root, reader).text).some(
      coversApplication,
    );
    page.dirty = false;
  }
  return page.restricted;
}
