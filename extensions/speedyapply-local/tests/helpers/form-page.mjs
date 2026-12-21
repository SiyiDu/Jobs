import { observeFormControls } from "../../src/custom/control-fields.js";
import { observeControls } from "../../src/custom/control-observations.js";
import { JobsDiagnostics } from "../../src/custom/diagnostics.js";

// Real diagnostics, when started by the scenario, takes over this observer.
export function observeFixtureForm() {
  observeFormControls(document, globalThis.recordedChoices);
  observeControls({
    note: (...args) => JobsDiagnostics?.note?.(...args),
    trace: (...args) => JobsDiagnostics?.trace?.(...args),
  });
}

// APIs exercised directly by the form fixtures. Dependencies are resolved
// through production imports, including the complete control registry.
export { JobsControlFields } from "../../src/custom/control-fields.js";
export { JobsDOMWait } from "../../src/custom/dom-wait.js";
export { JobsPlatformConfig } from "../../src/custom/platform-config.js";
export { JobsProfileAnswers } from "../../src/custom/profile-answers.js";
export { JobsAnswerResolver } from "../../src/custom/answer-resolver.js";
export { JobsFormPipeline } from "../../src/custom/form-pipeline.js";
export { JobsAutomatic } from "../../src/custom/automatic-fill.js";
export { JobsOperationContext } from "../../src/custom/operation-context.js";
export { JobsPageActions } from "../../src/custom/page-actions.js";
export { JobsOperator } from "../../src/custom/operator-state.js";
export {
  JobsAIReview,
  initializeAiReview,
} from "../../src/custom/ai-review.js";
export { JobsAnswerMemory } from "../../src/custom/answer-memory.js";
export {
  JobsReviewPresenter,
  initializeReviewPresenter,
} from "../../src/custom/review-presenter.js";
export { pageFacts, pageSessionState } from "../../src/custom/page-state.js";
export { pageLifetime } from "../../src/custom/page-lifetime.js";

export {
  answered,
  ledgerFor,
  fieldDecision,
} from "../../src/custom/field-ledger.js";
