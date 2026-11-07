import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const directory = new URL("../src/custom/", import.meta.url);
// Only inert readers/components are loaded. No ATS route, network bridge,
// submission flow, AI request or page runtime is executed offline.
export const readerModules = [
  "repro-case",
  "page-actions",
  "aria-controls",
  "oracle-controls",
  "tesla-controls",
  "text-date-controls",
  "dom-wait",
  "option-match",
  "profile-answers",
  "ashby-controls",
  "platform-config",
  "control-fields",
  "greenhouse-controls",
  "workday-controls",
  "icims-controls",
  "successfactors-controls",
  "menu-controls",
  "legacy-select-controls",
  "ats-choice-controls",
  "shadow-controls",
  "tag-controls",
  "disclosure-controls",
];
// Bundle the maintained ES modules with their real live imports. Initializers
// are explicit: importing the graph never starts the online application flow.
const entry =
  readerModules
    .map((name, index) => `import * as reader${index} from './${name}.js';`)
    .join("\n") +
  "\n" +
  readerModules
    .map(
      (_, index) =>
        `for(const [name,initialize] of Object.entries(reader${index}))if(name.startsWith('initialize'))initialize();`,
    )
    .join("\n") +
  "\nglobalThis.JobsReproCase=reader0.JobsReproCase;\n" +
  `globalThis.JobsControlFields=reader${readerModules.indexOf("control-fields")}.JobsControlFields;` +
  `globalThis.JobsPlatformConfig=reader${readerModules.indexOf("platform-config")}.JobsPlatformConfig;` +
  `globalThis.JobsProfileAnswers=reader${readerModules.indexOf("profile-answers")}.JobsProfileAnswers;`;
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
