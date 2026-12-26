import { jobsWatchSteps, runForm } from "./step-watcher.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { jobsFormNavigation } from "./dom-controls.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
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
  const { jobsAdapterId, autofillSettings, ctx } = options;
  const page = JobsPlatformConfig.structure[jobsAdapterId];
  let posting = bindOnForm ? undefined : pageKey();
  let tracked = false;
  jobsWatchSteps(
    jobsAdapterId,
    (form, live) => {
      posting ??= pageKey();
      if (posting !== pageKey()) return;
      return runForm(
        options,
        form,
        async ({ current, advance }) => {
          if (prepare) await prepare(form, current);
          if (!current()) return;
          if (track && !tracked) {
            tracked = true;
            await track(Boolean(autofillSettings.saveApplications), form);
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
        { live, pageKey },
      );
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
