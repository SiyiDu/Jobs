import { accountCredentials, accountFields } from "../shared/account-fields.js";
import {
  historyFields,
  profileFields,
  addressFields,
} from "../shared/profile-fields.js";
import {
  avatureFolderLink,
  avaturePage,
  avatureLoginForm,
  avatureMethodChooser,
} from "../../../src/custom/avature-site.js";
import {
  jobsAccountStep,
  jobsStepControl,
} from "../shared/application-steps.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { accountFieldHolds } from "../../../src/custom/account-observation.js";
import { fillHistoryRows } from "../shared/history-rows.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { manualSubmitSettings } from "../../../src/custom/autofill-settings.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { jobsReportJobTitle } from "../shared/runtime-messages.js";
import {
  jobsFillAccount,
  jobsWaitForCssNodes,
  jobsFormNavigation,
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
const locate = (root) => (labels) => () => findField(root, labels);
const binding = (root, name, labels, answer) => ({
  name,
  find: locate(root)(labels),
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
function professionalSite(profile, root) {
  const node = avatureField(root, "Professional site URL (i.e. LinkedIn)");
  const email = profile.contactData?.email?.trim().toLowerCase();
  // Resume parsing can put the whole contact header in the URL input.
  // Only replace that unchanged default, never an edited or standalone link.
  const replace = !!(
    email &&
    /^https?:\/\//i.test(profile.websiteData?.linkedin || "") &&
    URL.canParse(profile.websiteData.linkedin) &&
    node?.value &&
    node.value === node.defaultValue &&
    node.value.toLowerCase().includes(email) &&
    /\s/.test(node.value.trim()) &&
    /linkedin\.com\/in\//i.test(node.value)
  );
  return profileFields({ websiteData: profile.websiteData ?? {} }).linkedin(
    () => node,
    { name: "professional-site", replace },
  );
}

async function avatureFillApplication(profile, root, canProceed = () => true) {
  // Avature renders the entire list but hides the tail from the scanner.
  const moreLinks = root.querySelectorAll(
    '.CheckBoxListFormField .CheckBoxListFormField_more[id^="showHiddenElements_"]',
  );
  if (moreLinks.length) {
    const { visible } = JobsControlFields.create(
      root.ownerDocument,
      () => root,
    );
    for (const link of moreLinks) {
      if (!JobsPageActions.live(canProceed)) return;
      if (!visible(link) || link.closest(".datasetField__row--sample"))
        continue;
      const list = link.closest(".CheckBoxListFormField");
      const hidden = [
        ...list.querySelectorAll('input[type="checkbox"]'),
      ].filter((box) => !visible(box));
      if (!hidden.length) continue;
      const expanded =
        JobsPageActions.click(link) &&
        (await JobsDOMWait.until(
          () => !JobsPageActions.live(canProceed) || hidden.every(visible),
          { root: list, timeout: 1500 },
        ));
      if (!expanded)
        return {
          hold: "Review collapsed checkbox options",
          manualReview: true,
        };
    }
  }

  const { contactData } = profile;
  const geo = addressFields(profile.addressData || {}),
    find = locate(root);

  const today = jobsFormatToday("yyyy-MM-dd");
  return JobsFormPipeline.sections(
    {
      contact: () =>
        JobsFormPipeline.bind(
          [
            professionalSite(profile, root),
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
            geo.country(
              find(["Home country", "Country / Region of residence"]),
              {
                name: "home-country",
                after: () => JobsFormPipeline.settled(root, { canProceed }),
              },
            ),
            geo.state(
              find(["Home state/province", "State / Province / County"]),
              {
                name: "home-region",
              },
            ),
            geo.city(find("Home city"), { name: "home-city" }),
            geo.postalCode(find("Home zip code/postal code"), {
              name: "home-postal-code",
            }),
          ],
          { canProceed },
        ),
      employment: () =>
        avatureFillRecords(
          root,
          profile.jobData || [],
          [employer, positionTitle],
          { company: employer, jobTitle: positionTitle },
          (entry, row) => {
            const job = historyFields(entry),
              find = locate(row);
            const field = (name, labels, answer) =>
              binding(row, name, labels, answer);
            return [
              job.company(find(employer)),
              job.title(find(positionTitle)),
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
              job.description(find(["Responsibilities", "Description"]), {
                name: "responsibilities",
              }),
              job.location(find("Location")),
            ];
          },
          canProceed,
        ),
      "education-history": () =>
        avatureFillRecords(
          root,
          (profile.educationData || []).filter((entry) => entry.school),
          ["School", "Degree", "Major", currentStudy],
          { school: "School", fieldOfStudy: "Major" },
          (entry, row) => {
            const { attending, attendanceEnd } = educationHistory(entry, today);
            const education = historyFields(entry),
              find = locate(row);
            return [
              education.school(find("School")),
              education.degree(find("Degree")),
              education.major(find("Major"), { name: "field-of-study" }),
              education.location(find("Location")),
              education.description(find("Description")),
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
              binding(
                row,
                "end",
                "End date",
                jobsFormatHistoryDate(attendanceEnd),
              ),
            ];
          },
          canProceed,
        ),
      "education-enrollment": () =>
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
            const education = historyFields(entry),
              find = locate(row);
            return [
              education.degreeOption(find("Degree"), {
                after: () => JobsFormPipeline.settled(row, { canProceed }),
              }),
              binding(
                row,
                "graduated",
                graduated,
                choice(graduated, completed),
              ),
              {
                ...binding(
                  row,
                  "pursuing",
                  pursuing,
                  choice(pursuing, attending),
                ),
                after: () => JobsFormPipeline.settled(row, { canProceed }),
              },
              education.schoolOption(find(school)),
              education.major(find(major), { name: "field-of-study" }),
            ];
          },
          canProceed,
        ),
      education: () =>
        avatureFillRecords(
          root,
          // A Year Received record asks for awarded qualifications, not an expected date.
          (profile.educationData || []).filter(
            (entry) => educationHistory(entry, today).graduated === true,
          ),
          ["Type of degree", "University", "Year Received"],
          { school: "University", fieldOfStudy: "Field of Study" },
          (entry, row) => {
            const recordFields = historyFields(entry);
            return [
              {
                name: "degree",
                find: () => avatureField(row, "Type of degree"),
                answer: JobsProfileAnswers.degreeSpec(entry.degree),
              },
              recordFields.major(() => avatureField(row, "Field of Study"), {
                name: "field-of-study",
              }),
              recordFields.school(() => avatureField(row, "University")),
              {
                name: "year",
                find: () => avatureField(row, "Year Received"),
                answer: jobsFormatHistoryDate(entry.graduationDate, "yyyy"),
              },
            ];
          },
          canProceed,
          !!profile.educationData?.length &&
            profile.educationData.every(
              (entry) => educationHistory(entry, today).graduated === false,
            ),
        ),
    },
    canProceed,
  );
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
  const loginFields = accountFields(account);

  const registering = !!registration;
  const form = registering
    ? JobsPlatformConfig.structure.avature.root
    : avatureLoginForm;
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
    ...accountCredentials(account),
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
          loginFields.email(() => jobsStepControl(email)),
          ...Array.from(document.querySelectorAll(password))
            .filter(JobsControlFields.create(document).visible)
            .map((node) => loginFields.password(() => node)),
        ],
        { canProceed, onFields, ...options },
      ),
    settings,
    report,
    ctx,
  });
}

