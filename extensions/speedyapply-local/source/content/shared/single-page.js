import { jobsWatchSteps } from "./step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsFormNavigation } from "./dom-controls.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { jobsMountManualAnswerControls } from "./answer-ui.js";
// One observed form owns its Profile, controls and navigation through review.
// Dynamic footers name their action on the page. Fixed forms expect Submit.
export async function runSinglePage(
  options,
  {
    manualControls = [],
    track = undefined,
    fill,
    prepare = undefined,
    onAbsent = undefined,
    pageKey = () => location.href,
    bindOnForm = false,
  },
) {
  const { jobsAdapterId, getProfile, autofillSettings, ctx } = options;
  const page = JobsPlatformConfig.structure[jobsAdapterId];
  let posting = bindOnForm ? undefined : pageKey();
  let tracked = false;
  jobsWatchSteps(
    jobsAdapterId,
    async (form, live) => {
      posting ??= pageKey();
      const current = () => live() && posting === pageKey();
      if (!current()) return;
      const profile = await getProfile();
      if (!current()) return;
      if (prepare) await prepare(form, current);
      if (!current()) return;
      await jobsMountManualAnswerControls(ctx, manualControls);
      if (!current()) return;
      if (track && !tracked) {
        tracked = true;
        await track(Boolean(autofillSettings.saveApplications), form);
      }
      if (!current()) return;
      await JobsAutomatic.advance({
        root: form,
        profile,
        setMessage: options.setMessage,
        canProceed: current,
        ...jobsFormNavigation(
          jobsAdapterId,
          form,
          autofillSettings,
          page.steps ? undefined : "submit",
        ),
        fill: (proceed, capture) => fill(profile, proceed, form, capture),
      });
    },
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
