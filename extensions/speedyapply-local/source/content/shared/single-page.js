import { jobsWatchSteps, bindApplication } from "./step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsWatchConfirmation } from "./response-capture.js";
import { jobsReportJobTitle } from "./runtime-messages.js";
import { jobsFormNavigation } from "./dom-controls.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
// One observed form owns its Profile, controls and navigation through review.
// Dynamic footers name their action on the page. Fixed forms expect Submit.
export async function runSinglePage(
  options,
  {
    manualControls = [],
    read = undefined,
    track = undefined,
    fill,
    prepare = undefined,
    onAbsent = undefined,
    pageKey = undefined,
    bindOnForm = false,
  },
) {
  const { jobsAdapterId, autofillSettings, ctx } = options;
  const page = JobsPlatformConfig.structure[jobsAdapterId];
  const runForm = bindApplication(options, pageKey, bindOnForm);
  const record = Boolean(autofillSettings.saveApplications);
  if (read && record && page.confirmation)
    jobsWatchConfirmation(jobsAdapterId, read);
  let tracked = false;
  jobsWatchSteps(
    jobsAdapterId,
    (form, live) =>
      runForm(
        form,
        async ({ current, advance }) => {
          if (prepare) await prepare(form, current);
          if (!current()) return;
          if (read) void jobsReportJobTitle(read().jobTitle);
          if (track && !tracked) {
            tracked = true;
            await track(record, form);
          }
          if (!current()) return;
          return advance({
            ...jobsFormNavigation(
              jobsAdapterId,
              form,
              autofillSettings,
              page.steps ? undefined : "submit",
            ),
            manualControls,
            fill,
          });
        },
        { live },
      ),
    ctx,
    (error) => reportFailure(options.setMessage, error),
    {
      onAbsent,
      findRoot: () => {
        // A wrapper around a form is not a second application. Hosted
        // employer forms have their own adapter entry.
        const roots = JobsPlatformConfig.roots(document, jobsAdapterId).filter(
          (node) => !page.hostedRoot || !node.matches(page.hostedRoot),
        );
        const innermost = roots.filter(
          (node) =>
            !roots.some((other) => node !== other && node.contains(other)),
        );
        if (innermost.length !== 1) return null;
        const [wrapper] = innermost;
        return (page.form && wrapper.querySelector(page.form)) || wrapper;
      },
    },
  );
}