// A single field must explicitly request a new password. Older wizards
// omit autocomplete on both the password and its confirmation.
function registrationInputs(passwords) {
  return (
    (passwords.length === 1 && passwords[0].autocomplete === "new-password") ||
    (passwords.length === 2 &&
      passwords.every(
        (node) => !node.matches('[autocomplete="current-password" i]'),
      ))
  );
}

function fillRegistrationPasswords(
  root,
  reader,
  passwords,
  account,
  canProceed,
) {
  const emails = [...root.querySelectorAll('input[type="email"]')].filter(
    reader.visible,
  );
  if (
    emails.length !== 1 ||
    !registrationInputs(passwords) ||
    !account.accountPassword
  )
    return;
  const [email] = emails;
  const fields = accountFields(account);
  return jobsFillAccount(
    passwords.map((node) => fields.password(() => node)),
    {
      canProceed: () =>
        canProceed() &&
        email.form === root &&
        reader.visible(email) &&
        accountFieldHolds(email, account.accountEmail) &&
        passwords.every(
          (node) =>
            node.form === root &&
            reader.visible(node) &&
            node.matches(
              'input[type="password"]:not(:disabled,[readonly],[autocomplete="current-password" i])',
            ) &&
            (!node.value || accountFieldHolds(node, account.accountPassword)),
        ),
    },
  );
}

