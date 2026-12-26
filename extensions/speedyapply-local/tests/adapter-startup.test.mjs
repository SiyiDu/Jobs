import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

// A new posting may keep the exact same DOM and Profile. Nothing in the
// field writer can infer which posting originally requested the Profile.
const pages = {
  ashby: [
    "https://jobs.ashbyhq.com/demo/posting123/application",
    '<div aria-labelledby="job-application-form"><div class="ashby-application-form-section-container"><input></div></div>',
  ],
  avature: [
    "https://fixture.avature.net/careers/JobApplication?jobId=123",
    '<form class="tpt_wizard"><input class="WizardFieldInput"></form>',
  ],
  breezy: [
    "https://fixture.breezy.hr/p/123-engineer/apply",
    '<form class="application-container"><input></form>',
  ],
  eightfold: [
    "https://fixture.eightfold.ai/careers/apply?pid=123",
    '<form><div id="apply-form-main-content"><input></div></form>',
  ],
  greenhouse: [
    "https://fixture.example/careers/123",
    '<form class="job_application_form" action="/bin/greenhouse/submitForm"><input name="email"></form>',
  ],
  icims: [
    "https://careers-example.icims.com/jobs/123/engineer/profile",
    '<form><div class="iCIMS_CandidatePage"><input></div></form>',
  ],
  oracle: [
    "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/123/apply/email",
    '<main id="main"><div class="input-row"><input name="email" type="email"></div></main>',
  ],
  ultipro: [
    "https://recruiting2.ultipro.com/fixture/JobBoard/abc/OpportunityApply?opportunityId=123",
    '<div id="OpportunityApply"><input id="City"></div>',
  ],
  workday: [
    "https://fixture.wd1.myworkdayjobs.com/en-US/careers/job/Role_R123/apply",
    '<form data-automation-id="contactInformationPage"><input name="emailAddress"></form>',
  ],
};

async function start(t, site, next, mountAt = undefined) {
  const [url, html] = pages[site];
  const { w } = await adapterPage(t, { site, url, html: mountAt ? "" : html });
  const controller = new w.AbortController();
  w.addEventListener("pagehide", () => controller.abort(), { once: true });
  w.JobsPageSession = { setAutofill() {} };
  w.JobsFormPipeline = { ...w.JobsFormPipeline, settled: async () => true };
  const starts = [];
  w.JobsAutomatic = {
    ...w.JobsAutomatic,
    advance: async (o) => {
      starts.push(o.action);
      return false;
    },
  };
  let reads = 0;
  const run = w[site + "RunApplication"]({
    ctx: {
      signal: controller.signal,
      onInvalidated(fn) {
        controller.signal.addEventListener("abort", fn);
      },
      addEventListener(target, name, fn) {
        target.addEventListener(name, fn, { signal: controller.signal });
      },
    },
    jobsAdapterId: site,
    accountSettings: {},
    autofillSettings: {
      autoSubmit: false,
      autoClickNextPage: false,
      saveApplications: false,
    },
    setMessage() {},
    getProfile: async () => {
      reads++;
      await Promise.resolve();
      return next?.(w, url) ?? profile;
    },
  });
  if (mountAt) {
    w.history.replaceState({}, "", mountAt);
    w.document.body.innerHTML = html;
  }
  await run;
  // The watchers run their callbacks as microtasks, including settled above.
  await new Promise((resolve) => w.setTimeout(resolve, 0));
  if (!mountAt) assert.equal(reads, 1);
  return starts;
}
for (const site of Object.keys(pages)) {
  test(
    site + " ignores a late Profile after a posting change on the same form",
    async (t) => {
      assert.deepEqual(await start(t, site, null), ["fill"]);
      assert.deepEqual(
        await start(t, site, (w, url) =>
          w.history.replaceState({}, "", url.replace("123", "456")),
        ),
        [],
      );
    },
  );
}
test("a pending Workday watcher accepts another step but not another posting", async (t) => {
  const next = pages.workday[0] + "/myInformation";
  assert.deepEqual(await start(t, "workday", null, next), ["fill"]);
  assert.deepEqual(
    await start(t, "workday", null, next.replace("123", "456")),
    [],
  );
});
test("returning to the same posting does not revive an old request", async (t) => {
  const started = await start(t, "avature", (w, url) => {
    for (const path of [url.replace("123", "456"), url]) {
      w.history.replaceState({}, "", path);
      w.dispatchEvent(new w.Event("jobs:locationchange"));
    }
  });
  assert.deepEqual(started, []);
});
test("UltiPro keeps the current application on an in-page anchor", async (t) => {
  assert.deepEqual(
    await start(t, "ultipro", null, pages.ultipro[0] + "#contact"),
    ["fill"],
  );
  assert.deepEqual(
    await start(t, "ultipro", (w, url) =>
      w.history.replaceState({}, "", url + "#contact"),
    ),
    ["fill"],
  );
});
test("Eightfold cannot reuse a delayed upload dialog on another posting", async (t) => {
  let opens = 0,
    uploads = 0;
  const started = await start(t, "eightfold", (w) => {
    const { document } = w;
    const button = document.createElement("button");
    button.id = "resume-upload";
    button.type = "button";
    button.onclick = () => {
      opens++;
      w.history.replaceState({}, "", "?pid=456");
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div class="upload-resume-modal"><div data-test-id="upload-resume-component-dropzone"><input type="file"></div></div>',
      );
    };
    document.querySelector("#apply-form-main-content").append(button);
    w.jobsUploadResume = async () => {
      uploads++;
    };
    return {
      ...profile,
      resumeData: { fileName: "fixture.pdf", resumeBase64: "JVBERg==" },
    };
  });
  assert.deepEqual([opens, uploads, started], [1, 0, []]);
});
