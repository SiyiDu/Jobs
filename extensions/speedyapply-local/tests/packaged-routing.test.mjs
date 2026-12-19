import { careerPostingHint } from "../source/configuration.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { readModule } from "./helpers/module-source.mjs";
import { memoryFixture, storage } from "./helpers/account-memory.mjs";
import { initializeJobMatchRules } from "../src/custom/job-match-rules.js";
import { initializeJobMatch, JobsJobMatch } from "../src/custom/job-match.js";
initializeJobMatchRules();
initializeJobMatch();
import { parse } from "@babel/parser";
import { JSDOM } from "jsdom";
import { nativePackage } from "./helpers/native-package.mjs";
import { receiptMatches } from "../src/custom/receipt-sites.js";
import { updateDraftJournal } from "../src/custom/draft-journal.js";
import { hostedForm } from "./helpers/greenhouse-hosted-fixture.mjs";

const entries = [
  ["avature", null],
  ["workday", "https://fixture.myworkdayjobs.com/apply"],
  ["greenhouse", "https://job-boards.greenhouse.io/fixture/jobs/123"],
  ["lever", "https://jobs.lever.co/fixture/123/apply"],
  ["successfactors", "https://fixture.successfactors.com/apply"],
  ["icims", "https://fixture.icims.com/jobs/123"],
  ["workable", "https://apply.workable.com/fixture/j/123/apply"],
  ["rippling", "https://ats.rippling.com/fixture/jobs/123"],
  ["breezy", "https://fixture.breezy.hr/p/123"],
  ["jazzhr", "https://fixture.applytojob.com/apply/123/Engineer"],
  ["ashby", "https://jobs.ashbyhq.com/fixture/123/application"],
  [
    "smartrecruiters",
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/123",
  ],
  ["paylocity", "https://recruiting.paylocity.com/Recruiting/Jobs/Details/123"],
  ["freshteam", "https://fixture.freshteam.com/jobs/123/engineer"],
  ["dover", "https://app.dover.com/apply/fixture/123"],
  ["pinpoint", "https://fixture.pinpointhq.com/postings/123"],
  ["comeet", "https://www.comeet.co/jobs/fixture/123/apply"],
  ["gusto", "https://jobs.gusto.com/postings/fixture/applicants/new"],
  ["polymer", "https://jobs.polymer.co/fixture/123#apply"],
  ["adp", "https://workforcenow.adp.com/mascsr/default?jobId=123"],
  ["jobvite", "https://jobs.jobvite.com/fixture/job/123/apply"],
  ["ultipro", "https://recruiting.ultipro.com/apply"],
  ["tesla", "https://www.tesla.com/careers/search/job/apply/123"],
  ["tiktok", "https://lifeattiktok.com/search/123"],
  ["eightfold", "https://fixture.eightfold.ai/careers?pid=123"],
  ["seek", "https://www.seek.com.au/job/123/apply"],
  ["bamboohr", "https://fixture.bamboohr.com/careers/123"],
  ["phenom", null],
  ["dayforce", "https://fixture.dayforcehcm.com/apply"],
  ["indeed", "https://smartapply.indeed.com/fixture"],
  [
    "oracle",
    "https://fixture.oraclecloud.com/hcmUI/CandidateExperience/en/sites/fixture/job/123/apply",
  ],
];
const profile = {
  profileName: "Fixture",
  nameData: { firstName: "Example", lastName: "Applicant" },
  contactData: { email: "example@example.invalid", phoneNumber: "5550100" },
  addressData: {},
  websiteData: { websites: [] },
  resumeData: {},
  employmentData: {},
  jobData: [],
  educationData: [],
  languageData: [],
  skillsData: [],
};

