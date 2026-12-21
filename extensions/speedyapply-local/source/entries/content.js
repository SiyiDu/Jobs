import { observeFormControls } from "../../src/custom/control-fields.js";
import { initializeSubmissionGuard } from "../../src/custom/submission-guard.js";
import { initializeAutoClose } from "../../src/custom/auto-close.js";
import { initializeJobAvailability } from "../../src/custom/job-availability.js";
import { initializeAppliedStatus } from "../../src/custom/applied-status.js";
import { initializeDiagnostics } from "../../src/custom/diagnostics.js";
import { initializeControlContent } from "../../src/custom/control-content.js";
import { initializeReviewPresenter } from "../../src/custom/review-presenter.js";
import { initializeAiReview } from "../../src/custom/ai-review.js";
import { watchPage } from "../content/shell.js";
import { connectOperator } from "../../src/custom/operator-state.js";

if (!globalThis.__jobsNativePage) {
  globalThis.__jobsNativePage = true;
  if (/\.myworkday(?:jobs|site)\.com$/.test(location.hostname)) {
    // Activation URLs are private even when opened manually. A helper may
    // also redirect to an ordinary sign-in URL before document_idle.
    if (!/\/activate\//i.test(location.pathname))
      void chrome.runtime
        .sendMessage({ type: "jobs:gmail-helper" })
        .then((result) => {
          if (!result?.helper) initializePage();
        })
        .catch(() => {});
  } else initializePage();
}

function initializePage() {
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
