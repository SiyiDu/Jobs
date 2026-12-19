import {
  JobsControlFields,
  JobsPlatformConfig,
  initializeReaders,
} from "../../src/custom/readers.js";
import { captureCorpusFailure } from "../../src/custom/corpus-content.js";
import {
  JobsSubmissionGuard,
  initializeSubmissionGuard,
} from "../../src/custom/submission-guard.js";
import { initializeAutoClose } from "../../src/custom/auto-close.js";
import { initializePageActions } from "../../src/custom/page-actions.js";
import { initializeJobMatchRules } from "../../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../../src/custom/job-match.js";
import { initializeAvailabilityRules } from "../../src/custom/availability-rules.js";
import { initializeJobAvailability } from "../../src/custom/job-availability.js";
import { initializeAppliedStatus } from "../../src/custom/applied-status.js";
import { initializeOptionMatch } from "../../src/custom/option-match.js";
import { initializeProfileAnswers } from "../../src/custom/profile-answers.js";
import "../../src/custom/response-contract.js";
import { initializeAnswerResolver } from "../../src/custom/answer-resolver.js";
import { initializeControlConfig } from "../../src/custom/control-config.js";
import { initializeDomWait } from "../../src/custom/dom-wait.js";
import { initializeDiagnostics } from "../../src/custom/diagnostics.js";
import { initializeAnswerMemory } from "../../src/custom/answer-memory.js";
import { initializeManualAnswer } from "../../src/custom/manual-answer.js";
import {
  JobsFormPipeline,
  initializeFormPipeline,
} from "../../src/custom/form-pipeline.js";
import { initializeOperationContext } from "../../src/custom/operation-context.js";
import {
  JobsPageSession,
  initializeControlContent,
} from "../../src/custom/control-content.js";
import { initializeReviewPresenter } from "../../src/custom/review-presenter.js";
import { initializeAiReview } from "../../src/custom/ai-review.js";
import { initializeAutomaticFill } from "../../src/custom/automatic-fill.js";
import { watchPage } from "../content/shell.js";
import { connectOperator } from "../../src/custom/operator-state.js";
if (!globalThis.__jobsNativePage) {
  globalThis.__jobsNativePage = true;
  void connectOperator();
  initializeSubmissionGuard();
  // Readers and actions may consult the active operation, never start one.
  const page = {
    get JobsPageSession() {
      return JobsPageSession;
    },
  };
  initializePageActions({
    get JobsSubmissionGuard() {
      return JobsSubmissionGuard;
    },
    get JobsFormPipeline() {
      return JobsFormPipeline;
    },
  });
  initializeJobMatchRules();
  initializeJobMatch();
  initializeAvailabilityRules();
  initializeJobAvailability();
  initializeOptionMatch();
  initializeProfileAnswers();

  initializeAnswerResolver();
  initializeControlConfig();
  initializeDomWait();
  initializeDiagnostics({
    get JobsControlFields() {
      return JobsControlFields;
    },
    get JobsPlatformConfig() {
      return JobsPlatformConfig;
    },
    get JobsFormPipeline() {
      return JobsFormPipeline;
    },
    captureCorpusFailure,
  });
  initializeAnswerMemory(page);
  initializeReaders(page);
  initializeManualAnswer();
  initializeFormPipeline();
  initializeOperationContext();
  initializeControlContent();
  initializeReviewPresenter();
  initializeAiReview();
  initializeAutomaticFill(page);
  initializeAutoClose();
  initializeAppliedStatus();
  watchPage();
}
