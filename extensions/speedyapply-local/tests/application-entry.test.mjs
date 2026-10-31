import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { readModule } from "./helpers/module-source.mjs";

const routing = await readModule(
  new URL("../source/content/routing.js", import.meta.url),
  "utf8",
);

test("the iCIMS wrapper delegates to its content frame without claiming or timing out an Apply", async (t) => {
  const p = await adapterPage(t, {
    html: '<iframe id="icims_content_iframe"></iframe>',
    url: "https://example.icims.com/jobs/123/engineer/job",
  });
  p.w.chrome.runtime.sendMessage = async () =>
    assert.fail("the wrapper cannot claim Apply");
  await p.w.jobsOpenApplication(
    {
      page: /\/job$/,
      frame: "iframe#icims_content_iframe",
      steps: [{ find: "a", name: "Apply for this job online" }],
    },
    { ctx: { isInvalid: false }, setMessage: (phase) => p.phases.push(phase) },
  );
  assert.deepEqual(p.phases, ["opening-application"]);
});
// Synthetic controls reproduce the observed public selectors in the survey.
const entries = [
  [
    "workday",
    "https://example.wd5.myworkdayjobs.com/en-US/careers/job/City/Role_R1",
    '<a data-automation-id="adventureButton">Apply</a>',
  ],
  [
    "lever",
    "https://jobs.eu.lever.co/example/123",
    '<a data-qa="show-page-apply">Apply</a>',
  ],
  [
    "icims",
    "https://jobs-example.icims.com/jobs/123/engineer/job",
    "<a>Apply for this job online</a>",
  ],
  [
    "workable",
    "https://apply.workable.com/example/j/123/",
    '<a data-ui="apply-button">Apply for this job</a>',
  ],
  [
    "rippling",
    "https://ats.rippling.com/example/jobs/123",
    '<button data-testid="Apply now">Apply now</button>',
  ],
  [
    "breezy",
    "https://example.breezy.hr/p/123-engineer",
    '<a href="/p/123-engineer/apply">申请职位</a>',
  ],
  [
    "ashby",
    "https://jobs.ashbyhq.com/example/123",
    "<button>Apply for this Job</button>",
  ],
  [
    "paylocity",
    "https://recruiting.paylocity.com/Recruiting/Jobs/Details/123",
    '<a href="/Recruiting/Jobs/Apply/123">Apply</a>',
  ],
  [
    "pinpoint",
    "https://example.pinpointhq.com/en/postings/123",
    '<a href="/en/postings/123/applications/new">Apply Now</a>',
  ],
  [
    "comeet",
    "https://www.comeet.com/jobs/example/12.34/engineer/56.78",
    '<button id="showApplyForm" data-qa="applyButton">Apply for this job</button>',
  ],
  [
    "adp",
    "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?jobId=123",
    '<button id="recruitment_jobDescription_candidateApply">Apply</button>',
  ],
  [
    "jobvite",
    "https://jobs.jobvite.com/example/job/123",
    '<a href="/example/job/123/apply">Apply</a>',
  ],
  [
    "tiktok",
    "https://lifeattiktok.com/search/123",
    '<a href="/resume/123/apply" target="_blank"><button data-tracking="job-apply-button">Apply to this job</button></a>',
  ],
  [
    "bamboohr",
    "https://example.bamboohr.com/careers/123/",
    '<button data-bi-id="careers-site-apply-button">申请此职位</button>',
  ],
  [
    "phenom",
    "https://careers.example.test/global/en/job/123/Engineer",
    '<a data-ph-at-id="apply-link" target="_blank">Apply</a>',
  ],
  [
    "dayforce",
    "https://jobs.dayforcehcm.com/en-US/example/candidateportal/jobs/123",
    '<button test-id="apply-button">Apply</button>',
  ],
  [
    "oracle",
    "https://example.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/123",
    '<button aria-label="APPLY NOW">Apply now</button>',
  ],
];

