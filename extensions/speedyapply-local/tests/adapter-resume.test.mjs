import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const first = { company: "Alpha", jobTitle: "Analyst", location: "Boston" };
const second = { company: "Beta", jobTitle: "Writer", location: "Seattle" };
const history = { ...profile, jobData: [first, second], educationData: [] };
const work = (i, company = "", title = "", city = "") =>
  `<div data-automation-id="workExperience-${i}">
    <label>Company<input data-automation-id="company" value="${company}"></label>
    <label>Title<input data-automation-id="jobTitle" value="${title}"></label>
    <label>Location<input data-automation-id="location" value="${city}"></label>
  </div>`;
const workday = (rows) =>
  `<div data-automation-id="applyFlowPage"><form data-automation-id="myExperiencePage">${rows}
    <button id="add" type="button" aria-label="Add Work Experience">Add</button>
    <button id="go" type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>
  </form></div>`;

test("a delayed Profile cannot move a wizard callback to a replacement step", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "adp",
    html: '<form><div class="step"><input></div></form>',
    modules: { entries: ["source/content/shared/step-watcher.js"] },
  });
  const form = doc.querySelector("form");
  const visible = () => form.querySelector(".step");
  w.pageFacts = { root: () => form };
  w.JobsFormPipeline = { settled: async () => true };
  let runs = 0;
  w.JobsAutomatic = { advance: ({ fill }) => fill(() => true) };
  const run = (getProfile) =>
    w.runFormStep(
      "adp",
      {
        getProfile,
        setMessage: assert.fail,
      },
      () => {
        runs++;
      },
      { visible, expected: null },
    );
  await run(async () => {
    visible().replaceWith(visible().cloneNode(true));
    return profile;
  });
  assert.equal(runs, 0);
  await run(async () => profile);
  assert.equal(runs, 1);
});

test("a cancelled section or rejected row never runs the next section", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "workday",
    html: "<form></form>",
  });
  const pipeline = w.JobsFormPipeline;
  for (const pause of [true, false]) {
    let current = true,
      later = 0;
    const canProceed = () => current;
    const result = await pipeline.within(
      { root: doc.querySelector("form"), canProceed },
      async () => {
        await pipeline.sections(
          {
            employment: async () => {
              await Promise.resolve();
              if (pause) current = false;
              else throw Error("entry rejected");
            },
            resume: () => {
              later++;
            },
          },
          canProceed,
        );
      },
    );
    assert.equal(later, 0);
    if (!pause) assert.equal(result.stopForSection, true);
  }
});

test("a held editor finishes after review before the next section runs", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "dayforce",
    html: "<form></form>",
  });
  const pipeline = w.JobsFormPipeline;
  const context = { root: doc.querySelector("form"), canProceed: () => true };
  const calls = [];
  const result = await pipeline.within(context, () =>
    pipeline.sections({
      education: () => {
        calls.push("open");
        return {
          continueFill: (live) => {
            if (live()) calls.push("save");
          },
        };
      },
      employment: () => {
        calls.push("next");
      },
    }),
  );
  assert.deepEqual(calls, ["open"]);
  await pipeline.within(context, () => result.continueFill(context.canProceed));
  assert.deepEqual(calls, ["open", "save", "next"]);
});

test("SEEK stops before saving personal details or changing documents if the step changes", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "seek",
    html: '<form><button type="button" data-testid="save-personal-details">Save</button></form>',
  });
  let live = true;
  const calls = [];
  w.JobsFormPipeline = {
    ...w.JobsFormPipeline,
    bind: async ([field]) => {
      calls.push(field.name);
      live = false;
    },
  };
  doc.querySelector("button").onclick = () => calls.push("save");
  w.jobsUploadResume = () => calls.push("upload");
  await w.seekFillDocumentsPage(
    {
      ...profile,
      resumeData: { fileName: "Original.pdf", resumeBase64: "JVBERg==" },
    },
    () => live,
  );
  assert.equal(calls.length, 1, calls.join(", "));
});

test("SEEK selects a saved resume by name and skips the upload", async (t) => {
  const { w, doc, fill, notes } = await adapterPage(t, {
    site: "seek",
    html: '<form><label>Resume<select data-testid="select-input"><option value="">Select</option><option value="1">Other.pdf</option><option value="2">Original.pdf</option></select></label><input id="resume-fileFile" type="file"></form>',
  });
  const current = {
    ...profile,
    resumeData: { fileName: "Original.pdf", resumeBase64: "JVBERg==" },
  };
  let uploads = 0;
  w.jobsUploadResume = () => uploads++;
  await fill((page, live) => page.seekFillDocumentsPage(current, live), {
    current,
  });
  assert.equal(doc.querySelector("select").value, "2");
  assert.equal(uploads, 0);
  assert.equal(
    notes.filter(
      (n) => n.type === "auto_section_finished" && n.detail === "resume",
    ).length,
    1,
  );
});

