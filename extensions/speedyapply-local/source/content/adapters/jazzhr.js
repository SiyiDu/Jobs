import {
  confirmResume,
  resumePending,
} from "../../../src/custom/upload-completion.js";
import { runSinglePage } from "../shared/single-page.js";
import {
  profileFields,
  addressFields,
  disclosureFields,
} from "../shared/profile-fields.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import {
  jobsClick,
  jobsFindXPath,
  jobsUploadResume,
} from "../shared/dom-controls.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
// The JazzHR form runs as one page pipeline: declared Profile facts, then
// the rules (age, completed education, veteran status and the other
// questions), AI for remaining required answers and review.
function jazzhrRunApplication(options) {
  return runSinglePage(options, {
    manualControls: [
      [
        `//div[contains(@class, 'form-group') and not(@id='resumator-resume')]//textarea`,
        `preceding-sibling::label`,
      ],
    ],
    track: jazzhrTrackApplication,
    fill: jazzhrFillApplication,
  });
}
async function jazzhrFillApplication(profile, canProceed = () => true) {
  const person = profileFields(profile);
  const geo = addressFields(profile.addressData),
    school = JobsProfileAnswers.highestEducation(profile.educationData)?.school;
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind([
          person.firstName(`#resumator-firstname-value`),
          person.lastName(`#resumator-lastname-value`),
          person.email(`#resumator-email-value`),
          person.phone(`#resumator-phone-value`),
          geo.street(`#resumator-address-value`),
          geo.city(`#resumator-city-value`),
          geo.stateText(`#resumator-state-value`, { name: "state" }),
          geo.postalCode(`#resumator-postal-value`),
          person.linkedin(`#resumator-linkedin-value`),
          { name: "college", find: `#resumator-college-value`, answer: school },
          {
            name: "languages",
            find: `#resumator-languages-value`,
            answer: profile.languageData
              .filter((entry) => entry.fluent)
              .map((entry) => entry.language)
              .join(`, `),
          },
        ]),
      disclosures: () => jazzhrFillDisclosures(profile.employmentData),
      resume:
        profile.resumeData?.resumeBase64 &&
        (async () => {
          if (!JobsPageActions.live(canProceed)) return null;
          // Switch from pasted text before assigning a file: switching modes can
          // clear/recreate the file input and install its upload listener.
          const picker = /** @type {HTMLInputElement|null} */ (
            document.querySelector('#resumator-resume-value[type="file"]')
          );
          if (!picker?.files?.length) jobsClick(`#resumator-choose-upload`);
          const input = await JobsDOMWait.until(
            () =>
              !JobsPageActions.live(canProceed)
                ? { cancelled: true }
                : document.querySelector(
                    '#resumator-resume-value[type="file"]',
                  ),
            { timeout: 3000 },
          );
          if (input?.cancelled) return null;
          if (!input) return resumePending;
          return confirmResume(
            input,
            () =>
              input.isConnected &&
              input.files?.length === 1 &&
              input.files[0].name === profile.resumeData.fileName &&
              !input.validity?.valueMissing,
            canProceed,
            {
              timeout: 3000,
              start: () =>
                jobsUploadResume(profile.resumeData, `#resumator-resume-value`),
            },
          );
        }),
    },
    canProceed,
  );
}
async function jazzhrFillDisclosures(employment) {
  const disclose = disclosureFields(employment);
  await JobsFormPipeline.bind([
    disclose("gender", `#resumator-eeo_gender-value`),
    disclose("race", `#resumator-eeo_race-value`),
  ]);
}
async function jazzhrTrackApplication(record = true) {
  const jobTitle =
      document.querySelector(`.job_title, .job-header h1`)?.textContent || ``,
    website = /** @type {HTMLAnchorElement} */ (
      jobsFindXPath(`//span[@id='resumator-view-our-website-text']/..`)
    ),
    structured = document.querySelector(
      `script[type='application/ld+json']`,
    )?.textContent;
  let companyName = ``;
  if (structured) {
    try {
      const data = JSON.parse(structured);
      if (data["@type"] === "Organization" && typeof data.name === "string")
        companyName = data.name;
    } catch {}
  } else
    companyName =
      document.title
        .match(/-\s*([^-\n]+?)(?:\s*-\s*Career Page)?$/)?.[1]
        .trim() || ``;
  const jobLink = window.location.href,
    companyLink =
      website?.href ||
      jobLink.match(
        /(https:\/\/[^/]*\.(applytojob|theresumator)\.com\/apply)/,
      )?.[1] ||
      ``;
  jobsTrackSubmitAttempt(JobsPlatformConfig.structure.jazzhr.submit, {
    jobTitle,
    jobLink,
    companyLink,
    companyName,
    record,
  });
}

export {
  jazzhrRunApplication,
  jazzhrFillApplication,
  jazzhrFillDisclosures,
  jazzhrTrackApplication,
};