async function fixture(
  t,
  {
    html = "",
    url = "https://fixture.invalid/",
    embedded = false,
    recovery = false,
    enabled = true,
    saveApplications = false,
    applied = false,
    autoStart = true,
    autoClickNextPage = false,
    fromJobs = true,
    initialRun = "",
    setup = () => {},
  } = {},
) {
  const directory =
    process.env.JOBS_ROUTING_PACKAGE_DIR || (await nativePackage()).stage;
  const source = await fs.readFile(
    directory + "/custom/runtime-bundle.js",
    "utf8",
  );
  const ast = parse(source);
  const body = ast.program.body.find(
    (node) =>
      node.type === "ExpressionStatement" &&
      node.expression.callee?.type === "ArrowFunctionExpression",
  )?.expression.callee.body;
  assert(body, "packaged content IIFE exists");
  assert(
    body.body.some(
      (node) =>
        node.type === "FunctionDeclaration" &&
        node.id.name === "jobsRunAdapter",
    ),
    "packaged functions retain their names",
  );
  // Expose references only; execute every packaged initializer and startup body unchanged.
  const probe =
    "globalThis.packagedJobs={jobsAdapterRoutes,jobsRunAdapter,lifecycle,JobsPageSession,JobsPlatformConfig,JobsDiagnostics,JobsDOMWait};";
  const instrumented =
    source.slice(0, body.end - 1) + probe + source.slice(body.end - 1);
  const dom = new JSDOM(
    embedded ? "<iframe></iframe>" : "<!doctype html><body>" + html,
    {
      url: embedded ? "https://careers.fixture.test/jobs/123" : url,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  if (embedded) dom.window.document.querySelector("iframe").src = url;
  const w = embedded ? dom.window.frames[0] : dom.window,
    listeners = [],
    sent = [];
  let runState = initialRun,
    entered = false,
    continuedEntry = false;
  t.after(async () => {
    w.dispatchEvent(new w.Event("pagehide"));
    w.packagedJobs?.JobsDiagnostics.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
  });
  if (embedded) w.document.write("<!doctype html><body>" + html);
  w.__jobsRecoveryStart = recovery;
  w.TextEncoder = TextEncoder;
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  w.chrome = {
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      id: "fixture-extension",
      getManifest: () => ({ version: "fixture" }),
      getURL: (path) => "https://fixture.invalid/" + path,
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const index = listeners.indexOf(fn);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
      sendMessage: async (message) => {
        sent.push(message);
        if (message.type === "getAutofillConfig")
          return {
            data: {
              enabled,
              autofillSettings: {
                autoStart,
                autoClickNextPage,
                autoSubmit: false,
                saveApplications,
                saveResponses: false,
              },
              accountSettings: {},
            },
          };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture-profile", profile } };
        if (message.type === "jobs:application-run") {
          if (message.action === "read")
            return { data: { state: runState, fromJobs, entered } };
          if (message.action === "enter") {
            const ok = !entered;
            entered = true;
            return { data: { ok } };
          }
          if (message.action === "continue-entry") {
            const ok = !continuedEntry;
            continuedEntry = true;
            return { data: { ok } };
          }
          runState = { start: "started", pause: "paused", resume: "started" }[
            message.action
          ];
          for (const listener of [...listeners])
            listener(
              { type: "jobs:application-run-changed", state: runState },
              { id: "fixture-extension" },
              () => {},
            );
          return { data: { state: runState } };
        }
        if (message.type === "jobs:application-status")
          return { data: { applied, confirmed: false } };
        if (message.type === "jobs:availability-observe")
          return { state: "pending" };
        if (message.type === "saveApplication") return { ok: true };
        if (message.type === "jobs:operator-read")
          return { state: { mode: "person", epoch: "fixture", since: 1 } };
        if (message.type === "jobs:removal-check")
          return { data: { removed: false } };
        if (message.type === "jobs:drafts" && message.action === "read")
          return { data: updateDraftJournal(null, []) };
        if (
          [
            "jobs:applied-status-observed",
            "jobs:submitted-notice-observed",
          ].includes(message.type)
        )
          return { data: { ok: true, state: "confirmed" } };
        return { data: {} };
      },
    },
  };
  setup(w);
  w.eval(instrumented);
  const inspect = () => {
    let reply;
    for (const listener of listeners)
      listener(
        { type: "jobs:control-inspect" },
        { id: "fixture-extension" },
        (value) => {
          reply = value;
        },
      );
    assert(!reply?.error, reply?.error);
    return reply.data;
  };
  const command = (action) =>
    new Promise((resolve) => {
      const id = sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.id;
      for (const listener of [...listeners])
        listener(
          { type: "jobs:status-command", id, action },
          { id: "fixture-extension" },
          resolve,
        );
    });
  const notifyRun = (state) => {
    runState = state;
    for (const listener of [...listeners])
      listener(
        { type: "jobs:application-run-changed", state },
        { id: "fixture-extension" },
        () => {},
      );
  };
  return { w, api: w.packagedJobs, inspect, sent, command, notifyRun };
}

for (const autoClickNextPage of [false, true]) {
  test(`packaged Avature pipeline chooses the matching upload-later link with autoClickNextPage=${autoClickNextPage}`, async (t) => {
    const url =
      "https://intuit.avature.net/en_US/externalCareers/JobApplication?pipelineId=456";
    const clicks = [];
    const h = await fixture(t, {
      url,
      initialRun: "started",
      autoClickNextPage,
      html: `<form id="submitForm" class="form form--login">
      <input id="username" name="username" autocomplete="off" required>
      <input id="password" name="password" autocomplete="off" type="password" required>
      <button type="submit" id="login" name="login">Log in</button></form>
      <a id="methodButton--file" role="button">My Computer</a>
      <a role="button" id="methodButton--later" class="uploadResumeTriggerLater" href="Register?pipelineId=456">Without Resume</a>`,
      setup(w) {
        w.document.addEventListener("click", (e) => {
          e.preventDefault();
          clicks.push(e.target.id);
        });
      },
    });
    assert(
      await h.api.JobsDOMWait.until(
        () =>
          autoClickNextPage
            ? clicks.length
            : h.sent.some((m) => m.phase === "choose-application-method"),
        { timeout: 4000 },
      ),
    );
    assert.deepEqual(clicks, autoClickNextPage ? ["methodButton--later"] : []);
    assert.equal(
      h.sent.filter((m) => m.action === "continue-entry").length,
      Number(autoClickNextPage),
    );
    assert(
      !h.sent.some((m) =>
        ["jobs:tab-profile", "jobs:sign-in-memory"].includes(m.type),
      ),
    );
    assert(
      [...h.w.document.querySelectorAll("input")].every((node) => !node.value),
    );
  });
}

test("packaged Avature chooser reports registration progress without exposing a form or starting a login", async (t) => {
  const url =
    "https://jobs.siemens.com/en_US/externaljobs/ApplicationMethods?folderId=123";
  const backend = memoryFixture();
  backend.sender.url = url;
  const clicks = [];
  const h = await fixture(t, {
    url,
    initialRun: "started",
    autoClickNextPage: true,
    html: `<form id="submitForm" class="form form--login">
    <input id="username" autocomplete="username">
    <input id="password" autocomplete="current-password" type="password">
    <button type="submit" id="login" name="login">Log in</button></form>
    <button id="methodButton--file">Upload file</button>
    <a role="button" id="methodButton--later" class="uploadResumeTriggerLater" href="Register?folderId=123&amp;ste_sid=test">Self-complete</a>`,
    setup(w) {
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (message) =>
        message.type === "jobs:sign-in-memory"
          ? { data: await backend.act(message.action, message) }
          : send(message);
      w.document.addEventListener("click", (event) => {
        event.preventDefault();
        clicks.push(event.target.id);
      });
    },
  });
  const status = () =>
    h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert(
    await h.api.JobsDOMWait.until(
      () => status()?.phase === "opening-registration",
      { timeout: 5000 },
    ),
  );
  assert.deepEqual(clicks, ["methodButton--later"]);
  assert.equal(status().canFill, false);
  const page = h.inspect();
  assert.equal(page.phase, "opening-registration");
  assert.equal(page.fields.length, 0);
  assert.deepEqual([...page.actions], ["inspect"]);
});

test("reloaded Workday preserves the current step, follows Review and records the actual final click", async (t) => {
  const posting =
    "https://fixture.wd1.myworkdayjobs.com/en-US/search/job/City/Engineer_R123";
  const local = storage(),
    session = storage(),
    records = [];
  let page;
  const worker = vm.createContext({
    URL,
    JobsJobMatch,
    chrome: {
      storage: { local, session },
      tabs: {
        sendMessage: async () => ({
          url: page.location.href,
          quote: page.packagedJobs.JobsPlatformConfig.submittedNotice(
            page.document,
          )?.quote,
        }),
      },
    },
    JobsSync: { record: async (...args) => records.push(args) },
  });
  vm.runInContext(
    await readModule(
      new URL("../source/applied-status-background.js", import.meta.url),
      "utf8",
    ),
    worker,
  );
  const h = await fixture(t, {
    setup(w) {
      page = w;
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (message) => {
        if (message.type === "saveApplication") {
          // Feed the adapter's actual message into the same durable attempt writer
          // used by JobsSync, then verify the real receipt attribution below.
          await worker.rememberSubmitAttempt(
            7,
            message.jobLink,
            "actual-final-click",
          );
        }
        if (message.type === "jobs:submitted-notice-observed") {
          const data = await worker.recordSubmittedNotice(message, {
            documentId: "same-spa-document",
            frameId: 0,
            tab: { id: 7 },
          });
          await send(message);
          return { data };
        }
        return send(message);
      };
    },
    url: posting + "/apply/applyManually",
    recovery: true,
    saveApplications: true,
    initialRun: "started",
    html: `<div data-automation-id="ApplyFlowPage"><h3>Engineer</h3><section data-automation-id="applyFlowVoluntaryDisclosuresPage"><label>Existing answer<input required value="Kept by the person"></label></section><button data-automation-id="pageFooterNextButton">Save and Continue</button><div hidden data-automation-id="applyFlowReviewPage">Hidden review template</div></div>`,
  });
  const until = (read) => h.api.JobsDOMWait.until(read, { timeout: 5000 });
  const phase = () =>
    h.sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.phase;
  const attempts = () =>
    h.sent.filter(
      (m) =>
        m.type === "saveApplication" && m.jobsSyncProof === "submit_attempt",
    );
  assert(
    await until(() => phase() === "ready-next"),
    JSON.stringify(h.sent.filter((m) => m.type === "jobs:panel-status")),
  );
  assert.equal(h.w.document.querySelector("input").value, "Kept by the person");
  assert.equal(attempts().length, 0);
  h.w.document.querySelector("button").click();
  assert.equal(
    attempts().length,
    0,
    "Next beside a hidden Review template is not a submission",
  );
  h.w.document
    .querySelector('[data-automation-id="applyFlowVoluntaryDisclosuresPage"]')
    .remove();
  const review = h.w.document.querySelector(
    '[data-automation-id="applyFlowReviewPage"]',
  );
  review.hidden = false;
  review.textContent = "Review";
  h.w.document.querySelector("button").textContent = "Submit";
  assert(
    await until(() => phase() === "ready-submit"),
    "the current Review must replace the previous step's state: " +
      JSON.stringify(h.sent.filter((m) => m.type === "jobs:panel-status")),
  );
  assert.equal(
    h.sent.some(
      (m) => m.type === "jobs:panel-status" && m.phase === "plugin-error",
    ),
    false,
    "a successful step cannot pass by masking an earlier error",
  );
  h.w.document.querySelector("button").click();
  assert(await until(() => attempts().length === 1));
  assert.equal(attempts()[0].jobLink, posting);
  assert.equal((await worker.readSubmitAttempt(7)).jobUrl, posting);
  // Chrome clears session storage on extension reload. Attribution must survive.
  for (const key of Object.keys(session.values)) delete session.values[key];
  h.w.history.pushState({}, "", "/en-US/search/jobTasks/completed/application");
  h.w.document.body.innerHTML =
    '<div role="dialog"><h2>Application Submitted</h2><p>You have no more tasks.</p><button>Return to Home</button></div>';
  assert(
    await until(() =>
      h.sent.some((m) => m.type === "jobs:submitted-notice-observed"),
    ),
  );
  assert(await until(() => phase() === "confirmed"));
  assert.equal(
    attempts().length,
    1,
    "receipt handling cannot repeat submission",
  );
  assert.equal(records.length, 1);
  assert.equal(records[0][0].jobLink, posting);
  assert.equal(records[0][1].proof, "ats_confirmation");
  assert.equal((await worker.readSubmitAttempt(7)).confirmed, true);
});

test("packaged runtime enters an employer-hosted Greenhouse form by structure", async (t) => {
  const h = await fixture(t, {
    url: "https://www.rubrik.com/company/careers/departments/job.123?gh_jid=123",
    html: hostedForm,
  });
  assert(
    await h.api.JobsDOMWait.until(
      () => h.w.document.getElementById("first_name").value === "Example",
      { timeout: 5000 },
    ),
  );
  assert.equal(h.api.JobsPlatformConfig.detect(h.w.document).id, "greenhouse");
  assert.equal(h.w.document.querySelector("input[name=search]").value, "");
  assert(h.sent.some((m) => m.type === "jobs:tab-profile"));
});

for (const [fromJobs, autoStart, automatic] of [
  [false, true, false],
  [true, true, true],
  [true, false, false],
]) {
  test(`packaged entry respects Jobs opener=${fromJobs} and autoStart=${autoStart}`, async (t) => {
    let clicks = 0;
    const h = await fixture(t, {
      url: "https://jobs.lever.co/fixture/123",
      fromJobs,
      autoStart,
      html: '<a data-qa="show-page-apply" href="/fixture/123/apply">Apply</a>',
      setup: (w) =>
        (w.document.querySelector("a").onclick = (event) => {
          event.preventDefault();
          clicks++;
        }),
    });
    const until = (check) => h.api.JobsDOMWait.until(check, { timeout: 3000 });
    assert(
      await until(() =>
        h.sent.some(
          (m) =>
            m.type === "jobs:panel-status" &&
            m.phase === (automatic ? "opening-application" : "ready-to-start"),
        ),
      ),
    );
    assert.equal(clicks, automatic ? 1 : 0);
    assert.equal(
      h.sent.some((m) => m.type === "jobs:tab-profile"),
      false,
      "entry has no Profile/form run",
    );
    assert.equal(
      h.sent.filter((m) => m.type === "jobs:panel-status").at(-1).canFill,
      false,
    );
    if (!automatic) {
      assert.equal((await h.command("start")).ok, true);
      assert(await until(() => clicks === 1));
    }
    assert.equal((await h.command("pause")).ok, true);
    assert(
      await until(
        () =>
          h.sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.phase ===
          "paused",
      ),
    );
    assert.equal((await h.command("resume")).ok, true);
    assert(
      await until(
        () =>
          h.sent.filter((m) => m.type === "jobs:panel-status").at(-1)?.phase ===
          "entry-claimed",
      ),
    );
    assert.equal(clicks, 1, "resume cannot repeat Apply");
  });
}

for (const autoClickNextPage of [false, true]) {
  test(`Dayforce hands the chooser to the right actor with autoClickNextPage=${autoClickNextPage}`, async (t) => {
    const detail =
      "https://jobs.dayforcehcm.com/en-US/fixture/candidateportal/jobs/123";
    const choice = detail + "/apply?flowSelection=true";
    const form = detail + "/apply/manualApplication?applicationSource=Manual";
    let applyClicks = 0,
      guestClicks = 0,
      accountClicks = 0;
    const showForm = (w) => {
      w.history.pushState({}, "", form);
      w.document.body.innerHTML = `<main test-id="manual-application-dayforce-jobs">
        <label>First Name <input id="jobPostingApplication_personalInfo_firstName" required></label>
        <label>Resume <input type="file" id="jobPostingApplication_files_resume"></label>
      </main>`;
    };
    const h = await fixture(t, {
      url: detail,
      fromJobs: true,
      autoClickNextPage,
      html: '<button type="button" test-id="apply-button">Apply</button>',
      setup: (w) => {
        w.document.querySelector("button").onclick = () => {
          applyClicks++;
          w.history.pushState({}, "", choice);
          w.document.body.innerHTML = `
            <button type="button" test-id="apply-without-account" hidden>Apply without an Account</button>
            <button type="button" test-id="apply-without-account" disabled>Apply without an Account</button>
            <button type="button" test-id="apply-without-account" id="guest">Apply without an Account</button>
            <button type="button" id="sign-in">Sign In</button><a id="register" href="#">Create one now.</a>`;
          w.document.getElementById("guest").onclick = () => {
            guestClicks++;
            showForm(w);
          };
          for (const id of ["sign-in", "register"])
            w.document.getElementById(id).onclick = () => accountClicks++;
        };
      },
    });
    const until = (check) => h.api.JobsDOMWait.until(check, { timeout: 3000 });
    if (!autoClickNextPage) {
      const status = await until(() =>
        h.sent.find((m) => m.phase === "choose-application-method"),
      );
      assert(status, "the chooser gives an explicit handoff");
      assert.equal(status.canFill, false);
      assert.equal(guestClicks, 0);
      assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
      h.w.document.getElementById("guest").click();
    }
    assert(
      await until(() => h.sent.some((m) => m.phase === "ready-submit")),
      "the guest form finishes autofill",
    );
    assert.equal(
      h.w.document.getElementById(
        "jobPostingApplication_personalInfo_firstName",
      ).value,
      "Example",
    );
    assert.equal(h.w.location.href, form);
    assert.equal(applyClicks, 1);
    assert.equal(guestClicks, 1);
    assert.equal(accountClicks, 0);
    assert.equal(
      h.sent.filter(
        (m) =>
          m.type === "jobs:application-run" && m.action === "continue-entry",
      ).length,
      Number(autoClickNextPage),
    );
  });
}

test("packaged same-URL entry expansion starts the form after the one Apply click", async (t) => {
  let clicks = 0;
  const h = await fixture(t, {
    url: "https://fixture.bamboohr.com/careers/123",
    fromJobs: true,
    html: '<button data-bi-id="careers-site-apply-button">Apply</button>',
    setup: (w) =>
      (w.document.querySelector("button").onclick = () => {
        clicks++;
        w.document.body.innerHTML =
          '<button data-bi-id="careers-site-view-description-button">查看职位描述</button><form id="job-application-form"><label>First Name<input id="firstName"></label></form>';
      }),
  });
  assert(
    await h.api.JobsDOMWait.until(
      () => h.sent.some((m) => m.type === "jobs:tab-profile"),
      { timeout: 3000 },
    ),
    JSON.stringify({
      clicks,
      statuses: h.sent.filter((m) => m.type === "jobs:panel-status"),
    }),
  );
  assert.equal(clicks, 1);
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.sent.some(
          (m) => m.type === "jobs:panel-status" && m.phase === "ready-submit",
        ),
      { timeout: 4000 },
    ),
    JSON.stringify(h.sent.filter((m) => m.type === "jobs:panel-status")),
  );
  assert.equal(h.w.document.querySelector("#firstName").value, "Example");
});

