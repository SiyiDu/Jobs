import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const directory = new URL("../src/custom/", import.meta.url);
// Only inert readers/components are loaded. No ATS route, network bridge,
// submission flow, AI request or page runtime is executed offline.
const entry = `
import { initializePageActions } from "./page-actions.js";
import { initializeDomWait } from "./dom-wait.js";
import { initializeOptionMatch } from "./option-match.js";
import { JobsProfileAnswers,initializeProfileAnswers } from "./profile-answers.js";
import { JobsControlFields, JobsPlatformConfig, initializeReaders } from "./readers.js";
initializePageActions({});
initializeDomWait();
initializeOptionMatch();
initializeProfileAnswers();
initializeReaders({});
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
