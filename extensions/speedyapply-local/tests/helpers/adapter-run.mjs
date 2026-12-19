import { build } from "esbuild";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";
import { fixtureAnswers, explicitReply } from "./fixture-provider.mjs";
import { readWithDependencies } from "./runtime-source.mjs";
import { installAnswerResolver } from "./answer-resolver.mjs";
import { JSDOM } from "jsdom";
import { format, parse } from "date-fns";
import { withQuestionTypes } from "./question-types.mjs";

// The real runtime (rules, controls, components, pipeline, run) and one
// adapter module in a page. An adapter's fill runs inside one run, exactly as
// its step does: bindings, then the rules, AI (a fixture reply) and review.
const read = (path) =>
  readWithDependencies(new URL("../../" + path, import.meta.url), "utf8");
const custom = await Promise.all(
  [
    "job-match-rules",
    "job-match",
    "answer-policy",
    "form-pipeline",
    "answer-memory",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) => read("src/custom/" + name + ".js")),
);
const shared = await Promise.all(
  [
    "profile-format",
    "dom-controls",
    "application-steps",
    "step-watcher",
    "answer-helpers",
    "response-capture",
  ].map((name) => read("source/content/shared/" + name + ".js")),
);
const adapters = new Map();

// Use the shipped initializer and its real imports. Only diagnostics are observed
// by the fixture. Named exports below are also called directly by legacy adapters.
const readers = new Script(
  (
    await build({
      stdin: {
        resolveDir: fileURLToPath(
          new URL("../../src/custom/", import.meta.url),
        ),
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
      initializePageActions(globalThis);
      initializeDomWait();
      initializeOptionMatch();
      initializeProfileAnswers();
      initializeReaders(globalThis, globalThis.recordedChoices);
      Object.assign(globalThis, {JobsControlFields, JobsPlatformConfig, JobsDOMWait,
        JobsPageActions, JobsOptionMatch, JobsProfileAnswers, JobsWorkdayControls,
        JobsAshbyControls, JobsGreenhouseControls, JobsIcimsControls, JobsShadowControls, JobsMenuControls});
    `,
      },
      platform: "browser",
      format: "iife",
      bundle: true,
      write: false,
      plugins: [
        {
          name: "fixture-diagnostics",
          setup(build) {
            build.onLoad({ filter: /[\\/]diagnostics\.js$/ }, () => ({
              contents:
                "export const JobsDiagnostics = globalThis.JobsDiagnostics;",
            }));
          },
        },
      ],
    })
  ).outputFiles[0].text,
);

export const profile = Object.freeze({
  profileName: "Fixture",
  nameData: {
    firstName: "Example",
    lastName: "Applicant",
    preferredName: false,
  },
  contactData: { email: "applicant@example.test", phoneNumber: "5550100" },
  addressData: {
    country: "United States",
    state: "Massachusetts",
    city: "Boston",
    line1: "1 Main St",
    postalCode: "02110",
  },
  educationData: [
    {
      school: "Example University",
      degree: "Bachelor's",
      fieldOfStudy: "Physics",
      startDate: "2021-09",
      endDate: "2025-05",
    },
  ],
  jobData: [],
  languageData: [],
  skillsData: [],
  websiteData: { websites: [] },
  employmentData: {
    eligibilityUS: true,
    sponsorship: false,
    gender: "Male",
    ethnicity: "Asian",
    veteran: false,
    disability: false,
  },
  resumeData: {},
});

export async function adapterPage(
  t,
  {
    site,
    html,
    url = "https://fixture.invalid/apply",
    saved = [],
    ai,
    replies = [],
    recordedChoices,
    waitCap = 400,
  } = {},
) {
  if (site && !adapters.has(site))
    adapters.set(site, await read("source/content/adapters/" + site + ".js"));
  const dom = new JSDOM("<!doctype html><body>" + html + "</body>", {
      url,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    }),
    w = dom.window,
    doc = w.document,
    lifecycle = new w.AbortController();
  t?.after(() => {
    lifecycle.abort();
    w.dispatchEvent(new w.Event("pagehide"));
    w.close();
  });
  const notes = [],
    traces = [],
    requests = [],
    phases = [];
  let active = profile;
  w.chrome = {
    runtime: {
      id: "test",
      sendMessage: withQuestionTypes(async (message) => {
        // The run checks the tab's bound Profile before and after writing.
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile: active } };
        if (message.type === "jobs:auto-answers") {
          requests.push(message);
          return {
            data: {
              answers: message.fields.map((field) =>
                ai
                  ? {
                      fieldId: field.fieldId,
                      ...(ai?.(field) || {
                        state: "needs_input",
                        reason: "fixture",
                      }),
                      source: "ai",
                      reason: "fixture",
                    }
                  : explicitReply(
                      w.JobsProfileAnswers,
                      field,
                      active,
                      replies,
                      [...message.fields, ...message.formDocument.fields],
                    ),
              ),
            },
          };
        }
        return {};
      }),
    },
  };
  w.JobsDiagnostics = {
    note: (type, node, detail) => notes.push({ type, node, detail }),
    trace: (node, entry) => traces.push({ node, ...entry }),
    perform: (operation, target, run) => run(),
  };
  Object.assign(w, { format, parse, recordedChoices });
  for (const code of [...custom, ...shared]) w.eval(code);
  readers.runInContext(dom.getInternalVMContext());
  w.jobsBindLifecycle(lifecycle.signal);
  installAnswerResolver(w, saved);
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
    configurable: true,
  });
  Object.assign(w, {
    jobsMountManualAnswerControls: async () => {},
    jobsReportJobTitle: async () => false,
    jobsSaveApplicationRecord: async () => {},
  });
  if (site) w.eval(adapters.get(site));
  // Real pages wait seconds for late options; fixtures settle at once.
  const wait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (check, options = {}) =>
    wait(check, {
      ...options,
      timeout:
        options.timeout == null ? null : Math.min(options.timeout, waitCap),
    });
  // One run whose fill is the given adapter function; resolves when the run ends.
  async function fill(
    run,
    {
      root = doc.querySelector("form") || doc.body,
      current = profile,
      action = "fill",
      selector,
    } = {},
  ) {
    active = current;
    return w.JobsAutomatic.advance({
      root,
      profile: current,
      action,
      selector,
      setMessage: (message) => phases.push(message),
      resolveAnswers: w.JobsAnswerResolver.resolve,
      fill: (canProceed) => run(w, canProceed),
    });
  }
  const value = (selector) => doc.querySelector(selector)?.value;
  const checked = (selector) =>
    [...doc.querySelectorAll(selector)]
      .filter((node) => node.checked)
      .map((node) => node.value);
  return { w, doc, fill, notes, traces, requests, phases, value, checked };
}