test("packaged iCIMS iframe can open its entry without the top document holding the button", async (t) => {
  let clicks = 0;
  const h = await fixture(t, {
    url: "https://example.icims.com/jobs/123/engineer/job?in_iframe=1",
    fromJobs: true,
    embedded: true,
    html: '<a href="/jobs/123/engineer/login">Apply for this job online</a>',
    setup: (w) =>
      (w.document.querySelector("a").onclick = (event) => {
        event.preventDefault();
        clicks++;
      }),
  });
  assert(await h.api.JobsDOMWait.until(() => clicks === 1, { timeout: 3000 }));
  assert.notEqual(h.w, h.w.top);
});

for (const url of [
  "https://careers.fixture.test/jobs/123?icims=1&lang=en-us",
  "https://jobs.fixture.test/careers-home/jobs/123",
])
  test(`packaged iCIMS career site entry clicks only the visible Apply for the same requisition at ${url}`, async (t) => {
    const target = "https://careers-fixture.icims.com/jobs/123/login";
    const links = `<a id="link-apply" data-copy="lookalike" href="${target.replace(".com", ".com.example.test")}">Apply</a>
    <a id="link-apply" data-copy="wrong-job" href="${target.replace("123", "456")}">Apply</a>
    <a id="link-apply" data-copy="hidden" href="${target}" hidden>Apply</a>
    <a id="link-apply" data-copy="visible" href="${target}">Apply</a>`;
    const clicked = [];
    const h = await fixture(t, {
      url,
      html: links,
      fromJobs: true,
      setup(w) {
        for (const link of w.document.querySelectorAll("a"))
          link.addEventListener("click", (event) => {
            event.preventDefault();
            clicked.push(link.dataset.copy);
          });
      },
    });
    assert(
      await h.api.JobsDOMWait.until(
        () => h.sent.some((message) => message.phase === "opening-application"),
        { timeout: 3000 },
      ),
    );
    assert.deepEqual(clicked, ["visible"]);
    assert.deepEqual(
      h.sent
        .filter((message) => message.action === "enter")
        .map((message) => message.entryTarget),
      [target],
    );
    assert(!h.sent.some((message) => message.type === "jobs:tab-profile"));

    const unrelated = await fixture(t, {
      url,
      html: links.replaceAll(`href="${target}"`, 'href="/apply"'),
      fromJobs: true,
    });
    assert.equal(
      unrelated.api.jobsAdapterRoutes
        .find((route) => route.id === "icims")
        .pattern.test(url),
      false,
    );
    assert(!unrelated.sent.some((message) => message.action === "enter"));
  });

