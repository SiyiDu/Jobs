import test from "node:test";
import assert from "node:assert/strict";
import {
  bindAnswerEvidence,
  matchesAnswerRequest,
} from "../src/custom/answer-proof.js";

import { answerNeedsReview } from "../src/custom/automatic-field-policy.js";
const field = {
  fieldId: "f",
  question: "Example question",
  type: "radio",
  required: true,
  description: "",
  options: [
    { value: "n", label: "No" },
    { value: "y", label: "Yes" },
  ],
};
const bound = { id: "p", lastSync: "v" };
const row = {
  fieldId: "f",
  kind: "answer",
  value: "n",
  binding: { profileId: "p", profileVersion: "v", field },
};
test("only stale request data blocks an answer; no semantic proof or source is required", () => {
  const answer = bindAnswerEvidence(row, field, bound);
  assert(matchesAnswerRequest(answer, field));
  assert(!answerNeedsReview(answer, {}, { confirm: true }, field));
  for (const patch of [
    { profileId: "other" },
    { profileVersion: "old" },
    { field: { ...field, required: false } },
  ])
    assert(
      !matchesAnswerRequest(
        bindAnswerEvidence(
          { ...row, binding: { ...row.binding, ...patch } },
          field,
          bound,
        ),
        field,
      ),
    );
  assert(!matchesAnswerRequest({ ...answer, value: "y" }, field));
  assert(
    !matchesAnswerRequest(answer, {
      ...field,
      options: [...field.options].reverse(),
    }),
  );
  assert(
    !matchesAnswerRequest(
      bindAnswerEvidence(
        { ...row, binding: null, requestBinding: answer.requestBinding },
        field,
        bound,
      ),
      field,
    ),
  );
});
