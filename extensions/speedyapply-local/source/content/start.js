import { observeFormControls } from "../../src/custom/control-fields.js";
import { initializeSubmissionGuard } from "../../src/custom/submission-guard.js";
import { initializeAutoClose } from "../../src/custom/auto-close.js";
import { initializeJobAvailability } from "../../src/custom/job-availability.js";
import { initializeAppliedStatus } from "../../src/custom/applied-status.js";
import { initializeDiagnostics } from "../../src/custom/diagnostics.js";
import { initializeControlContent } from "../../src/custom/control-content.js";
import { initializeReviewPresenter } from "../../src/custom/review-presenter.js";
import { initializeAiReview } from "../../src/custom/ai-review.js";
import { watchPage } from "./shell.js";
import { connectOperator } from "../../src/custom/operator-state.js";

export function initializePage() {
  void connectOperator();
  initializeSubmissionGuard();
  initializeJobAvailability();
  initializeDiagnostics();
  observeFormControls(document);
  initializeControlContent();
  initializeReviewPresenter();
  initializeAiReview();
  initializeAutoClose();
  initializeAppliedStatus();
  watchPage();
}