test("packaged iCIMS receipt observes the current posting's visible frame without entering Apply", async (t) => {
  const url =
    "https://example.icims.com/jobs/123/engineer/job?mode=submit_apply";
  const h = await fixture(t, {
    url,
    fromJobs: true,
    initialRun: "started",
    recovery: true,
    html: `<iframe id="icims_content_iframe" src="${url.replace("123", "456")}&amp;in_iframe=1"></iframe>`,
  });
  const frame = h.w.document.querySelector("iframe");
  const receipt =
    '<div class="iCIMS_JobContent"><div class="iCIMS_SuccessMessage" hidden>\uE084 <font>Your application was submitted successfully. Thank you for applying.</font></div></div>';
  const renderReceipt = () => {
    frame.contentDocument.write(receipt);
    frame.contentDocument.close();
  };
  const observations = () =>
    h.sent.filter((m) => m.type === "jobs:applied-status-observed");
  const statuses = () => h.sent.filter((m) => m.type === "jobs:panel-status");
  renderReceipt();
  frame.contentDocument.querySelector("[hidden]").hidden = false;
  frame.dispatchEvent(new h.w.Event("load"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    observations().length,
    0,
    "the frame belongs to another posting",
  );

  frame.src = url + "&in_iframe=1";
  renderReceipt();
  frame.dispatchEvent(new h.w.Event("load"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    observations().length,
    0,
    "a URL and hidden template prove nothing",
  );
  frame.contentDocument.querySelector("[hidden]").hidden = false;

  assert(
    await h.api.JobsDOMWait.until(
      () => statuses().at(-1)?.phase === "confirmed",
    ),
  );
  assert.equal(observations().length, 1);
  assert.equal(observations()[0].url, url);
  assert.equal(
    observations()[0].quote,
    "Your application was submitted successfully.",
  );
  assert.equal(statuses().at(-1).canFill, false);
  assert.equal(statuses().at(-1).submissionUrl, url);
  assert(
    !h.sent.some((m) =>
      [
        "getAutofillConfig",
        "jobs:tab-profile",
        "jobs:application-run",
        "saveApplication",
      ].includes(m.type),
    ),
  );
});

for (const recovery of [false, true]) {
  for (const enabled of [false, true]) {
    test(`packaged Greenhouse iframe receipt syncs on ${recovery ? "extension recovery" : "startup"} with autofill ${enabled ? "enabled" : "disabled"}`, async (t) => {
      const url =
        "https://job-boards.greenhouse.io/embed/job_app/confirmation?for=fixture&token=123";
      const h = await fixture(t, {
        url,
        html: "<h1>Submit resume. Check!</h1><p>We will review your resume.</p>",
        embedded: true,
        recovery,
        enabled,
        saveApplications: true,
        applied: true,
      });
      assert.notEqual(h.w, h.w.top);
      assert(
        await h.api.JobsDOMWait.until(
          () =>
            h.sent.some(
              (m) => m.type === "jobs:panel-status" && m.phase === "confirmed",
            ),
          { timeout: 3000 },
        ),
      );
      const saved = h.sent.filter((m) => m.type === "saveApplication");
      assert.equal(saved.length, 1);
      assert.equal(
        saved[0].jobLink,
        "https://job-boards.greenhouse.io/fixture/jobs/123",
      );
      assert.equal(saved[0].jobsSyncProof, "ats_confirmation");
      assert.equal(saved[0].jobTitle, "");
      const status = h.sent
        .filter((m) => m.type === "jobs:panel-status")
        .at(-1);
      assert.equal(status.text, "投递成功");
      assert.equal(status.documentUrl, url);
      assert.equal(status.canFill, false);
      assert.equal(
        h.sent.some((m) =>
          [
            "jobs:tab-profile",
            "jobs:control-register",
            "jobs:submission-prepare",
            "jobs:submission-observed",
          ].includes(m.type),
        ),
        false,
        "receipt recovery never loads a Profile, starts a form, or submits again",
      );
    });
  }
}

test("reconnecting to a hosted Greenhouse receipt restores success without starting a form", async (t) => {
  const url = "https://careers.fixture.test/jobs/123?gh_jid=123";
  const h = await fixture(t, {
    url,
    recovery: true,
    enabled: false,
    html: `<h1>Example Engineer</h1><form role="search"><input name="search"></form>
      <div class="gh-apply-form is-success" tabindex="-1">
        <h2>Application submitted</h2><p>Thanks for applying to Example Engineer.</p>
      </div>`,
  });
  const status = () =>
    h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert(
    await h.api.JobsDOMWait.until(() => status()?.phase === "confirmed", {
      timeout: 3000,
    }),
  );
  assert.equal(status().text, "投递成功");
  assert.equal(status().canFill, false);
  assert.equal(status().documentUrl, url);
  assert.equal(
    h.sent.filter((m) => m.type === "jobs:submitted-notice-observed").length,
    1,
  );
  assert(
    !h.sent.some((m) =>
      [
        "jobs:tab-profile",
        "jobs:application-run",
        "jobs:submission-prepare",
        "saveApplication",
      ].includes(m.type),
    ),
  );
});

test("packaged JazzHR confirmation reports the receipt without starting the filling route", async (t) => {
  for (const domain of ["applytojob.com", "theresumator.com"]) {
    const url = `https://fixture.${domain}/apply/confirm/AbC123xyZ9`;
    const h = await fixture(t, {
      url,
      html: "<h1>Example Engineer</h1><h2>Your application has been received.</h2>",
    });
    assert(
      await h.api.JobsDOMWait.until(
        () =>
          h.sent.some(
            (m) => m.type === "jobs:panel-status" && m.phase === "confirmed",
          ),
        { timeout: 3000 },
      ),
    );
    const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
    assert.equal(status.text, "投递成功");
    assert.equal(status.canFill, false);
    assert.equal(
      h.sent.filter((m) => m.type === "jobs:submitted-notice-observed").length,
      1,
    );
    assert(
      !h.sent.some((m) =>
        [
          "getAutofillConfig",
          "jobs:tab-profile",
          "jobs:control-register",
          "jobs:applied-status-observed",
          "saveApplication",
        ].includes(m.type),
      ),
    );
  }
});

test("packaged Lever already-received page reports the prior application without starting autofill", async (t) => {
  const url =
    "https://jobs.lever.co/fixture/123/already-received?ms=1700000000000";
  const h = await fixture(t, {
    url,
    html: `<div class="posting-page">
      <div class="message message-warning"><strong>Your application was already submitted.</strong></div>
    </div>`,
    saveApplications: true,
    initialRun: "started",
  });
  const messages = () => h.sent.filter((m) => m.type === "jobs:panel-status");
  assert(
    await h.api.JobsDOMWait.until(
      () => messages().at(-1)?.phase === "already-applied",
      { timeout: 3000 },
    ),
  );
  assert.equal(messages().at(-1).text, "网站显示已申请过");
  assert.equal(messages().at(-1).canFill, false);
  assert.equal(messages().at(-1).submissionUrl, url);
  assert.equal(
    h.sent.filter((m) => m.type === "jobs:applied-status-observed").length,
    1,
  );
  assert(
    !h.sent.some((m) =>
      [
        "getAutofillConfig",
        "jobs:tab-profile",
        "jobs:control-register",
        "saveApplication",
        "jobs:submitted-notice-observed",
      ].includes(m.type),
    ),
  );
});

test("packaged Ashby duplicate replaces waiting status and sends the same receipt observation", async (t) => {
  const h = await fixture(t, {
    url: "https://jobs.ashbyhq.com/fixture/123/application",
    html: "<main></main>",
    saveApplications: true,
    initialRun: "started",
  });
  const statuses = () => h.sent.filter((m) => m.type === "jobs:panel-status");
  assert(await h.api.JobsDOMWait.until(() => statuses().length > 0));
  h.api.JobsPageSession.attempted();
  assert(
    await h.api.JobsDOMWait.until(
      () => statuses().at(-1)?.phase === "submitting",
    ),
  );
  h.w.document.querySelector("main").innerHTML = `
    <div class="ashby-application-form-blocked-application-container">
      <div role="alert"><h2>We couldn't submit your application</h2>
        <div>We have already received your application for this role.</div>
      </div>
    </div>`;
  assert(
    await h.api.JobsDOMWait.until(
      () => statuses().at(-1)?.phase === "already-applied",
    ),
  );
  assert.equal(statuses().at(-1).text, "网站显示已申请过");
  assert.equal(statuses().at(-1).canFill, false);
  assert(!statuses().some((m) => m.phase === "confirmed"));
  assert.equal(
    h.sent.filter((m) => m.type === "jobs:applied-status-observed").length,
    1,
  );
  assert(
    !h.sent.some((m) =>
      ["saveApplication", "jobs:submitted-notice-observed"].includes(m.type),
    ),
  );
});

test("packaged JazzHR ordinary application still starts autofill after confirmation support", async (t) => {
  const h = await fixture(t, {
    url: "https://fixture.applytojob.com/apply/AbC123xyZ9/Example-Engineer",
    html: '<form id="resumator-application-form"><label>First name<input id="resumator-firstname-value" required></label><label>Last name<input id="resumator-lastname-value" required></label></form>',
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.w.document.querySelector("#resumator-firstname-value").value ===
          "Example" &&
        h.w.document.querySelector("#resumator-lastname-value").value ===
          "Applicant",
      { timeout: 5000 },
    ),
  );
  assert(h.sent.some((m) => m.type === "getAutofillConfig"));
  assert(h.sent.some((m) => m.type === "jobs:tab-profile"));
});

test("packaged SmartRecruiters success startup confirms independently of the filling route", async (t) => {
  const url =
    "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/11111111-1111-4111-8111-111111111111/success?dcr_ci=Fixture";
  const h = await fixture(t, {
    url,
    html: '<oc-success-page-content><div data-test="success-page"><h2 data-test="success-page-confirmation">Application submitted!</h2><p>Your application for Example Engineer at Fixture has been submitted successfully. You’ll receive a confirmation email shortly.</p></div></oc-success-page-content>',
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.sent.some(
          (m) =>
            m.type === "jobs:panel-status" && /已申请|投递成功/.test(m.text),
        ),
      { timeout: 3000 },
    ),
  );
  const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert.match(status.text, /已申请|投递成功/);
  assert.equal(status.phase, "confirmed");
  assert.equal(status.documentUrl, url);
  assert.equal(status.canFill, false);
  assert(
    !h.sent.some((m) =>
      [
        "getAutofillConfig",
        "jobs:tab-profile",
        "jobs:control-register",
        "saveApplication",
      ].includes(m.type),
    ),
    "the success document needs neither a filling session nor its settings",
  );
});

test("Breezy's submitted destination waits only for its receipt and reports success to the panel", async (t) => {
  const url = "https://fixture.breezy.hr/p/abc123-engineer/apply/submitted";
  const h = await fixture(t, { url, html: "<main></main>" });
  h.w.document.querySelector("main").innerHTML =
    '<div class="application-confirmed"><h1>Application Submitted</h1><p>Your application has been submitted successfully. Good luck!</p></div>';
  const statuses = () => h.sent.filter((m) => m.type === "jobs:panel-status");
  assert(
    await h.api.JobsDOMWait.until(
      () => statuses().at(-1)?.phase === "confirmed",
    ),
  );
  assert.equal(statuses().at(-1).text, "投递成功");
  assert.equal(statuses().at(-1).canFill, false);
  assert(
    !h.sent.some((m) =>
      ["getAutofillConfig", "jobs:tab-profile", "saveApplication"].includes(
        m.type,
      ),
    ),
  );
});

test("packaged Amazon receipt-only startup reports confirmation to the side panel without starting autofill", async (t) => {
  for (const host of [
    "www.amazon.jobs",
    "amazon.jobs",
    "account.amazon.jobs",
  ]) {
    const h = await fixture(t, {
      url: `https://${host}/en-US/applicant/jobs/12345678/summary?result=success`,
      html: '<h1 class="submission-complete">Next steps of your application</h1><div class="col-sm-8"><p>Thank you for applying! Your application for Example Engineer (Job ID: 12345678) has been submitted.</p></div>',
    });
    for (
      let i = 0;
      i < 100 && !h.sent.some((m) => m.type === "jobs:panel-status");
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    const statuses = h.sent.filter((m) => m.type === "jobs:panel-status");
    assert.equal(statuses.at(-1)?.text, "投递成功");
    assert.equal(statuses.at(-1)?.phase, "confirmed");
    assert.equal(statuses.at(-1).canFill, false);
    assert.equal(
      h.sent.some(
        (m) => m.type === "getAutofillConfig" || m.type === "jobs:tab-profile",
      ),
      false,
    );
    assert.equal(
      h.sent.filter((m) => m.type === "jobs:applied-status-observed").length,
      1,
    );
  }
  const directory = (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  const runtime = manifest.content_scripts.find((row) =>
    row.js.includes("custom/runtime-bundle.js"),
  );
  for (const host of ["www.amazon.jobs", "amazon.jobs", "account.amazon.jobs"])
    assert(runtime.matches.includes(`https://${host}/*`));
});

test("a Meta missing-position redirect shows the terminal status without a posting ID or a submission", async (t) => {
  const url = "https://www.metacareers.com/jobs/position-not-available/";
  const quote = "Sorry, this job is no longer available";
  const h = await fixture(t, {
    url,
    html: `<main><div><p>${quote}</p><p>It looks like the job description you were looking for has been removed.</p></div>
      <a href="/jobsearch">View jobs</a><input type="search">
      <h2>Your application has been submitted successfully.</h2></main>`,
    setup(w) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 300, height: 40 },
      ];
    },
  });
  for (
    let i = 0;
    i < 350 && !h.sent.some((m) => m.phase === "job-unavailable");
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert.equal(status?.phase, "job-unavailable");
  assert.match(status.text, /^岗位已失效/);
  assert.equal(status.canFill, false);
  assert.deepEqual(
    h.sent
      .filter((m) => m.type === "jobs:availability-observe")
      .map((m) => ({ ...m })),
    [{ type: "jobs:availability-observe", url, code: "job_missing", quote }],
  );
  assert(
    !h.sent.some((m) =>
      [
        "jobs:applied-status-observed",
        "jobs:submitted-notice-observed",
        "saveApplication",
        "getAutofillConfig",
      ].includes(m.type),
    ),
  );
});

test("a closed Microsoft Careers posting reports availability through its receipt-only entry point", async (t) => {
  const url = "https://apply.careers.microsoft.com/careers/job/123";
  const quote = "No longer accepting applications.";
  const h = await fixture(t, {
    url,
    html: `<main><h1>Software Engineer</h1><div hidden><span>${quote}</span></div></main>`,
    setup(w) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 300, height: 40 },
      ];
    },
  });
  const banner = h.w.document.querySelector("main div");
  assert.equal(
    h.sent.some((m) => m.type === "jobs:availability-observe"),
    false,
  );
  banner.hidden = false;
  for (
    let i = 0;
    i < 250 && !h.sent.some((m) => m.phase === "job-unavailable");
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    h.sent
      .filter((m) => m.type === "jobs:availability-observe")
      .map((m) => ({ ...m })),
    [
      {
        type: "jobs:availability-observe",
        url,
        code: "applications_closed",
        quote,
      },
    ],
  );
  const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert.equal(status?.phase, "job-unavailable");
  assert.equal(status.canFill, false);
  assert.match(status.text, /岗位已失效/);
  assert(
    !h.sent.some((m) =>
      [
        "getAutofillConfig",
        "jobs:tab-profile",
        "jobs:applied-status-observed",
      ].includes(m.type),
    ),
  );
});