async function avatureRunApplication({
  getProfile,
  setMessage,
  ctx = undefined,
  accountSettings = { accountPassword: "" },
  autofillSettings = {},
}) {
  const page = avaturePage(location.href);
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
  // A combined registration wizard may omit autocomplete on both inputs.
  // Folder portals also have a separate login/registration state machine.
  const registrationPage = page?.step === "register";
  const combinedRegistration = registrationPage && page.key !== "folderId";
  const passwordSelector = combinedRegistration
    ? 'input[type="password"]'
    : 'input[type="password"][autocomplete="new-password"]';
  const visiblePasswords = () =>
    [...root.querySelectorAll(passwordSelector)].filter(reader.visible);
  const passwords = visiblePasswords();
  const registering = passwords.length > 0;
  const save = root.querySelector(
    'button.saveButton[name="save"][type="submit"]',
  );
  const registrationSubmit =
    registering &&
    save &&
    reader.visible(save) &&
    /^submit$/i.test(save.textContent.trim());
  const notice = root.querySelector(
    JobsPlatformConfig.structure.avature.notice,
  );
  const noticeOnly =
    !!notice?.textContent.trim() &&
    reader.visible(notice) &&
    !root.querySelector(
      'input:not([type="hidden"],[type="submit"],[type="reset"]),select,textarea,iframe,[contenteditable="true"],[role="checkbox"],[role="combobox"],.WizardFieldInput',
    ) &&
    JobsPlatformConfig.formStep(document, "avature", root)?.step === "next";
  await JobsAutomatic.advance({
    root,
    profile,
    setMessage,
    review: noticeOnly,
    ...(registering
      ? {
          action: "fill",
          stopBefore: registrationSubmit ? "submit" : undefined,
        }
      : jobsFormNavigation(
          "avature",
          root,
          registrationPage
            ? manualSubmitSettings(autofillSettings)
            : autofillSettings,
        )),
    fill: async (canProceed) => {
      if (registering && combinedRegistration)
        await fillRegistrationPasswords(
          root,
          reader,
          visiblePasswords(),
          accountSettings,
          canProceed,
        );
      else if (registering && registrationPage)
        await avatureAccount(
          accountSettings,
          autofillSettings,
          setMessage,
          ctx,
          { canProceed },
        );
      // Passwords are intentionally absent from the public field scan.
      const currentPasswords = visiblePasswords();
      if (
        registering &&
        (currentPasswords.length !== passwords.length ||
          (combinedRegistration && !registrationInputs(currentPasswords)) ||
          currentPasswords.some(
            (node) =>
              !node.value ||
              node.value !== currentPasswords[0].value ||
              !node.validity.valid,
          ))
      ) {
        await JobsFormPipeline.bind([professionalSite(profile, root)], {
          canProceed,
        });
        return {
          hold: "Incomplete registration",
          phase: "registration-incomplete",
        };
      }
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
