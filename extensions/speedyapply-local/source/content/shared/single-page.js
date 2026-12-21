import { jobsWatchSteps } from "./step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsFormNavigation } from "./dom-controls.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { jobsMountManualAnswerControls } from "./answer-ui.js";
// One-page applications always expect Submit. Reread the live button on
// the same form through review and preserve the adapter's fill result.
// Register the wait and return immediately. The page session owns its lifetime.
export async function runSinglePage(
  options,
  { manualControls, track, fill, prepare = undefined, onAbsent = undefined },
) {
  const { jobsAdapterId, getProfile, autofillSettings, ctx } = options;
  const page = JobsPlatformConfig.structure[jobsAdapterId];
  const posting = location.href;
  let tracked = false;
  jobsWatchSteps(
    jobsAdapterId,
    async (form, live) => {
      const current = () => live() && posting === location.href;
      if (!current()) return;
      const profile = await getProfile();
      if (!current()) return;
      if (prepare) await prepare(form, current);
      if (!current()) return;
      await jobsMountManualAnswerControls(ctx, manualControls);
      if (!current()) return;
      if (!tracked) {
        tracked = true;
        await track(Boolean(autofillSettings.saveApplications));
      }
      if (!current()) return;
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage: options.setMessage,
        canProceed: current,
        ...jobsFormNavigation(jobsAdapterId, form, autofillSettings, "submit"),
        fill: (proceed) => fill(profile, proceed),
      });
    },
    ctx,
    (error) => reportFailure(options.setMessage, error),
    {
      onAbsent,
      findRoot: () => {
        // A wrapper around the form is not a second application. Rippling's
        // modern form has its own upload and parse lifecycle.
        const roots = JobsPlatformConfig.roots(document, jobsAdapterId).filter(
          (node) => !page.modernRoot || node.matches(page.root),
        );
        const innermost = roots.filter(
          (node) =>
            !roots.some((other) => node !== other && node.contains(other)),
        );
        return innermost.length === 1 ? innermost[0] : null;
      },
    },
  );
}
