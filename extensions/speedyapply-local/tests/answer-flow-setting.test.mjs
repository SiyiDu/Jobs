import test from "node:test";
import assert from "node:assert/strict";
import { popupPage, until } from "./helpers/popup-page.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch } from "../src/custom/job-match.js";
import { applicationRun } from "../src/custom/application-run.js";
initializeJobMatchRules();
initializeJobMatch();

test("the popup keeps the new answer path off by default and saves it for one platform beside the other preferences", async () => {
  let settings = {
    autofillSettings: { autoSubmit: false, autoStart: true },
    other: "retained",
  };
  const h = popupPage(async () => ({ error: "No job selected" }), {
    get: async () => ({ settings: structuredClone(settings) }),
    set: async (values) => {
      settings = structuredClone(values.settings);
    },
  });
  try {
    await h.openTool("新答题流程（试用）");
    const control = () => h.w.document.querySelector('input[role="switch"]');
    await until(() => control() && !control().disabled);
    assert.equal(control().checked, false);
    control().click();
    await until(
      () => settings.autofillSettings.answerFlow?.workday === "direct",
    );
    assert.equal(settings.autofillSettings.autoStart, true);
    assert.equal(settings.autofillSettings.autoSubmit, false);
    assert.equal(settings.other, "retained");
    await until(() => control() && !control().disabled && control().checked);
    control().click();
    await until(() => !("workday" in settings.autofillSettings.answerFlow));
    assert.deepEqual(h.errors, []);
  } finally {
    h.close();
  }
});

const posting =
  "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/Intern_R1/apply/applyManually";
const next =
  "https://other.wd1.myworkdayjobs.com/en-US/ext/job/Remote/Analyst_R2/apply";

test("an application keeps the answer path chosen when it started; a later change applies to the next application", async () => {
  const values = new Map();
  globalThis.chrome = {
    storage: {
      session: {
        get: async () => ({}),
        getKeys: async () => [],
        remove: async () => {},
      },
      local: {
        get: async (key) =>
          values.has(key) ? { [key]: structuredClone(values.get(key)) } : {},
        set: async (entries) => {
          for (const [key, value] of Object.entries(entries))
            values.set(key, structuredClone(value));
        },
        remove: async (key) => void values.delete(key),
      },
    },
    tabs: {
      onCreated: { addListener() {} },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
      query: async () => [],
      sendMessage: async () => {},
      get: async () => ({}),
    },
  };
  const choose = (flow) =>
    values.set("settings", { autofillSettings: { answerFlow: flow } });
  // The usual path is not written into the application.
  await applicationRun(1, posting, "start");
  assert.equal(
    "answerFlow" in (await applicationRun(1, posting, "read")),
    false,
  );
  assert.equal("answerFlow" in values.get("jobsApplicationRun:1"), false);
  // Chosen before the start: the start says so, and so does every later read.
  choose({ workday: "direct", lever: "rules" });
  const started = await applicationRun(2, posting, "start");
  assert.deepEqual(started.answerFlow, { workday: "direct" });
  choose({});
  await applicationRun(2, posting, "pause");
  await applicationRun(2, posting, "resume");
  assert.deepEqual((await applicationRun(2, posting, "read")).answerFlow, {
    workday: "direct",
  });
  // Another employer in the same tab is another application.
  await applicationRun(2, next, "start");
  assert.equal("answerFlow" in (await applicationRun(2, next, "read")), false);
  // The application already running without it does not switch midway.
  choose({ workday: "direct" });
  await applicationRun(1, posting, "pause");
  await applicationRun(1, posting, "resume");
  assert.equal(
    "answerFlow" in (await applicationRun(1, posting, "read")),
    false,
  );
});