test("a JazzHR hiring hold replaces the waiting status with unavailable", async (t) => {
  const url = "https://fixture.applytojob.com/apply/Fake123/Engineer";
  const quote = "Hiring for this position has been put on hold at this time.";
  const h = await fixture(t, {
    url,
    html: `<div class="job-header"><div class="container"><div>
      <p>${quote}</p><div><a href="/apply/">View other jobs</a></div>
    </div></div></div>`,
    setup(w) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 300, height: 40 },
      ];
    },
  });
  for (
    let i = 0;
    i < 250 && !h.sent.some((m) => m.phase === "job-unavailable");
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    h.sent
      .filter((m) => m.type === "jobs:availability-observe")
      .map((m) => ({ ...m })),
    [
      {
        type: "jobs:availability-observe",
        url,
        code: "applications_closed",
        quote,
      },
    ],
  );
  const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
  assert.equal(status?.phase, "job-unavailable");
  assert.equal(status.canFill, false);
  assert.match(status.text, /岗位已失效/);
});

for (const fromJobs of [false, true]) {
  test(`Oracle Careers goes from its public posting to the email form with Jobs opener=${fromJobs}`, async (t) => {
    const posting = "https://careers.oracle.com/en/sites/fixture/job/123";
    let clicks = 0;
    const h = await fixture(t, {
      url: posting,
      fromJobs,
      html: '<main id="main"><h1>Example role</h1><button class="apply-now-button">Apply Now</button></main>',
      setup(w) {
        w.document.querySelector("button").onclick = () => {
          clicks++;
          w.history.pushState({}, "", posting + "/apply/email");
          w.document.querySelector("main").replaceChildren();
        };
      },
    });
    const until = (check) => h.api.JobsDOMWait.until(check, { timeout: 5000 });
    const phase = (name) => h.sent.some((m) => m.phase === name);
    if (!fromJobs) {
      assert(await until(() => phase("ready-to-start")));
      assert.equal(clicks, 0);
      assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
      assert.equal((await h.command("start")).ok, true);
    }
    assert(await until(() => clicks === 1), "the shared entry opens Apply Now");
    const main = h.w.document.querySelector("main");
    main.innerHTML =
      '<div class="input-row"><label>Email Address<input type="email" name="primary-email" required></label></div>';
    assert(
      await until(
        () => main.querySelector("input").value === profile.contactData.email,
      ),
    );
    assert.equal(
      h.sent.filter(
        (m) => m.type === "jobs:application-run" && m.action === "enter",
      ).length,
      1,
    );
    assert(!h.sent.some((m) => m.type === "saveApplication"));
  });
}

test("a branded Pinpoint posting opens its own form once and publishes form progress", async (t) => {
  const posting =
    "https://careers.wolve.com/en/postings/11111111-1111-4111-8111-111111111111";
  const form = `${posting}/applications/new`;
  const clicked = [];
  let submits = 0;
  const h = await fixture(t, {
    url: posting + "?ats=pinpointhq",
    fromJobs: false,
    html: `<main>
      <a id="other" href="/en/postings/another-role/applications/new">Apply Now</a>
      <a id="hidden-copy" hidden href="${form}">Apply Now</a>
      <a id="primary" href="${form}">Apply Now</a>
      <a id="copy" href="${form}">Apply Now</a>
    </main>`,
    setup(w) {
      for (const link of w.document.querySelectorAll("main a"))
        link.onclick = (event) => {
          event.preventDefault();
          clicked.push(link.id);
          w.history.pushState({}, "", link.href);
          w.document.querySelector("main").innerHTML = `
            <form id="application-form">
              <label for="application_form_application_first_name">First name</label>
              <input id="application_form_application_first_name" required>
              <fieldset id="application-fieldset-questions"></fieldset>
              <button type="submit">Submit Application</button>
            </form>`;
          w.document.querySelector("form").onsubmit = (event) => {
            event.preventDefault();
            submits++;
          };
        };
    },
  });
  const until = (check) => h.api.JobsDOMWait.until(check, { timeout: 5000 });
  const phase = (name) => h.sent.some((m) => m.phase === name);
  assert(await until(() => phase("ready-to-start")));
  assert.deepEqual(clicked, []);
  assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
  assert.equal((await h.command("start")).ok, true);
  assert(
    await until(
      () =>
        h.w.document.getElementById("application_form_application_first_name")
          ?.value === profile.nameData.firstName,
    ),
  );
  assert.deepEqual(clicked, ["primary"]);
  assert.equal(h.w.location.href, form);
  assert.equal(submits, 0);
  assert(!h.sent.some((m) => m.type === "saveApplication"));
  assert(h.sent.some((m) => m.type === "jobs:panel-status" && m.canFill));
});

