import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import {
  jobsReportJobTitle,
  jobsSaveApplicationRecord,
} from "./runtime-messages.js";

function jobsTrackSubmitAttempt(
  selector,
  {
    jobTitle,
    jobLink,
    companyLink,
    companyName = "",
    onRecorded = undefined,
    record = true,
  },
) {
  if (JobsJobMatch?.same(jobLink, location.href))
    void jobsReportJobTitle(jobTitle);
  if (!record) return;
  const button = document.querySelector(selector);
  if (!button) return;
  let recording = false;
  // Capture before the tab can close. A site receipt confirms submission separately.
  button.addEventListener(
    "click",
    () => {
      if (
        recording ||
        button.disabled ||
        button.getAttribute("aria-disabled") === "true"
      )
        return;
      recording = true;
      void jobsSaveApplicationRecord({
        jobTitle,
        jobLink,
        companyLink,
        companyName,
        jobsSyncProof: "submit_attempt",
      }).then(
        () => onRecorded?.(),
        (error) => {
          recording = false;
          JobsDiagnostics?.note(
            "application_record_failed",
            button,
            String(error?.message || error),
          );
        },
      );
    },
    true,
  );
}

export { jobsTrackSubmitAttempt };
