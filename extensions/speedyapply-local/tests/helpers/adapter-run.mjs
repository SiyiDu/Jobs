import { formSource } from "./fixture.mjs";
import { explicitReply } from "./fixture-provider.mjs";
import { JSDOM } from "jsdom";
import { withQuestionTypes } from "./question-types.mjs";

// The real runtime (rules, controls, components, pipeline, run) and one
// adapter module in a page. An adapter's fill runs inside one run, exactly as
// its step does: bindings, then the rules, AI (a fixture reply) and review.
const adapters = new Map();
function adapterSource(site, { entries = [], start = [], doubles = {} } = {}) {
  const key = JSON.stringify([site, entries, start, doubles]);
  if (!adapters.has(key)) {
    adapters.set(
      key,
      formSource(
        [
          "source/content/shared/dom-controls.js",
          "source/content/shared/application-steps.js",
          "source/content/shared/response-capture.js",
          "source/content/routing.js",
          "job-match",
          "oracle-controls",
          "workday-controls",
          "ashby-controls",
          "shadow-controls",
          ...(site ? ["source/content/adapters/" + site + ".js"] : []),
          ...entries,
        ],
        {
          start: [...start, "initializeReviewPresenter", "initializeAiReview"],
          doubles: {
            "source/content/shared/dom-controls.js": [
              "jobsWaitForXPathNodes",
              "jobsUploadResume",
            ],
            "source/content/shared/application-steps.js": ["jobsAccountStep"],
            "automatic-fill": ["JobsAutomatic"],
            "control-content": ["JobsPageSession"],
            "form-pipeline": ["JobsFormPipeline"],
            "page-state": ["pageFacts"],
            "source/content/shared/answer-ui.js": [
              "jobsMountManualAnswerControls",
            ],
            "source/content/shared/runtime-messages.js": [
              "jobsReportJobTitle",
              "jobsSaveApplicationRecord",
            ],
            ...doubles,
          },
        },
      ),
    );
  }
  return adapters.get(key);
}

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
    ai,
    replies = [],
    modules,
    recordedChoices,
    operator = "person",
    waitCap = 400,
    boundProfile = profile,
  } = {},
) {
  const source = await adapterSource(site, modules);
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
  let active = boundProfile;
  w.chrome = {
    runtime: {
      id: "test",
      sendMessage: withQuestionTypes(async (message) => {
        // The run checks the tab's bound Profile before and after writing.
        if (message.type === "jobs:drafts") return { data: { items: [] } };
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
  w.recordedChoices = recordedChoices;
  w.eval(source);
  if (operator) w.JobsOperator.update({ mode: operator, epoch: "fixture" });
  w.jobsBindLifecycle(lifecycle.signal);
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
      current = boundProfile,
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