for (const [site, url, html] of entries) {
  test(`${site}: its observed entry uses one claim and never starts a form adapter on the posting`, async (t) => {
    const p = await adapterPage(t, { url, html });
    p.w.eval(routing);
    const route = p.w.jobsAdapterRoutes.find((row) => row.id === site);
    if (site === "phenom") p.doc.head.setAttribute("data-ph-id", "fixture");
    assert(
      route.pattern?.test(url) || p.doc.querySelector(route.selector),
      "route recognizes the posting",
    );
    assert(p.w.jobsEntryPage(route.entry));
    let clicked = 0,
      claims = 0,
      formRuns = 0;
    p.w.JobsPageSession = { run: () => formRuns++ };
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.type, "jobs:application-run");
      assert.equal(message.action, "enter");
      return { data: { ok: ++claims === 1 } };
    };
    const button = p.w.jobsStepControl(route.entry.steps[0]);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      clicked++;
      if (site === "workday") {
        p.doc.body.insertAdjacentHTML(
          "beforeend",
          '<a data-automation-id="applyManually">Apply Manually</a>',
        );
        p.doc.querySelector('[data-automation-id="applyManually"]').onclick =
          () => clicked++;
      }
    });
    const controller = new p.w.AbortController();
    const options = {
      entering: true,
      ctx: {
        signal: controller.signal,
        get isInvalid() {
          return controller.signal.aborted;
        },
      },
      setMessage: (phase) => p.phases.push(phase),
    };
    await p.w.jobsRunAdapter(route, options);
    assert.equal(clicked, site === "workday" ? 2 : 1);
    assert.equal(claims, 1);
    assert.equal(formRuns, 0);
    await p.w.jobsRunAdapter(route, options);
    assert.equal(
      clicked,
      site === "workday" ? 2 : 1,
      "returning cannot click twice",
    );
    assert(p.phases.includes("opening-application"));
    controller.abort();
  });
}

test("same-URL BambooHR expansion resumes the form; hidden Apply and submit controls are never entry candidates", async (t) => {
  const p = await adapterPage(t, {
    url: "https://example.bamboohr.com/careers/123",
    html: '<div hidden><button data-bi-id="careers-site-apply-button">Apply</button></div><button id="entry" data-bi-id="careers-site-apply-button">Apply</button><button id="submit" type="submit">Submit Application</button>',
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "bamboohr");
  let resumed = 0,
    submits = 0;
  p.doc.querySelector("#submit").onclick = () => submits++;
  p.doc.querySelector("#entry").onclick = () =>
    p.doc.body.insertAdjacentHTML(
      "beforeend",
      '<form id="job-application-form"><input></form>',
    );
  p.w.chrome.runtime.sendMessage = async () => ({ data: { ok: true } });
  await p.w.jobsRunAdapter(route, {
    entering: true,
    ctx: { isInvalid: false },
    setMessage: () => {},
    restart: () => resumed++,
  });
  assert.equal(resumed, 1);
  assert.equal(submits, 0);
  assert.equal(p.w.jobsEntryPage(route.entry), false);
});

test("an entry paused while waiting for its claim cannot click after the reply", async (t) => {
  const p = await adapterPage(t, { url: entries[1][1], html: entries[1][2] });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "lever");
  const controller = new p.w.AbortController();
  const gate = Promise.withResolvers();
  let clicked = 0;
  p.doc.querySelector("a").onclick = () => clicked++;
  p.w.chrome.runtime.sendMessage = () => gate.promise;
  const run = p.w.jobsRunAdapter(route, {
    entering: true,
    ctx: {
      signal: controller.signal,
      get isInvalid() {
        return controller.signal.aborted;
      },
    },
    setMessage: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  gate.resolve({ data: { ok: true } });
  await run;
  assert.equal(clicked, 0);
});

test("all 30 routes retain their adapter; no unobserved entry is guessed for the report gaps", async (t) => {
  const p = await adapterPage(t, { html: "" });
  p.w.eval(routing);
  assert.equal(p.w.jobsAdapterRoutes.length, 30);
  assert.deepEqual(
    Array.from(
      p.w.jobsAdapterRoutes.filter((row) => row.entry),
      (row) => row.id,
    ),
    entries.map((row) => row[0]),
  );
  for (const id of [
    "greenhouse",
    "jazzhr",
    "successfactors",
    "smartrecruiters",
    "freshteam",
    "dover",
    "gusto",
    "polymer",
    "ultipro",
    "tesla",
    "eightfold",
    "seek",
    "indeed",
  ])
    assert.equal(
      p.w.jobsAdapterRoutes.find((row) => row.id === id).entry,
      undefined,
      id,
    );
});
