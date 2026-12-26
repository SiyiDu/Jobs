import { JobsPageActions } from "./page-actions.js";
import { JobsPlatformConfig } from "./platform-config.js";
export function jobsPdfFileFromBase64(base64, fileName) {
  const decoded = atob(base64),
    bytes = Array(decoded.length);
  for (let index = 0; index < decoded.length; index++)
    bytes[index] = decoded.charCodeAt(index);
  const blob = new Blob([new Uint8Array(bytes)], { type: `application/pdf` });
  return new File([blob], fileName, { type: `application/pdf` });
}
export function uploadPdf(
  input,
  file,
  current = () => true,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    signal = /** @type {AbortSignal} */ (undefined),
  } = {},
) {
  if (!JobsPageActions.allowed()) return null;
  if (input) {
    const run = () => {
      if (!current()) return null;
      // A site may wait for a previous save before calling run. Never
      // replace a selection made before or during that wait.
      if (input.files?.length)
        return input.files.length === 1 && input.files[0] === file
          ? input
          : null;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      JobsPageActions.dispatch(input, new Event(`input`, { bubbles: true }));
      JobsPageActions.dispatch(input, new Event(`change`, { bubbles: true }));
      return input;
    };
    const upload = JobsPlatformConfig.detect(input.ownerDocument).upload;
    return upload ? upload(input, run, { file, canProceed, signal }) : run();
  }
}
