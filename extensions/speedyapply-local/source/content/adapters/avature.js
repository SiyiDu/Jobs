import {
  avatureFolderLink,
  avatureFolderPage,
  avatureLoginForm,
  avatureMethodChooser,
} from "../../../src/custom/avature-site.js";
import {
  jobsAccountStep,
  jobsStepControl,
} from "../shared/application-steps.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { navigationAction } from "../../../src/custom/autofill-settings.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsFillAccount,
  jobsWaitForCssNodes,
} from "../shared/dom-controls.js";
import {
  jobsFormatHistoryDate,
  jobsFormatToday,
} from "../shared/profile-format.js";

// Tenant schema IDs are not portable. Labels identify fields inside one dataset
// row; the shared pipeline still owns their answers, options and writes.
function avatureField(root, ...labels) {
  const normalize = (value) =>
    String(value || "")
      .replace(/\s*\*\s*$/, "")
      .trim()
      .toLowerCase();
  const names = labels.map(normalize);
  const fields = [...root.querySelectorAll(".fieldSpec")].filter((field) => {
    if (field.closest(".datasetField__row--sample")) return false;
    const title = field.querySelector(".WizardFieldLabel")?.cloneNode(true);
    title
      ?.querySelectorAll('[aria-hidden="true"]')
      .forEach((node) => node.remove());
    return names.includes(normalize(title?.textContent));
  });
  if (fields.length !== 1) return null;
  return (
    fields[0].querySelector(
      ".tox-edit-area iframe,.select2-selection[role=combobox]",
    ) || fields[0].querySelector('input:not([type="hidden"]),select,textarea')
  );
}
const employer = ["Company", "Employer"];
const positionTitle = ["Position title", "Job title"];
const currentStudy = "Is current study?";
const currentPosition = ["Is current position?", "Current position?"];
const school = ["University", "University/School"];
const major = ["Field of Study", "Major"];
const pursuing = "Are you actively pursuing this degree?";
const graduated = "Did you graduate?";
const findField = (root, labels) =>
  avatureField(root, ...(Array.isArray(labels) ? labels : [labels]));
const binding = (root, name, labels, answer) => ({
  name,
  find: () => findField(root, labels),
  answer,
});
const choice = (label, value) =>
  typeof value === "boolean"
    ? JobsProfileAnswers.knownSpec(label, value ? "Yes" : "No")
    : null;
