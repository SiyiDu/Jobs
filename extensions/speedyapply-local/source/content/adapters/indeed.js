import { consentField } from "../shared/profile-fields.js";
import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { jobsWatchReceiptRoute } from "../shared/response-capture.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import {
  jobsWaitForXPathNodes,
  jobsFormNavigation,
} from "../shared/dom-controls.js";
// Indeed SmartApply question pages run as one page pipeline: the rules (the
// EEO facts and the screening questions), AI for remaining required answers
// and review. The review page's job is recorded once
// the post-apply page confirms it.
async function indeedRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const site = `${location.protocol}//${location.hostname.replace(`smartapply.`, ``)}`;
  let attempt;
  if (autofillSettings.saveApplications)
    jobsWatchReceiptRoute(context, (url) =>
      /(?:^|\/)post-apply(?:\/|$)/.test(url.pathname) ? attempt : null,
    );
  const page = async (url) => {
    if (url.pathname.includes(`/form/review`)) {
      attempt = indeedReadAttempt(site);
      if (!attempt || navigationAction(autofillSettings, "submit") !== "submit")
        return;
      const root = JobsPlatformConfig.root(document, "indeed");
      if (!root) return;
      const profile = await getProfile();
      if (location.href !== url.href) return;
      await JobsAutomatic.advance({
        root,
        profile,
        setMessage,
        review: true,
        ...jobsFormNavigation("indeed", root, autofillSettings),
        canProceed: () => location.href === url.href && !context.isInvalid,
      });
      return;
    }
    if (
      !url.pathname.includes(`/questions/`) &&
      !url.pathname.includes(`/demographic-questions/`)
    )
      return;
    const [item] = await jobsWaitForXPathNodes(
      `//div[contains(@class, 'ia-Questions-item')]`,
    );
    const profile = await getProfile(),
      root =
        item.closest(JobsPlatformConfig.structure.indeed.root) ||
        item.closest(JobsPlatformConfig.structure.indeed.main) ||
        undefined;
    await JobsFormPipeline.settled(root || document.body);
    if (!root || location.href !== url.href) return;
    await JobsAutomatic.advance({
      root,
      profile,
      setMessage,
      ...jobsFormNavigation("indeed", root, autofillSettings),
      canProceed: () => location.href === url.href && !context.isInvalid,
      fill: () =>
        url.pathname.includes(`/demographic-questions/`) &&
        JobsFormPipeline.bind([
          consentField(
            "agree",
            `//label[contains(${jobsLowercaseXPath(`.`)}, 'agree')]//input`,
          ),
        ]),
    });
  };
  context.addEventListener(window, `jobs:locationchange`, ({ newUrl: url }) =>
    page(url),
  );
  page(new URL(location.href));
}
// The job named on the review page, recorded once the application is sent.
function indeedReadAttempt(site) {
  const header = document.querySelector(`.ia-JobHeader`);
  const title = header?.querySelector(`h1`)?.textContent?.trim(),
    company = header
      ?.querySelector(`span`)
      ?.textContent?.trim()
      ?.split(` - `)[0];
  void jobsReportJobTitle(title);
  const key = [...document.querySelectorAll(`script:not([src])`)]
    .map((script) => script.textContent?.match(/"jk"\s*:\s*"([^"]+)"/)?.[1])
    .find(Boolean);
  if (!key || !title || !company) return;
  return {
    jobTitle: title,
    jobLink: `${site}/viewjob?jk=${key}`,
    companyName: company,
    companyLink: company.toLowerCase().includes(`confidential`)
      ? ``
      : `${site}/cmp/${company.replace(/\s+/g, `-`)}`,
  };
}

export { indeedRunApplication, indeedReadAttempt };
