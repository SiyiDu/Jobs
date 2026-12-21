import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const directory = new URL("../src/custom/", import.meta.url);
// Only inert readers/components are loaded. No ATS route, network bridge,
// submission flow, AI request or page runtime is executed offline.
const entry = `
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsControlFields, observeFormControls } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";

observeFormControls(document);
Object.assign(globalThis,{ JobsControlFields, JobsPlatformConfig, JobsProfileAnswers });
`;
const bundle = await build({
  stdin: {
    contents: entry,
    resolveDir: fileURLToPath(directory),
    sourcefile: "offline-readers.js",
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
});
export const readerSource = bundle.outputFiles[0].text;