async function avatureFillRecords(
  root,
  entries,
  labels,
  identityLabels,
  bindings,
  canProceed,
  removeEmpty = false,
) {
  const config = JobsPlatformConfig.structure.avature;
  const reader = JobsControlFields.create(root.ownerDocument, () => root);
  for (const dataset of root.querySelectorAll(config.records)) {
    if (!reader.visible(dataset)) continue;
    const rows = () => [...dataset.querySelectorAll(config.row)];
    const first = rows()[0];
    if (!first || !labels.every((label) => findField(first, label))) continue;
    if (!entries.length && removeEmpty) {
      for (const row of rows()) {
        if (!JobsPageActions.live(canProceed)) return;
        const fields = JobsControlFields.create(
          root.ownerDocument,
          () => row,
        ).scan();
        const remove = row.querySelector(config.remove);
        if (
          remove &&
          fields.length &&
          fields.every((field) => !field.public.filled)
        ) {
          JobsPageActions.click(remove);
          await JobsDOMWait.until(
            () => !JobsPageActions.live(canProceed) || !row.isConnected,
            { root: dataset, timeout: 2000 },
          );
        }
      }
    }
    const result = await fillHistoryRows({
      entries,
      rows,
      root: dataset,
      canProceed,
      bindings,
      identity: (row) =>
        Object.fromEntries(
          Object.entries(identityLabels).map(([key, labels]) => {
            const node = findField(row, labels);
            const select =
              node?.closest(".select2-container")?.previousElementSibling;
            const value = select?.matches("select")
              ? Array.from(select.options).find(
                  (option) => option.selected && option.value,
                )?.textContent
              : node?.value;
            if (key === "school" && value) {
              const matches = entries.filter((entry) =>
                JobsProfileAnswers.schoolMatches(value, entry.school),
              );
              if (matches.length === 1) return [key, matches[0].school];
            }
            return [key, value];
          }),
        ),
      occupied: (row) =>
        JobsControlFields.create(root.ownerDocument, () => row)
          .scan()
          .some(
            (field) =>
              field.public.filled &&
              field.node !==
                avatureField(row, ...currentPosition, currentStudy),
          ),
      add: () => JobsPageActions.click(dataset.querySelector(config.add)),
    });
    if (result?.hold) return result;
  }
}
async function avatureFillApplication(profile, root, canProceed = () => true) {
  const section = (name, run) =>
    JobsFormPipeline.section(name, run, { canProceed });
  const { addressData, contactData, websiteData } = profile;
  await section("contact", () =>
    JobsFormPipeline.bind(
      [
        binding(
          root,
          "mobile-phone",
          "Mobile phone number",
          contactData?.phoneDeviceType?.toLowerCase() === "mobile"
            ? contactData.phoneNumber
            : null,
        ),
        binding(
          root,
          "home-phone",
          "Home phone number",
          contactData?.phoneDeviceType?.toLowerCase() === "home"
            ? contactData.phoneNumber
            : null,
        ),
        binding(
          root,
          "professional-site",
          "Professional site URL (i.e. LinkedIn)",
          websiteData?.linkedin,
        ),
        {
          ...binding(
            root,
            "home-country",
            ["Home country", "Country / Region of residence"],
            JobsProfileAnswers.countrySpec(addressData?.country),
          ),
          after: () => JobsFormPipeline.settled(root, { canProceed }),
        },
        binding(
          root,
          "home-region",
          ["Home state/province", "State / Province / County"],
          JobsProfileAnswers.regionSpec(
            addressData?.state,
            addressData?.country,
          ),
        ),
        binding(root, "home-city", "Home city", addressData?.city),
        binding(
          root,
          "home-postal-code",
          "Home zip code/postal code",
          addressData?.postalCode,
        ),
      ],
      { canProceed },
    ),
  );
  const employment = await section("employment", () =>
    avatureFillRecords(
      root,
      profile.jobData || [],
      [employer, positionTitle],
      { company: employer, jobTitle: positionTitle },
      (entry, row) => {
        const field = (name, labels, answer) =>
          binding(row, name, labels, answer);
        return [
          field("company", employer, entry.company),
          field("title", positionTitle, entry.jobTitle),
          {
            ...field(
              "current",
              currentPosition,
              typeof entry.currentlyWorkHere === "boolean"
                ? {
                    ...JobsProfileAnswers.knownSpec(
                      "Is current position?",
                      entry.currentlyWorkHere ? "Yes" : "No",
                    ),
                    replaceDefault: () => true,
                  }
                : null,
            ),
            after: () => JobsFormPipeline.settled(row, { canProceed }),
          },
          field(
            "start",
            "Start date",
            jobsFormatHistoryDate(entry.startDate, "yyyy-MM"),
          ),
          field(
            "end",
            "End date",
            entry.currentlyWorkHere
              ? undefined
              : jobsFormatHistoryDate(entry.endDate, "yyyy-MM"),
          ),
          field(
            "responsibilities",
            ["Responsibilities", "Description"],
            entry.description,
          ),
          field("location", "Location", entry.location),
        ];
      },
      canProceed,
    ),
  );
  const today = jobsFormatToday("yyyy-MM-dd");
  const studies = await section("education-history", () =>
    avatureFillRecords(
      root,
      (profile.educationData || []).filter((entry) => entry.school),
      ["School", "Degree", "Major", currentStudy],
      { school: "School", fieldOfStudy: "Major" },
      (entry, row) => {
        const { attending, attendanceEnd } = educationHistory(entry, today);
        return [
          binding(row, "school", "School", entry.school),
          binding(row, "degree", "Degree", entry.degree),
          binding(row, "field-of-study", "Major", entry.fieldOfStudy),
          binding(row, "location", "Location", entry.location),
          binding(row, "description", "Description", entry.description),
          {
            ...binding(
              row,
              "current",
              currentStudy,
              choice(currentStudy, attending),
            ),
            after: () => JobsFormPipeline.settled(row, { canProceed }),
          },
          binding(
            row,
            "start",
            "Start date",
            jobsFormatHistoryDate(entry.startDate),
          ),
          binding(row, "end", "End date", jobsFormatHistoryDate(attendanceEnd)),
        ];
      },
      canProceed,
    ),
  );
  const enrollment = await section("education-enrollment", () =>
    avatureFillRecords(
      root,
      (profile.educationData || []).filter((entry) => entry.school),
      ["Degree", school, graduated, pursuing],
      { school },
      (entry, row) => {
        const { attending, graduated: completed } = educationHistory(
          entry,
          today,
        );
        return [
          {
            ...binding(
              row,
              "degree",
              "Degree",
              JobsProfileAnswers.degreeSpec(entry),
            ),
            after: () => JobsFormPipeline.settled(row, { canProceed }),
          },
          binding(row, "graduated", graduated, choice(graduated, completed)),
          {
            ...binding(row, "pursuing", pursuing, choice(pursuing, attending)),
            after: () => JobsFormPipeline.settled(row, { canProceed }),
          },
          binding(
            row,
            "school",
            school,
            JobsProfileAnswers.schoolSpec(entry.school),
          ),
          binding(row, "field-of-study", major, entry.fieldOfStudy),
        ];
      },
      canProceed,
    ),
  );
  const education = await section("education", () =>
    avatureFillRecords(
      root,
      // A Year Received record asks for awarded qualifications, not an expected date.
      (profile.educationData || []).filter(
        (entry) => educationHistory(entry, today).graduated === true,
      ),
      ["Type of degree", "University", "Year Received"],
      { school: "University", fieldOfStudy: "Field of Study" },
      (entry, row) => [
        {
          name: "degree",
          find: () => avatureField(row, "Type of degree"),
          answer: JobsProfileAnswers.degreeSpec(
            entry.degree,
            entry.fieldOfStudy,
          ),
        },
        {
          name: "field-of-study",
          find: () => avatureField(row, "Field of Study"),
          answer: entry.fieldOfStudy,
        },
        {
          name: "school",
          find: () => avatureField(row, "University"),
          answer: entry.school,
        },
        {
          name: "year",
          find: () => avatureField(row, "Year Received"),
          answer: jobsFormatHistoryDate(entry.graduationDate, "yyyy"),
        },
      ],
      canProceed,
      !!profile.educationData?.length &&
        profile.educationData.every(
          (entry) => educationHistory(entry, today).graduated === false,
        ),
    ),
  );
  return employment || studies || enrollment || education;
}
// ApplicationMethods offers both existing-account login and a self-complete
// link. Leave provider choice, account memory and one-shot claims to the shared flow.
function avatureAccount(
  account,
  settings,
  report,
  ctx,
  registration = undefined,
) {
  const registering = !!registration;
  const form = registering ? "form.tpt_wizard" : avatureLoginForm;
  const email =
    form +
    (registering
      ? " input[type=email][autocomplete=email]"
      : " #username[autocomplete=username]");
  const password =
    form +
    (registering
      ? " input[type=password][autocomplete=new-password]"
      : " #password[type=password][autocomplete=current-password]");
  if (!jobsStepControl(email) || !jobsStepControl(password))
    return report(registering ? "create-account" : "choose-application-method");
  return jobsAccountStep({
    canProceed: registration?.canProceed,
    kind: registering ? "create-account" : "sign-in",
    email: account.accountEmail,
    password: account.accountPassword,
    version: account.accountVersion || 0,
    credentialFields: email + "," + password,
    // Registration is embedded in a full Profile wizard. Its Continue is
    // reviewed with the form and never pressed as a standalone account action.
    manualSubmit: registering,
    separateRegistrationEntry: !registering,
    button: registering
      ? "form.tpt_wizard button.saveButton[name=save][type=submit]"
      : form + " button#login[name=login][type=submit]",
    switchToCreateAccount: registering
      ? undefined
      : {
          find: "a#methodButton--later.uploadResumeTriggerLater[href]",
          match: (link) =>
            avatureFolderLink(location.href, link.href, "register"),
        },
    fill: (canProceed, onFields, options) =>
      jobsFillAccount(
        [
          { find: () => jobsStepControl(email), value: account.accountEmail },
          ...Array.from(document.querySelectorAll(password))
            .filter(JobsControlFields.create(document).visible)
            .map((node) => ({
              find: () => node,
              value: account.accountPassword,
            })),
        ],
        { canProceed, onFields, ...options },
      ),
    settings,
    report,
    ctx,
  });
}