// Re-enter through the actual site watchers with a fresh extension context.
async function runSite(h, site, jobsRecovery, boundProfile, autoSubmit) {
  const { w } = h;
  const reasons = [],
    reports = [];
  await w[site + "RunApplication"](
    w.JobsAutomatic.observe({
      jobsRecovery,
      jobsAdapterId: site,
      ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
      pageSession: { phase: "idle" },
      accountSettings: {},
      getProfile: async () => boundProfile,
      autofillSettings: { autoClickNextPage: true, autoSubmit },
      setMessage(phase, cause) {
        h.phases.push(phase);
        if (cause?.reason) reasons.push(cause.reason);
        if (cause?.sections) reports.push(cause.sections);
      },
    }),
  );
  assert.ok(
    await w.JobsDOMWait.until(
      () => h.notes.some((n) => n.type === "auto_step_finished"),
      { timeout: 4500, interval: 20 },
    ),
    JSON.stringify(h.phases),
  );
  return { reasons, reports };
}

async function visit(
  t,
  site,
  html,
  jobsRecovery,
  boundProfile = history,
  autoSubmit = true,
) {
  const h = await adapterPage(t, {
    site,
    html,
    boundProfile,
    waitCap: 4500,
    url:
      site === "workday"
        ? "https://fixture.wd1.myworkdayjobs.com/en-US/careers/job/Role_R1/apply"
        : "https://boards.greenhouse.io/fixture/jobs/123",
  });
  const { doc } = h;
  let adds = 0,
    clicks = 0;
  const add = doc.querySelector("#add");
  if (add)
    add.onclick = () => {
      adds++;
      add.insertAdjacentHTML(
        "beforebegin",
        work(doc.querySelectorAll('[data-automation-id="company"]').length + 1),
      );
    };
  doc.querySelector("#go,#submit_app").onclick = () => clicks++;
  const { reasons, reports } = await runSite(
    h,
    site,
    jobsRecovery,
    boundProfile,
    autoSubmit,
  );
  return {
    ...h,
    adds,
    clicks,
    reasons,
    reports,
    values: [...doc.querySelectorAll("input")].map((n) => n.value),
  };
}

for (const recovery of [false, true]) {
  test(`Workday preserves edits and restores just the missing job (resume=${recovery})`, async (t) => {
    const h = await visit(
      t,
      "workday",
      workday(work(1, "Alpha", "Analyst", "My city")),
      recovery,
    );
    assert.equal(h.adds, 1);
    assert.deepEqual(h.values, [
      "Alpha",
      "Analyst",
      "My city",
      "Beta",
      "Writer",
      "Seattle",
    ]);
    assert.equal(h.clicks, 1);
    assert.ok(h.reasons.includes("employment"));
    assert.ok(
      h.reports.some((steps) =>
        steps.some(
          (s) => s.name === "employment" && s.done === 1 && s.total === 2,
        ),
      ),
    );
    const jobs = h.reports.at(-1).find((s) => s.name === "employment");
    assert.deepEqual([jobs.state, jobs.done, jobs.total], ["checked", 2, 2]);
  });
}
test("Workday continues a partial row without adding another one", async (t) => {
  const h = await visit(
    t,
    "workday",
    workday(work(1, "Alpha", "Analyst", "Mine") + work(2, "Beta")),
    true,
  );
  assert.equal(h.adds, 0);
  assert.deepEqual(h.values, [
    "Alpha",
    "Analyst",
    "Mine",
    "Beta",
    "Writer",
    "Seattle",
  ]);
  assert.equal(h.clicks, 1);
});
test("reconnecting to an unchanged step cannot replay Next or Submit", async (t) => {
  const jobs = { ...history, jobData: [] };
  for (const [site, html, reason] of [
    [
      "workday",
      workday('<label>Other<input value="me"></label>'),
      "next_unanswered",
    ],
    [
      "greenhouse",
      '<div id="application"><form id="application_form"><label>Other<input value="me"></label><button type="button" id="submit_app">Submit</button></form></div>',
      "submission-unconfirmed",
    ],
  ]) {
    const first = await visit(t, site, html, false, jobs);
    assert.equal(first.clicks, 1, site + " " + first.phases);
    const recovered = await visit(
      t,
      site,
      first.doc.body.innerHTML,
      true,
      jobs,
    );
    assert.equal(recovered.clicks, 0, site);
    assert.ok(
      [...recovered.phases, ...recovered.reasons].includes(reason),
      recovered.phases.join(","),
    );
  }
});
test("an unanswered Next stays blocked when a missing footer can reappear during fill", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "adp",
    html: '<form data-jobs-navigation="next"><input value="existing"></form>',
  });
  const root = doc.querySelector("form");
  const reports = [];
  const { setMessage } = w.JobsAutomatic.observe({
    jobsRecovery: true,
    getProfile: async () => profile,
    ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
    setMessage: (phase, meta) => reports.push(meta?.reason || phase),
  });
  let fills = 0;
  await w.JobsAutomatic.advance({
    root,
    profile,
    setMessage,
    action: "fill",
    resolveNavigation: () => ({
      action: "next",
      target: root.querySelector("button"),
    }),
    fill: () => {
      fills++;
      root.append(doc.createElement("button"));
    },
  });
  assert.deepEqual([fills, reports.includes("next_unanswered")], [0, true]);
});
test("legacy Greenhouse still holds an ambiguous job after losing the extension context", async (t) => {
  const jobs = {
    ...history,
    jobData: [first, { ...second, company: "Alpha" }],
  };
  const page = `<div id="application"><form id="application_form">
    <div id="employment_section"><div class="employment">
      <input id="employment_company_name_0" value="Alpha">
      <input id="employment_title_0">
    </div></div>
    <button type="button" id="submit_app">Submit</button>
  </form></div>`;
  const initial = await visit(t, "greenhouse", page, false, jobs);
  assert.equal(initial.clicks, 0);
  const saved = initial.doc.querySelector("#application").outerHTML;
  for (const automatic of [false, true]) {
    const h = await visit(t, "greenhouse", saved, true, jobs, automatic);
    assert.equal(h.clicks, 0);
    assert.equal(h.phases.at(-1), "complete-manually");
    assert.ok(h.reasons.includes("history_review_experience"));
    assert.equal(
      h.reports.at(-1).find((s) => s.name === "employment").state,
      "held",
    );
    assert.deepEqual(h.values, ["Alpha", ""]);
    assert.equal(h.requests.length, 0);
  }
});

