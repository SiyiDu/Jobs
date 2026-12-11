import { navigationAction } from "../../../src/custom/autofill-settings.js";
import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
  greenhousePastedResume,
  greenhouseResumeInput,
} from "../../../src/custom/greenhouse-hosted-form.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { jobsUploadResume } from "./dom-controls.js";
import { jobsTrackApplicationOnUnload } from "./response-capture.js";

export async function greenhouseHostedRunApplication({
  getProfile,
  setMessage,
  autofillSettings,
}) {
  const root = () => document.querySelector(greenhouseHostedRoot);
  await JobsFormPipeline.settled(root());
  const profile = await getProfile();
  jobsTrackApplicationOnUnload(
    greenhouseHostedSubmit,
    document.querySelector("h1")?.textContent?.trim() || document.title,
    location.href,
    location.origin,
    undefined,
    undefined,
    undefined,
    undefined,
    Boolean(autofillSettings.saveApplications),
  );
  return JobsAutomatic.advance({
    root: root(),
    profile,
    setMessage,
    action: navigationAction(autofillSettings, "submit"),
    stopBefore: "submit",
    selector: greenhouseHostedSubmit,
    fill: async (canProceed) => {
      await JobsFormPipeline.bind(
        [
          ["first_name", profile.nameData.firstName],
          ["last_name", profile.nameData.lastName],
          ["email", profile.contactData.email],
          ["phone", profile.contactData.phoneNumber],
        ].map(([name, answer]) => ({
          name,
          find: () => root()?.querySelector(`input[name="${name}"]`),
          answer,
        })),
        { canProceed },
      );
      return JobsFormPipeline.section(
        "resume",
        () => {
          const form = root();
          const input = /** @type {HTMLInputElement} */ (
            form?.querySelector(greenhouseResumeInput)
          );
          if (
            !input ||
            input.files?.length ||
            greenhousePastedResume(form) ||
            !profile.resumeData?.resumeBase64
          )
            return;
          jobsUploadResume(
            profile.resumeData,
            greenhouseResumeInput,
            false,
            form,
          );
          // Verify the native attachment. The sibling Cover Letter input and
          // decorative filename text are not evidence of a selected file.
          if (!input.files?.length)
            return { hold: "resume_upload_unconfirmed" };
        },
        { canProceed },
      );
    },
  });
}
