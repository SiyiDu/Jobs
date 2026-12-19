import { build } from "esbuild";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";
// Use the shipped initializer and its real imports. Only diagnostics are observed
// by the fixture. Named exports below are also called directly by legacy adapters.
const source = (
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../../src/custom/", import.meta.url)),
      contents: `
      import { initializeReaders, JobsControlFields, JobsPlatformConfig } from "./readers.js";
      import { initializeDomWait, JobsDOMWait } from "./dom-wait.js";
      import { initializePageActions, JobsPageActions } from "./page-actions.js";
      import { initializeOptionMatch, JobsOptionMatch } from "./option-match.js";
      import { initializeProfileAnswers, JobsProfileAnswers } from "./profile-answers.js";
      import { JobsWorkdayControls } from "./workday-controls.js";
      import { JobsAshbyControls } from "./ashby-controls.js";
      import { JobsGreenhouseControls } from "./greenhouse-controls.js";
      import { JobsIcimsControls } from "./icims-controls.js";
      import { JobsShadowControls } from "./shadow-controls.js";
      import { JobsMenuControls } from "./menu-controls.js";
      import { observeControls } from "./control-observations.js";
      observeControls(globalThis.JobsDiagnostics);
      import { pageSessionState, pageFacts, fillState, currentReceipt } from "./page-state.js";
      import { pageLifetime } from "./page-lifetime.js";
      initializePageActions();
      initializeDomWait();
      initializeOptionMatch();
      initializeProfileAnswers();
      initializeReaders(globalThis.recordedChoices);
      Object.assign(globalThis, {pageSessionState, pageFacts, fillState, currentReceipt, pageLifetime, JobsControlFields, JobsPlatformConfig, JobsDOMWait,
        JobsPageActions, JobsOptionMatch, JobsProfileAnswers, JobsWorkdayControls,
        JobsAshbyControls, JobsGreenhouseControls, JobsIcimsControls, JobsShadowControls, JobsMenuControls});
    `,
    },
    platform: "browser",
    format: "iife",
    bundle: true,
    write: false,
  })
).outputFiles[0].text;

const readers = new Script(source);
export function installReaders(window, dom) {
  if (dom) readers.runInContext(dom.getInternalVMContext());
  else window.eval(source);
}