// A reconnect restores the file and the site's receipt, never a cached step.
for (const [site, url, html, acknowledge] of [
  [
    "freshteam",
    "https://fixture.freshteam.com/jobs/123",
    '<div id="applicant-form" style="display: block;"><input type="file" id="uploadFile"><label id="uploadValue">Other.pdf</label><form><input type="email" id="applicant_lead_attributes[email]"><button type="button">Submit</button></form></div>',
    (doc) => (doc.querySelector("#uploadValue").textContent = "Original.pdf"),
  ],
  [
    "breezy",
    "https://fixture.breezy.hr/p/abc-engineer/apply",
    '<form class="application-container"><div class="file-input-container"><input type="file" name="cResume"><div class="error-container">Invalid file</div></div><input type="email" name="cEmail"><button type="button" ng-click="apply()">Submit</button></form>',
    (doc) => {
      doc.querySelector(".error-container").outerHTML =
        `<a ng-if="candidate.resume.file_name">Original.pdf</a><div class="resume"><span ng-if="!uploadingResume && candidate.resume.file_name">Attached</span></div>`;
    },
  ],
]) {
  test(
    site +
      " holds a conflicting upload, then rechecks the site's receipt without re-uploading",
    async (t) => {
      const current = {
        ...profile,
        educationData: [],
        resumeData: { fileName: "Original.pdf", resumeBase64: "JVBERg==" },
      };
      for (const recovery of [false, true]) {
        const h = await adapterPage(t, {
          site,
          url,
          html,
          boundProfile: current,
        });
        const { w, doc } = h;
        const input = doc.querySelector('input[type="file"]');
        const file = new w.File(
          ["own"],
          recovery ? "Original.pdf" : "Other.pdf",
        );
        Object.defineProperty(input, "files", {
          value: [file],
          writable: true,
        });
        let clicks = 0,
          changes = 0;
        input.onchange = () => changes++;
        doc.querySelector("button").onclick = () => clicks++;
        if (recovery) acknowledge(doc);
        const { reports, reasons } = await runSite(
          h,
          site,
          recovery,
          current,
          !recovery,
        );
        const steps = reports.at(-1);
        assert.equal(
          steps?.find((s) => s.name === "resume")?.state,
          recovery ? "checked" : "held",
          JSON.stringify(h.phases),
        );
        if (!recovery) {
          assert.ok(!steps.some((s) => s.state === "checked"));
          assert.ok(
            reasons.includes(
              site === "freshteam" ? "resume_review" : "upload_failed",
            ),
          );
        }
        assert.equal(
          h.value("input[type=email]"),
          recovery ? current.contactData.email : "",
        );
        assert.equal(input.files[0], file);
        assert.deepEqual([changes, clicks], [0, 0]);
      }
    },
  );
}