test("receipt-only platforms start independently, publish confirmation, and never request an autofill Profile", async (t) => {
  const urls = [
    "https://fixture.avature.net/careers/ApplicationComplete?jobId=123",
    "https://jobs.ea.com/en_US/careers/ApplicationComplete?jobId=123",
    "https://fixture.taleo.net/careersection/external/application.jss?job=123",
    "https://www.janestreet.com/join-jane-street/apply/123/",
    "https://joinbytedance.com/search/123",
    "https://fixture.yello.co/jobs/abc123",
    "https://www.metacareers.com/profile/job_details/123/",
    "https://sjobs.brassring.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=123&siteid=456&jobid=789",
    "https://www.google.com/about/careers/applications/jobs/apply/123",
    "https://apply.careers.microsoft.com/careers/job/123",
    "https://careers.wolve.com/en/postings/abc123/applications/new",
    "https://careers.wolve.com/en/postings/abc123/applications/thanks",
    "https://career.innovativesystems.com/apply/abc123/Engineer",
    "https://www.nimbleway.com/open-position?uid=AB.123",
    "https://careers.oracle.com/en/sites/jobsearch/job/123/apply",
    "https://fixture.avature.net/careers/ApplicationComplete",
  ];
  for (const url of urls) {
    const html = url.includes("janestreet.com")
      ? '<div id="thanks-modal" role="dialog"><h4>Thank you for your application.</h4></div>'
      : "<main><h2>Your application has been submitted successfully.</h2></main>";
    const h = await fixture(t, { url, html });
    for (
      let i = 0;
      i < 100 && !h.sent.some((m) => m.type === "jobs:panel-status");
      i++
    )
      await new Promise((r) => setTimeout(r, 10));
    const status = h.sent.filter((m) => m.type === "jobs:panel-status").at(-1);
    assert.match(status?.text || "", /已申请|投递成功/, url);
    assert.equal(status.canFill, false, url);
    assert(
      !h.sent.some((m) =>
        ["getAutofillConfig", "jobs:tab-profile", "saveApplication"].includes(
          m.type,
        ),
      ),
      url,
    );
  }
  const directory = (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  const script = manifest.content_scripts.find((row) =>
    row.js.includes("custom/runtime-bundle.js"),
  );
  for (const pattern of receiptMatches)
    assert(script.matches.includes(pattern), pattern);
});

test("every supported SuccessFactors domain loads its packaged content script directly", async (t) => {
  const h = await fixture(t, {
    url: "https://career55.sapsf.eu/career?company=fixture",
  });
  const route = h.api.jobsAdapterRoutes.find(
    (row) => row.id === "successfactors",
  );
  const directory = (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  const runtime = manifest.content_scripts.find((row) =>
    row.js.includes("custom/runtime-bundle.js"),
  );
  for (const domain of [
    "successfactors.com",
    "successfactors.eu",
    "sapsf.com",
    "sapsf.eu",
  ]) {
    assert(
      route.pattern.test(
        "https://career55." + domain + "/career?company=fixture",
      ),
    );
    assert(runtime.matches.includes("*://*." + domain + "/*"), domain);
  }
});

test("packaged SuccessFactors entry uses the employer page's Apply handler exactly once", async (t) => {
  const clicks = [];
  const h = await fixture(t, {
    url: "https://careers.fixture.test/job/City-Engineer/123/",
    fromJobs: true,
    html: `<a id="other" href="/talentcommunity/apply/456/">Apply now</a>
      <div class="jobDisplayShell">
        <h1><span data-careersite-propertyid="title">Engineer</span></h1>
        <a id="hidden" hidden class="dialogApplyBtn" href="/talentcommunity/apply/123/">Apply now</a>
        <a id="first" class="dialogApplyBtn" href="/talentcommunity/apply/123/?locale=en_US">Apply now</a>
        <a id="second" class="dialogApplyBtn" href="/talentcommunity/apply/123/?locale=en_US">Apply now</a>
      </div><script src="/platform/js/j2w/min/j2w.apply.min.js?h=fixture"></script>`,
    setup(w) {
      let ready = false;
      Object.defineProperty(w.document, "readyState", {
        get: () => (ready ? "complete" : "loading"),
      });
      w.setTimeout(() => {
        ready = true;
        w.document.addEventListener("mousedown", (e) =>
          clicks.push("down-" + e.target.id),
        );
      }, 100);
      for (const anchor of w.document.querySelectorAll("a")) {
        anchor.addEventListener("click", (event) => {
          event.preventDefault();
          clicks.push(anchor.id);
          if (ready) w.history.pushState({}, "", anchor.href);
        });
      }
    },
  });
  const isStatus = (phase) =>
    h.sent.some((m) => m.type === "jobs:panel-status" && m.phase === phase);
  assert(
    await h.api.JobsDOMWait.until(
      () => h.w.location.pathname === "/talentcommunity/apply/123/",
      {
        timeout: 3000,
      },
    ),
  );
  assert.equal(h.w.location.pathname, "/talentcommunity/apply/123/");
  assert(!isStatus("entry-opened"));
  assert.deepEqual(clicks, ["down-first", "first"]);
  assert.equal(
    h.sent.filter(
      (m) => m.type === "jobs:application-run" && m.action === "enter",
    ).length,
    1,
  );
  assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
});

for (const fromJobs of [true, false]) {
  test(`packaged SuccessFactors menu picks ordinary Apply once, fromJobs=${fromJobs}`, async (t) => {
    const clicks = [];
    const h = await fixture(t, {
      url: "https://careers.fixture.test/job/City-Engineer/123/?ats=successfactors",
      fromJobs,
      autoClickNextPage: fromJobs,
      html: `<form role="search"><input name="search"></form>
        <div class="jobDisplayShell">
          <h1 id="job-title">Engineer</h1>
          <a id="direct" style="display:none" class="dialogApplyBtn" href="/talentcommunity/apply/123/">Apply now</a>
          <div class="btn-group btn-social-apply">
            <button id="toggle" class="dropdown-toggle" data-toggle="dropdown" href="/talentcommunity/apply/123/">Apply now</button>
            <ul class="dropdown-menu" hidden>
              <li><a class="applyOption" href="#" id="applyOption-top-linkedin">Start applying with LinkedIn</a></li>
              <li><a class="applyOption" href="#" id="applyOption-top-manual">Apply Now</a></li>
            </ul>
            <form class="frmSocialSubscribe" hidden><input type="email"><button id="start">Start</button></form>
          </div>
        </div><script src="https://careers.fixture.test/platform/js/j2w/min/j2w.apply.min.js?h=fixture"></script>`,
      setup(w) {
        const doc = w.document;
        doc.addEventListener("click", (event) => {
          event.preventDefault();
          clicks.push(event.target.id);
          if (event.target.id === "toggle")
            doc.querySelector(".dropdown-menu").hidden = false;
          if (fromJobs && event.target.id === "applyOption-top-manual")
            doc.querySelector(".frmSocialSubscribe").hidden = false;
        });
      },
    });
    const phase = (name) =>
      h.api.JobsDOMWait.until(
        () =>
          h.sent.find(
            (m) => m.type === "jobs:panel-status" && m.phase === name,
          ),
        { timeout: 3000 },
      );
    if (!fromJobs) {
      assert(await phase("ready-to-start"));
      assert.deepEqual(clicks, []);
      assert.equal((await h.command("start")).ok, true);
      assert(await phase("opening-application"));
      assert.deepEqual(clicks, ["toggle", "applyOption-top-manual"]);
      h.w.document.querySelector(".frmSocialSubscribe").hidden = false;
    }
    const prompt = await phase("application-email");
    assert(
      prompt,
      JSON.stringify({
        clicks,
        phases: h.sent.map((m) => m.phase).filter(Boolean),
      }),
    );
    assert.equal(prompt.canFill, false);
    assert.deepEqual(clicks, ["toggle", "applyOption-top-manual"]);
    assert.equal(
      h.sent.filter(
        (m) => m.type === "jobs:application-run" && m.action === "enter",
      ).length,
      1,
    );
    assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
    assert.equal(h.w.document.querySelector("input[type=email]").value, "");
  });
}

test("Comeet sharing frames never enter the application flow or publish competing progress", async (t) => {
  for (const host of ["www.comeet.co", "www.comeet.com"]) {
    const h = await fixture(t, {
      embedded: true,
      applied: true,
      fromJobs: true,
      url: `https://${host}/jobs/01.ABC/12.DEF/social?ref=fixture`,
      html: "<button>Employee at Example?</button><a>Share on LinkedIn</a><a>Share on Facebook</a>",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert(
      !h.sent.some((m) =>
        [
          "getAutofillConfig",
          "jobs:application-run",
          "jobs:tab-profile",
          "jobs:panel-status",
        ].includes(m.type),
      ),
      "a social widget cannot claim the application, read its Profile or replace the form status",
    );
    const route = h.api.jobsAdapterRoutes.find((row) => row.id === "comeet");
    assert(!route.pattern.test(h.w.location.href));
    assert(!route.entry.page.test(h.w.location.href));
    assert(route.pattern.test(`https://${host}/jobs/01.ABC/12.DEF/apply`));
    assert(
      route.entry.page.test(
        `https://${host}/jobs/example/01.ABC/software-engineer/12.DEF`,
      ),
    );
  }
});

test("packaged Dover jobs domain injects and fills through the existing adapter", async (t) => {
  const url =
    "https://jobs.dover.com/fixture/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa?src=app";
  const directory =
    process.env.JOBS_ROUTING_PACKAGE_DIR || (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  assert(
    manifest.content_scripts.some(
      (row) =>
        row.js?.includes("custom/runtime-bundle.js") &&
        row.matches.includes("https://jobs.dover.com/*"),
    ),
    "the new host must receive the runtime without relying on the jobs opener",
  );
  const h = await fixture(t, {
    url,
    html: `<title>Apply for Engineer at Fixture</title>
      <section><a href="https://fixture.invalid"><img></a><div><div>Engineer</div></div></section>
      <div>Apply</div><form novalidate>
        <label>First Name *<input name="firstName" required></label>
        <label>Last Name *<input name="lastName" required></label>
        <label>Email *<input name="email" type="email" required></label>
        <label>Phone Number *<input name="phoneNumber"></label>
        <label>LinkedIn Profile URL<input name="linkedinUrl"></label>
        <button type="submit">Apply</button></form>`,
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.w.document.querySelector('[name="phoneNumber"]').value ===
        profile.contactData.phoneNumber,
      { timeout: 5000 },
    ),
    "the packaged adapter must actually start, not only match a URL",
  );
  assert.equal(
    h.w.document.querySelector('[name="lastName"]').value,
    "Applicant",
  );
  assert.equal(
    h.w.document.querySelector('[name="email"]').value,
    profile.contactData.email,
  );
  const route = h.api.jobsAdapterRoutes.find((row) => row.id === "dover");
  for (const excluded of [
    "https://jobs.dover.com/fixture/careers",
    "https://jobs.dover.com/fixture/careers/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa/audit",
    "https://jobs.dover.com.attacker.test/fixture/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  ])
    assert.equal(route.pattern.test(excluded), false, excluded);
  assert.equal(
    h.sent.some((m) => m.type === "saveApplication"),
    false,
  );
});

test("packaged Dover sends visually labelled required questions to the answer service", async (t) => {
  const questions = [
    "How do you organize technical work? *",
    "Describe a tool you built. *",
  ];
  const h = await fixture(t, {
    url: "https://jobs.dover.com/job/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa?src=app",
    html: `<div>Apply</div><form novalidate>
      ${questions
        .map(
          (question, index) => `
        <div class="MuiBox-root"><div class="css-example">
          <div class="typography__BodySmall-fixture styles__FormLabel-fixture">${question}</div>
          <div class="MuiFormControl-root MuiTextField-root">
            <div class="MuiInputBase-root"><input type="text" id=":r${index}:"
              name="field-${index}" class="MuiInputBase-input" required
              ${index === 0 ? 'aria-invalid="true" aria-describedby="helper"' : ""}></div>
            ${index === 0 ? '<p class="MuiFormHelperText-root Mui-error" id="helper">Required</p>' : ""}
          </div>
        </div></div>`,
        )
        .join("")}
      <button type="submit">Apply</button></form>`,
  });
  const request = () => h.sent.find((m) => m.type === "jobs:auto-answers");
  assert(await h.api.JobsDOMWait.until(request, { timeout: 2500 }));
  assert.deepEqual(
    Array.from(
      request().fields,
      ({ question, type, required, description }) => ({
        question,
        type,
        required,
        description,
      }),
    ),
    questions.map((question) => ({
      question,
      type: "text",
      required: true,
      description: "",
    })),
  );
  assert.deepEqual(
    Array.from(h.inspect().fields, (field) => field.question),
    questions,
  );
});

test("all 31 packaged routes preserve names and dispatch fixed IDs even after function renaming", async (t) => {
  const h = await fixture(t),
    { jobsAdapterRoutes: routes, JobsPageSession: session } = h.api;
  assert.equal(routes.length, entries.length);
  assert.equal(new Set(routes.map((route) => route.id)).size, 31);
  const realRun = session.run,
    calls = [],
    result = {};
  session.run = (script, options) => {
    calls.push({ script, options });
    return result;
  };
  try {
    for (const [id, url] of entries)
      await t.test(id, () => {
        if (id === "phenom")
          h.w.document.head.setAttribute("data-ph-id", "fixture");
        if (id === "avature")
          h.w.document.body.innerHTML =
            '<form class="tpt_wizard"><input class="WizardFieldInput"></form>';
        const route = url
          ? routes.find((row) => row.pattern?.test(url))
          : routes.find(
              (row) => row.selector && h.w.document.querySelector(row.selector),
            );
        assert.equal(route?.id, id);
        assert(Object.hasOwn(h.api.JobsPlatformConfig.structure, id));
        const name = route.script.name;
        assert.equal(name, id + "RunApplication");
        Object.defineProperty(route.script, "name", { value: "a" });
        try {
          const settings = {};
          assert.equal(
            h.api.jobsRunAdapter(route, {
              autofillSettings: settings,
              jobsAdapterId: "wrong",
            }),
            result,
          );
          assert.equal(calls.at(-1).script, route.script);
          assert.equal(calls.at(-1).options.jobsAdapterId, id);
          assert.equal(calls.at(-1).options.autofillSettings, settings);
        } finally {
          Object.defineProperty(route.script, "name", { value: name });
          if (id === "avature") h.w.document.body.replaceChildren();
        }
      });
  } finally {
    session.run = realRun;
  }
});

for (const [id, html, tag, action] of [
  [
    "smartrecruiters",
    '<oc-oneclick-form><label>Summary<input value="Ready"></label><button data-test="footer-next">Next</button></oc-oneclick-form>',
    "OC-ONECLICK-FORM",
    "next",
  ],
  [
    "workday",
    '<main data-automation-id="ApplyFlowPage"><label>Summary<input value="Ready"></label><button data-automation-id="pageFooterNextButton">Next</button></main>',
    "MAIN",
    "next",
  ],
  [
    "greenhouse",
    '<form id="application-form"><label>Summary<input value="Ready"></label><button id="submit_app">Submit</button></form>',
    "FORM",
    "submit",
  ],
])
  test(`packaged ${id} identity reaches form discovery, navigation and diagnostics`, async (t) => {
    const h = await fixture(t, { html });
    await h.api.jobsRunAdapter(
      {
        id,
        script: async function renamed(options) {
          await options.getProfile();
          options.setMessage("page-complete");
        },
      },
      {
        getProfile: async () => profile,
        setMessage() {},
        autofillSettings: {},
        ctx: h.api.lifecycle(),
      },
    );
    const report = h.inspect();
    assert.equal(report.ats, id);
    assert.equal(report.fields.length, 1);
    assert.equal(report.phase, "page-complete");
    assert(report.actions.includes(action));
    assert.equal(h.api.JobsPageSession.root().tagName, tag);
    assert.equal(h.api.JobsDiagnostics.snapshot().ats, id);
  });

test("packaged SmartRecruiters startup fills its custom root without a manual command", async (t) => {
  const h = await fixture(t, {
    url: entries.find(([id]) => id === "smartrecruiters")[1],
    html: '<oc-oneclick-form><oc-personal-information><label for="first-name-input">First name</label><input id="first-name-input" required><label for="last-name-input">Last name</label><input id="last-name-input" required></oc-personal-information></oc-oneclick-form>',
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.w.document.querySelector("#first-name-input").value === "Example" &&
        h.w.document.querySelector("#last-name-input").value === "Applicant" &&
        h.inspect().phase === "ready-submit",
      { timeout: 5000 },
    ),
  );
  assert.equal(h.inspect().ats, "smartrecruiters");
  assert(
    !h.sent.some((message) =>
      ["jobs:submission-prepare", "jobs:submission-attempted"].includes(
        message.type,
      ),
    ),
  );
});

test("queued company posting never presses Apply or starts a form until its predecessor releases it", async (t) => {
  let clicks = 0;
  const h = await fixture(t, {
    url: "https://jobs.lever.co/fixture/123",
    fromJobs: true,
    initialRun: "queued",
    html: '<a data-qa="show-page-apply" href="/fixture/123/apply">Apply</a>',
    setup: (w) => {
      w.document.querySelector("a").onclick = (event) => {
        event.preventDefault();
        clicks++;
      };
    },
  });
  const until = (check) => h.api.JobsDOMWait.until(check, { timeout: 3000 });
  assert(await until(() => h.sent.some((m) => m.phase === "company-queued")));
  assert.equal(clicks, 0);
  assert(
    !h.sent.some(
      (m) =>
        m.type === "jobs:tab-profile" ||
        m.type === "jobs:sign-in-memory" ||
        m.action === "enter",
    ),
  );
  assert.equal(
    h.sent.filter((m) => m.type === "jobs:panel-status").at(-1).canFill,
    false,
  );
  h.notifyRun("started");
  assert(await until(() => clicks === 1));
  assert(!h.sent.some((m) => m.type === "jobs:sign-in-memory"));
});

test("queued account page reads no password and writes no credential fields", async (t) => {
  const h = await fixture(t, {
    url: "https://example.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R1/apply/applyManually",
    initialRun: "queued",
    html: '<form><input data-automation-id="email"><input type="password" data-automation-id="password"><button data-automation-id="signInSubmitButton">Sign In</button></form>',
    setup: (w) => {
      w.chrome.storage.local = {
        get: () => assert.fail("queued page read account password"),
      };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(
      () => h.sent.some((m) => m.phase === "company-queued"),
      { timeout: 3000 },
    ),
  );
  assert(
    [...h.w.document.querySelectorAll("input")].every(
      (node) => node.value === "",
    ),
  );
  assert(
    !h.sent.some(
      (m) =>
        m.type === "jobs:sign-in-memory" ||
        m.type === "jobs:sign-in-attempt" ||
        m.type === "jobs:tab-profile",
    ),
  );
});

test("packaged Avature injects on ManTech and starts the real native field pipeline", async (t) => {
  const directory =
    process.env.JOBS_ROUTING_PACKAGE_DIR || (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  assert(
    manifest.content_scripts.some(
      (row) =>
        row.js?.includes("custom/runtime-bundle.js") &&
        row.matches.includes("https://careers.mantech.com/*"),
    ),
  );
  let continued = 0;
  const h = await fixture(t, {
    url: "https://careers.mantech.com/en_US/careers/Register?jobId=67115",
    html: `<h2 class="banner__text__title">Fixture Developer</h2><form class="tpt_wizard" novalidate>
    <div class="fieldSpec"><label for="first" class="WizardFieldLabel">First name</label><input class="WizardFieldInput" id="first" required></div>
    <div class="fieldSpec"><label for="last" class="WizardFieldLabel">Last name</label><input class="WizardFieldInput" id="last" required></div>
    <div class="fieldSpec"><label for="email" class="WizardFieldLabel">Email</label><input class="WizardFieldInput" id="email" type="email" required></div>
    <input type="password" autocomplete="new-password" required><input type="password" autocomplete="new-password" required><button name="next" type="submit">Continue</button></form>`,
    setup(w) {
      const send = w.chrome.runtime.sendMessage;
      w.chrome.runtime.sendMessage = async (message) => {
        const reply = await send(message);
        if (message.type === "getAutofillConfig") {
          reply.data.accountSettings = { canReadLocal: true };
          reply.data.autofillSettings.autoClickNextPage = true;
        }
        return reply;
      };
      w.chrome.storage.local = {
        get: async (key) => {
          assert.equal(key, "autofillAccount");
          return { autofillAccount: { accountPassword: "SyntheticLocal!123" } };
        },
      };
      w.document.querySelector("form").addEventListener("submit", (event) => {
        event.preventDefault();
        continued++;
      });
    },
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.w.document.getElementById("email").value ===
        profile.contactData.email,
      { timeout: 5000 },
    ),
    JSON.stringify(h.sent.slice(-12)),
  );
  assert.equal(h.w.document.getElementById("first").value, "Example");
  assert.equal(h.w.document.getElementById("last").value, "Applicant");
  assert.equal(continued, 0);
  for (const field of h.w.document.querySelectorAll('input[type="password"]'))
    assert.equal(field.value, "SyntheticLocal!123");
  assert.equal(JSON.stringify(h.sent).includes("SyntheticLocal!123"), false);
  assert.equal(h.api.JobsPlatformConfig.detect(h.w.document).id, "avature");
  assert.equal(
    h.sent.some((message) => message.type === "saveApplication"),
    false,
  );
});

test("packaged Intuit career page enters Avature through one visible official Apply link", async (t) => {
  const url = "https://jobs.intuit.com/job/city/engineer/123/987654?cid=board";
  const target =
    "https://intuit.avature.net/externalCareers/JobApplication?pipelineId=456&cid=board";
  const clicked = [];
  const h = await fixture(t, {
    url,
    fromJobs: true,
    html: `<a class="job-apply" id="other" href="${target.replace("intuit.avature.net", "other.avature.net")}">Apply Now</a>
      <a class="job-apply" id="hidden" hidden href="${target}">Apply Now</a>
      <a class="job-apply top" id="main" href="${target}">Apply Now</a>
      <a class="job-apply bottom" id="footer" href="${target}">Apply Now</a>`,
    setup(w) {
      for (const link of w.document.querySelectorAll("a"))
        link.onclick = (event) => {
          event.preventDefault();
          clicked.push(link.id);
        };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(
      () => h.sent.some((message) => message.phase === "opening-application"),
      { timeout: 3000 },
    ),
  );
  assert.deepEqual(clicked, ["main"]);
  assert.deepEqual(
    h.sent
      .filter((message) => message.action === "enter")
      .map((message) => message.entryTarget),
    [target],
  );
  assert(!h.sent.some((message) => message.type === "jobs:tab-profile"));

  const manual = await fixture(t, {
    url,
    fromJobs: false,
    html: `<a class="job-apply" href="${target}">Apply Now</a>`,
  });
  assert(
    await manual.api.JobsDOMWait.until(
      () => manual.sent.some((message) => message.phase === "ready-to-start"),
      { timeout: 3000 },
    ),
  );
  assert(!manual.sent.some((message) => message.action === "enter"));
});

test("packaged Avature hosted careers portal opens only the visible matching application method", async (t) => {
  const site = "https://tenant.avature.net/careers/";
  const target = site + "ApplicationMethods?jobId=123";
  const navigations = [];
  const h = await fixture(t, {
    url: site + "JobDetail/123",
    fromJobs: true,
    html: `<a href="${target.replace("123", "456")}">Apply</a>
    <a href="${target}&jobId=999">Apply</a>
    <a href="${target.replace("tenant.", "other.")}">Apply</a>
    <a hidden href="${target}">Apply</a>
    <a class="button button--hero" id="right" href="${target}">Apply</a>`,
    setup(w) {
      w.navigation = Object.assign(new w.EventTarget(), {
        navigate(url) {
          navigations.push(url);
          w.history.pushState({}, "", url);
        },
      });
      for (const a of w.document.links)
        a.onclick = (e) => {
          e.preventDefault();
          navigations.push("unexpected click");
        };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(() => navigations.length, { timeout: 3000 }),
  );
  assert.deepEqual(navigations, [target]);
  assert.equal(h.w.location.href, target);
  assert.deepEqual(
    h.sent.filter((m) => m.action === "enter").map((m) => m.entryTarget),
    [target],
  );
  assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
});

test("packaged Avature folder portal opens only the visible matching application method", async (t) => {
  const site = "https://jobs.siemens.com/en_US/externaljobs/";
  const target = site + "ApplicationMethods?folderId=123";
  const directory =
    process.env.JOBS_ROUTING_PACKAGE_DIR || (await nativePackage()).stage;
  const manifest = JSON.parse(
    await fs.readFile(directory + "/manifest.json", "utf8"),
  );
  assert(
    manifest.content_scripts.some(
      (row) =>
        row.js?.includes("custom/runtime-bundle.js") &&
        row.matches.includes("https://jobs.siemens.com/*"),
    ),
  );
  const clicked = [];
  const h = await fixture(t, {
    url: site + "JobDetail/123",
    fromJobs: true,
    html: `<a href="${target.replace("123", "456")}">Apply</a>
    <a hidden href="${target}">Apply</a>
    <a class="button button--hero" id="right" href="${target}">Apply</a>`,
    setup(w) {
      for (const a of w.document.links)
        a.onclick = (e) => {
          e.preventDefault();
          clicked.push(a.id);
        };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(() => clicked.length, { timeout: 3000 }),
  );
  assert.deepEqual(clicked, ["right"]);
  assert.deepEqual(
    h.sent.filter((m) => m.action === "enter").map((m) => m.entryTarget),
    [target],
  );
  assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
});

test("packaged Disney posting opens only its matching Radancy link and leaves the Phenom PHFF wizard to the person", async (t) => {
  const url = "https://www.disneycareers.com/en/job/city/role/391/123";
  const target =
    "https://join.disneycareers.com/global/en/apply?jobSeqNo=ABC456&utm_source=RADANCY_FEED";
  const clicked = [];
  const anchor = (id, job, href) =>
    `<a class="button job-apply" data-selector-name="job-apply-link" id="${id}" data-job-id="${job}" data-job-organization-id="391" href="${href}">Apply Now</a>`;
  const h = await fixture(t, {
    url,
    fromJobs: true,
    html: `<meta name="search-job-apply-url" content="${target}">
      ${anchor("other", "999", target)}
      ${anchor("mismatch", "123", target.replace("456", "789"))}
      ${anchor("top", "123", target)}
      ${anchor("footer", "123", target)}`,
    setup(w) {
      for (const link of w.document.querySelectorAll("a"))
        link.onclick = (event) => {
          event.preventDefault();
          clicked.push(link.id);
        };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(() => clicked.length, { timeout: 3000 }),
  );
  assert.deepEqual(clicked, ["top"]);
  assert.deepEqual(
    h.sent
      .filter((message) => message.action === "enter")
      .map((message) => message.entryTarget),
    [target],
  );
  const wizard = await fixture(t, {
    url: target.replace("/apply?", "/hvhapply?"),
    initialRun: "started",
    html: '<form class="phff-form-field-group"><button id="ph-dropzone">Upload</button><button id="phff-next-button">Next</button></form>',
    setup(w) {
      w.document.addEventListener("click", (event) => {
        event.preventDefault();
        clicked.push(event.target.id);
      });
    },
  });
  assert(
    await wizard.api.JobsDOMWait.until(
      () =>
        wizard.sent.some((message) => message.phase === "unsupported-fields"),
      { timeout: 3000 },
    ),
  );
  assert(!wizard.sent.some((message) => message.type === "jobs:tab-profile"));
  assert.deepEqual(clicked, ["top"]);
});

test("packaged Epic entry switches to the inline form without another Apply or a Submit", async (t) => {
  let enters = 0,
    actions = 0;
  const h = await fixture(t, {
    url: "https://www.epicgames.com/site/careers/jobs/123?gh_jid=123",
    fromJobs: true,
    autoClickNextPage: true,
    html: '<span class="ue-onclick-wrap" role="button"><button type="button" class="applyNowButton">申请该职位</button></span>',
    setup(w) {
      w.document.querySelector("button").onclick = () => {
        enters++;
        w.document.body.innerHTML = `<form><div class="questions">
          ${["first_name", "last_name", "email"].map((key) => `<div class="field-group"><label for="${key}">${key}*:</label><input name="questions.${key}"></div>`).join("")}
          </div><span class="ue-onclick-wrap"><button type="button" class="secondary">重置</button></span>
          <span class="ue-onclick-wrap"><button type="button" class="primary">提交</button></span></form>`;
        for (const action of w.document.querySelectorAll("button"))
          action.onclick = () => actions++;
      };
    },
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.w.document.querySelector('[name="questions.email"]')?.value ===
        profile.contactData.email,
      { timeout: 5000 },
    ),
  );
  assert.equal(enters, 1);
  assert.equal(actions, 0);
  assert.equal(
    h.sent.filter(
      (m) => m.type === "jobs:application-run" && m.action === "enter",
    ).length,
    1,
  );
});

test("branded Eightfold detail reports the Chinese closure without Apply", async (t) => {
  const url = "https://jobs.fixture.test/careers/job/123";
  assert(careerPostingHint(url));
  const h = await fixture(t, {
    url,
    setup(w) {
      w.HTMLElement.prototype.getClientRects = () => [
        { width: 300, height: 40 },
      ];
    },
    fromJobs: true,
    html: '<h1>Engineer</h1><div role="alert" class="infoBar-module_info-bar__abc actionInfoBar-xyz"><div>不再接受申请。</div></div>',
  });
  assert(
    await h.api.JobsDOMWait.until(
      () =>
        h.sent.some(
          (m) =>
            m.type === "jobs:availability-observe" &&
            m.code === "applications_closed" &&
            m.quote === "不再接受申请。",
        ),
      { timeout: 4000 },
    ),
  );
  assert(h.sent.some((m) => m.phase === "job-unavailable" && !m.canFill));
  assert(!h.sent.some((m) => m.type === "jobs:tab-profile"));
  assert(!h.sent.some((m) => m.action === "enter"));
});
