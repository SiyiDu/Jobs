import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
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
    action: autofillSettings.autoSubmit ? "submit" : "fill",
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
          const input = /** @type {HTMLInputElement} */ (
            root()?.querySelector('input[type="file"][name="resume"]')
          );
          if (
            !input ||
            input.files?.length ||
            !profile.resumeData?.resumeBase64
          )
            return;
          jobsUploadResume(
            profile.resumeData,
            'input[type="file"][name="resume"]',
            false,
            root(),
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