async function avatureRunApplication({
  getProfile,
  setMessage,
  ctx = undefined,
  accountSettings = { accountPassword: "" },
  autofillSettings = {},
}) {
  const folder = avatureFolderPage(location.href);
  if (avatureMethodChooser(document)) {
    return avatureAccount(accountSettings, autofillSettings, setMessage, ctx);
  }
  const [root] = await jobsWaitForCssNodes(
    JobsPlatformConfig.structure.avature.root,
  );
  if (!root) return;
  void jobsReportJobTitle(
    document.querySelector(".banner__text__title")?.textContent || "",
  );
  const profile = await getProfile();
  const reader = JobsControlFields.create(document, () => root);
  const passwords = [
    ...root.querySelectorAll(
      'input[type="password"][autocomplete="new-password"]',
    ),
  ].filter(reader.visible);
  const registering = passwords.length > 0;
  const next = JobsPlatformConfig.navigation(document, "avature", "next");
  const submit = JobsPlatformConfig.navigation(document, "avature", "submit");
  const step =
    registering || (next && submit)
      ? undefined
      : next
        ? "next"
        : submit
          ? "submit"
          : undefined;
  await JobsAutomatic.advance({
    root,
    profile,
    setMessage,
    action: navigationAction(autofillSettings, step),
    stopBefore: step,
    target: next || submit,
    fill: async (canProceed) => {
      if (registering && folder?.step === "register")
        await avatureAccount(
          accountSettings,
          autofillSettings,
          setMessage,
          ctx,
          { canProceed },
        );
      else if (registering)
        await jobsFillAccount(
          passwords.map((node) => ({
            find: () => node,
            value: accountSettings.accountPassword,
          })),
          { canProceed },
        );
      return avatureFillApplication(profile, root, canProceed);
    },
  });
}
export {
  avatureRunApplication,
  avatureFillApplication,
  avatureFillRecords,
  avatureField,
};
