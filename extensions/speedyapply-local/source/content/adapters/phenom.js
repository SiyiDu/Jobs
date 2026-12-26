import { fillBoundHistoryRows } from "../shared/history-rows.js";
import {
  addressFields,
  profileFields,
  consentField,
  historyFields,
  disclosureFields,
  signatureField,
} from "../shared/profile-fields.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { awaitUpload } from "../../../src/custom/upload-completion.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { runFormStep } from "../shared/step-watcher.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { jobsLowercaseXPath } from "../shared/answer-helpers.js";
import { jobsMountManualAnswerControls } from "../shared/answer-ui.js";
import {
  jobsClick,
  jobsFindAllXPath,
  jobsFindXPath,
  jobsUploadResume,
  jobsWaitForCssNodes,
  jobsWaitForXPathNodes,
} from "../shared/dom-controls.js";
import { jobsProfileWebsiteEntries } from "../shared/profile-format.js";
import { jobsTrackSubmitAttempt } from "../shared/response-capture.js";
// A native list whose options load after it appears: wait (bounded) until it
// offers a real option, so the binding matches against the loaded list.
async function phenomOptionsLoaded(selectXPath) {
  return JobsDOMWait.until(
    () => {
      const select = /** @type {HTMLSelectElement} */ (
        jobsFindXPath(selectXPath)
      );
      return select &&
        [...select.options].some(
          (option) =>
            option.value !== `` &&
            !/select|applicable/i.test(option.textContent || ``),
        )
        ? select
        : null;
    },
    { timeout: 3000 },
  );
}
// Each Phenom step runs as one page pipeline: declared Profile facts,
// history, languages, disclosures and agreements, then the rules (veteran
// status, prior employment and the question steps), AI for remaining
// required answers, review and navigation. The review step submits.
async function phenomRunApplication(options) {
  const { autofillSettings, ctx: context } = options;
  const step = (names, fill, review = false) => {
    for (const name of names)
      jobsWaitForXPathNodes(
        `//form//div[contains(${jobsLowercaseXPath(`@class`)}, '${name.toLowerCase()}')]`,
      ).then((nodes) => {
        const reader = JobsControlFields.create(document);
        return runFormStep("phenom", options, fill, {
          review,
          visible: () =>
            nodes.find(
              (node) => node.isConnected && (!review || reader.visible(node)),
            ),
        });
      });
  };
  jobsWaitForCssNodes(JobsPlatformConfig.structure.phenom.submit).then(
    async () =>
      await phenomTrackApplication(Boolean(autofillSettings.saveApplications)),
  );
  step(
    [`personalInformation-step`, `personelInformation-step`],
    phenomFillPersonalInformation,
  );
  step(
    [`additionalInformation-step`, `workAndEducation-step`],
    phenomFillExperiencePage,
  );
  jobsWaitForXPathNodes(
    `//form//div[contains(@class, 'applicationQuestions-step') or contains(@class, 'jobSpecificQuestions-step') or contains(@class, 'applicationQuestionnaire-step')]`,
  ).then(() =>
    jobsMountManualAnswerControls(context, [
      [`//textarea`, `../preceding-sibling::label`],
    ]),
  );
  step(
    [
      `applicationQuestions-step`,
      `jobSpecificQuestions-step`,
      `applicationQuestionnaire-step`,
    ],
    null,
  );
  step([`userDetailsAndPreferences-step`], phenomFillPreferencesPage);
  step(
    [
      `disabilityInformation-step`,
      `voluntaryInfoDisability-step`,
      `Disability-step`,
      `voluntaryInformation-step`,
      `eeo-step`,
      `esign-step`,
      `Agreement-step`,
      `applicantAgreement-step`,
      `status-step`,
      `applicantAcknowledgment-step`,
    ],
    phenomFillDisclosuresAndAgreements,
  );
  step([`applicationReview-step`, `summary-step`], null, true);
}
async function phenomFillPersonalInformation(profile, canProceed = () => true) {
  const person = profileFields(profile);
  return JobsFormPipeline.sections(
    {
      resume:
        profile.resumeData?.resumeBase64 &&
        (async () => {
          const input = /** @type {HTMLInputElement|null} */ (
            jobsFindXPath(
              `//input[@type="file" and (@id="resumefiles" or parent::*[contains(., "Upload Resume") or descendant::label[@title="Upload Resume" or @for="resumefiles"]])]`,
            )
          );
          const form =
            input?.closest("form") ||
            document.querySelector(
              "form:has(#resumeBucketId),form:has(#deleteResume)",
            );
          if (form) {
            const storedId = () =>
              /** @type {HTMLInputElement|null} */ (
                form.querySelector("#resumeBucketId")
              )?.value?.trim();
            const hold = {
              hold: "resume_upload_unconfirmed",
              manualReview: true,
              waitForAttachment: true,
            };
            if (storedId() || form.querySelector("#deleteResume")) {
              // An existing upload belongs to the person. Only a resume-owned label
              // can establish which file it is; a sibling attachment cannot.
              const owner =
                input?.closest("label,fieldset,[role=group]") ||
                form.querySelector("#deleteResume")?.parentElement;
              const file = owner?.querySelector("a.downloadFile");
              if (
                !file ||
                ![
                  file.textContent.trim(),
                  file.getAttribute("download"),
                ].includes(profile.resumeData.fileName)
              )
                return hold;
            } else if (input) {
              const outcome = await awaitUpload(
                input,
                () => jobsUploadResume(profile.resumeData, () => input),
                { success: storedId, working: "", failure: "" },
                { canProceed },
              );
              if (outcome?.hold) return hold;
            }
          }
        }),
      personal: async () => {
        const name = profile.nameData,
          address = profile.addressData,
          answers = JobsProfileAnswers;
        const geo = addressFields(address);
        const state = `//select[contains(@id, 'region') or contains(@id, 'state') or contains(@id, 'territory')]`,
          preferred = !!(
            name.preferredName &&
            name.preferredFirstName &&
            name.preferredLastName
          );
        await JobsFormPipeline.bind([
          // The state list is loaded for the chosen country.
          geo.country(
            `//select[contains(@id, 'country') and not(contains(@id, 'PhoneCode'))]`,
            { after: () => address.state && phenomOptionsLoaded(state) },
          ),
          person.phoneCountry(`//select[contains(@id, 'countryPhoneCode')]`, {
            name: "phone-code",
          }),
          person.firstName(`//input[contains(@id, 'firstName')]`),
          person.lastName(`//input[contains(@id, 'lastName')]`),
          {
            name: "use-preferred-name",
            find: `//select[contains(@id, 'preferredName')]`,
            answer: preferred
              ? answers.literalSpec("known-answer", `Yes`)
              : null,
            after: () =>
              JobsDOMWait.until(
                () =>
                  jobsFindXPath(`//input[contains(@id, 'preferredFirstName')]`),
                { timeout: 3000 },
              ),
          },
          {
            name: "preferred-first-name",
            find: `//input[contains(@id, 'preferredFirstName')]`,
            answer: preferred && name.preferredFirstName,
          },
          {
            name: "preferred-last-name",
            find: `//input[contains(@id, 'preferredLastName')]`,
            answer: preferred && name.preferredLastName,
          },
          geo.state(state),
          geo.address1(
            `//input[contains(@id, 'addressLine1') or @id='address']`,
          ),
          geo.address2(`//input[contains(@id, 'addressLine2')]`),
          geo.city(`//input[contains(@id, 'city')]`),
          geo.postalCode(
            `//input[contains(@id, 'postalCode') or contains(@id, 'zip')]`,
          ),
          person.email(`//input[contains(@id, 'email')]`),
          person.phoneType(`//select[contains(@id, 'deviceType')]`, {
            name: "device-type",
          }),
          person.phone(`//input[contains(@id, 'phoneNumber')]`),
          person.source(
            `//select[contains(@id, 'source') or contains(@id, 'applicantSource')]`,
          ),
          person.linkedin(`//input[contains(@id, 'linkedIn')]`),
          ...[
            `emailAgreement`,
            `smsOptIn`,
            `smsOption`,
            `noticeAgreement`,
            `privacy`,
            `notice`,
          ].map((id) =>
            consentField(
              id,
              `//input[contains(${jobsLowercaseXPath(`@id`)}, '${id.toLowerCase()}')]`,
            ),
          ),
        ]);
      },
    },
    canProceed,
  );
}
async function phenomFillExperiencePage(profile, canProceed = () => true) {
  const person = profileFields(profile);

  return JobsFormPipeline.sections(
    {
      employment: () =>
        phenomAddEntries(
          `experienceData`,
          profile.jobData,
          (entry, item) => {
            const recordFields = historyFields(entry);
            return [
              recordFields.title(`${item}//input[contains(@id, 'title')]`),
              recordFields.company(
                `${item}//input[contains(@id, 'companyName')]`,
              ),
              recordFields.location(
                `${item}//input[contains(@id, 'location')]`,
              ),
              recordFields.description(
                `${item}//textarea[contains(${jobsLowercaseXPath(`@id`)}, 'description')]`,
              ),
              recordFields.current(
                `${item}//input[contains(@id, 'currentlyWorkHere')]`,
              ),
            ];
          },
          canProceed,
        ),
      education: () =>
        phenomAddEntries(
          `educationData`,
          profile.educationData,
          (entry, item) => {
            const recordFields = historyFields(entry);
            return [
              recordFields.school(
                `${item}//input[contains(@id, 'Institution') or contains(@id, 'schoolName')]`,
              ),
              recordFields.gpa(
                `${item}//input[contains(@id, 'gradeAverage') or contains(@id, 'overall')]`,
              ),
              recordFields.majorOption(
                `${item}//select[contains(@id, 'fieldOfStudy')]`,
                { name: "field-of-study" },
              ),
              recordFields.major(`${item}//input[contains(@id, 'program')]`, {
                name: "program",
              }),
              recordFields.degreeOption(
                `${item}//select[contains(@id, 'degree')]`,
              ),
            ];
          },
          canProceed,
        ),
      preferences: () => phenomFillPreferencesPage(profile, canProceed),
      skills: () =>
        JobsFormPipeline.bind([
          {
            name: "skills",
            find: `//textarea[contains(@id, 'skills')] | //input[contains(@id, 'skills')]`,
            answer: profile.skillsData?.join(`, `),
          },
          person.linkedin(`//input[contains(@label, 'LinkedIn')]`),
        ]),
    },
    canProceed,
  );
}
async function phenomFillPreferencesPage(profile, canProceed = () => true) {
  return JobsFormPipeline.sections(
    {
      languages: () =>
        phenomAddEntries(
          `languageData`,
          profile.languageData,
          async (entry, item) => {
            const recordFields = historyFields(entry);
            const language = `${item}//select[contains(@id, '.language')]`,
              lower = jobsLowercaseXPath(`@id`);
            await phenomOptionsLoaded(language);
            const levels = [
              `comprehension`,
              `overall`,
              `reading`,
              `speaking`,
              `writing`,
            ].map((skill) => `${item}//select[contains(${lower}, '${skill}')]`);
            const abilities = jobsFindAllXPath(
              `${item}//select[contains(${lower}, 'language_ability')]`,
            ).map(
              (_, index) =>
                `(${item}//select[contains(${lower}, 'language_ability')])[${index + 1}]`,
            );
            const spec = entry.proficiency
              ? JobsProfileAnswers.languageSpec(entry.proficiency)
              : null;
            return [
              recordFields.language(language),
              {
                name: "native",
                find: `${item}//input[contains(@id, 'native')]`,
                checked: entry.proficiency === `Native` ? true : undefined,
              },
              ...[...levels, ...abilities].map((find, index) => ({
                name: `level-${index}`,
                find,
                answer: spec,
              })),
            ];
          },
          canProceed,
        ),
      websites: () =>
        phenomAddEntries(
          `websites`,
          jobsProfileWebsiteEntries(profile.websiteData),
          (entry, item) => [
            {
              name: "website",
              find: `${item}//input[contains(@id, 'website')]`,
              answer: entry.url,
            },
          ],
          canProceed,
        ),
      disclosures: () => phenomFillDisclosuresAndAgreements(profile),
    },
    canProceed,
  );
}
// Structure: one fieldset per Profile entry, added with the section's button.
// A new fieldset may be re-rendered once right after it appears.
async function phenomAddEntries(
  name,
  entries,
  bindings,
  canProceed = () => true,
) {
  const section = `//fieldset[contains(@id, '${name}')]`,
    add = `${section}//button[contains(@id, 'add-${name}')]`;
  const root = jobsFindXPath(section);
  if (!root) return;
  if (name === "experienceData" || name === "educationData") {
    const path = `${section}//fieldset[contains(@id, '${name}') and contains(@id, '[')]`;
    const item = (index) => `(${path})[${index + 1}]`;
    const rows = () => jobsFindAllXPath(path);
    return fillBoundHistoryRows({
      entries,
      rows,
      root,
      canProceed,
      add: () => jobsClick(add, true),
      bindings: (entry, index) => bindings(entry, item(index)),
      prepare: async (row) => {
        if (name !== "educationData") return;
        for (const key of ["fieldOfStudy", "degree"]) {
          const select = `${item(rows().indexOf(row))}//select[contains(@id, '${key}')]`;
          if (row.isConnected && canProceed() && jobsFindXPath(select))
            await phenomOptionsLoaded(select);
        }
      },
    });
  }
  for (
    let index = 0;
    index < entries.length && JobsPageActions.live(canProceed);
    index++
  ) {
    const item = `${section}//fieldset[contains(@id, '${name}') and contains(@id, '[${index}]')]`;
    if (!jobsFindXPath(item)) {
      if (!jobsClick(add, true)) break;
      if (
        !(await JobsDOMWait.until(() => jobsFindXPath(item), { timeout: 5000 }))
      )
        break;
      await JobsFormPipeline.settled(jobsFindXPath(section), { canProceed });
    }
    await JobsFormPipeline.bind(await bindings(entries[index], item));
  }
}
async function phenomFillDisclosuresAndAgreements(profile) {
  const disclose = disclosureFields(profile.employmentData);
  const both =
    jobsFindXPath(`//select[contains(@id, 'ethnicity')]`) &&
    jobsFindXPath(`//select[contains(@id, 'race')]`);
  await JobsFormPipeline.bind([
    disclose("disability", `//select[contains(@id, 'disabilities')]`),
    disclose("gender", `//select[contains(@id, 'gender')]`),
    disclose(
      "hispanic",
      `//select[contains(@id, 'hispanicOrLatino') or contains(@id, 'hispanicLatino')]`,
    ),
    ...(both
      ? [
          disclose("hispanic", `//select[contains(@id, 'ethnicity')]`, {
            name: "ethnicity",
          }),
          disclose("race", `//select[contains(@id, 'race')]`),
        ]
      : [
          disclose(
            "ethnicity",
            `//select[contains(@id, 'race') or contains(@id, 'ethnicity')]`,
          ),
        ]),
    signatureField(
      "esignature",
      `//input[contains(@id, 'esignatureName')]`,
      profile.nameData,
    ),
    ...[
      `app_Declaration`,
      `agreementCheck`,
      `arbitrationAgreementConsentConfirmationReference`,
      `businessServicesPlan`,
      `arbitrationAgree`,
      `signature`,
      `acceptAgreement`,
    ].map((id) =>
      consentField(id, `//input[contains(@id, '${id}') and @type='checkbox']`),
    ),
    disclose(
      "disability",
      `//input[contains(${jobsLowercaseXPath(`@id`)}, 'disability') and (@type='radio' or @type='checkbox')]`,
      { name: "disability-choice" },
    ),
  ]);
}
async function phenomTrackApplication(record = true) {
  const description = /** @type {HTMLAnchorElement} */ (
      document.querySelector(`#job-description-url`)
    ),
    jobLink = description?.href || ``;
  jobsTrackSubmitAttempt(JobsPlatformConfig.structure.phenom.submit, {
    jobTitle: description?.textContent?.trim() || ``,
    jobLink,
    companyLink: jobLink ? new URL(jobLink).origin : ``,
    record,
  });
}

export {
  phenomOptionsLoaded,
  phenomRunApplication,
  phenomFillPersonalInformation,
  phenomFillExperiencePage,
  phenomFillPreferencesPage,
  phenomAddEntries,
  phenomFillDisclosuresAndAgreements,
  phenomTrackApplication,
};
