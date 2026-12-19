import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { readTestModule } from "./helpers/module-source.mjs";

const routing = await readTestModule("source/content/routing.js");

test("the iCIMS wrapper delegates to its content frame without claiming or timing out an Apply", async (t) => {
  const p = await adapterPage(t, {
    html: '<iframe id="icims_content_iframe"></iframe>',
    url: "https://example.icims.com/jobs/123/engineer/job",
  });
  p.w.chrome.runtime.sendMessage = async () =>
    assert.fail("the wrapper cannot claim Apply");
  p.w.eval(routing);
  await p.w.jobsOpenApplication(
    p.w.jobsAdapterRoutes.find((row) => row.id === "icims").entry,
    { ctx: { isInvalid: false }, setMessage: (phase) => p.phases.push(phase) },
  );
  assert.deepEqual(p.phases, ["opening-application"]);
});

test("iCIMS: a short Apply link uses the platform action query, excluding referrals and hidden or disabled copies", async (t) => {
  for (const query of [
    "mode=apply&apply=yes&in_iframe=1",
    "in_iframe=1&mode=apply&apply=yes",
    "in_iframe=1&mode=apply",
    "mode=apply",
  ]) {
    const p = await adapterPage(t, {
      url: "https://jobs-example.icims.com/jobs/123/engineer/job?in_iframe=1",
      html: `<a href="/jobs/123/engineer/referral?in_iframe=1">Submit a Referral</a>
        <a href="/jobs/123/engineer/job?mode=applyLater">Apply</a>
        <a hidden href="/jobs/123/engineer/job?${query}">Apply</a>
        <a aria-disabled="true" href="/jobs/123/engineer/job?${query}">Apply</a>
        <a id="entry" href="/jobs/123/engineer/job?${query}">Apply</a>`,
    });
    p.w.eval(routing);
    const route = p.w.jobsAdapterRoutes.find((row) => row.id === "icims");
    assert.equal(
      p.w.jobsStepControl(route.entry.steps[0]),
      p.doc.querySelector("#entry"),
      query,
    );
    let claims = 0;
    const clicked = [];
    p.w.chrome.runtime.sendMessage = async () => ({
      data: { ok: ++claims === 1 },
    });
    for (const link of p.doc.querySelectorAll("a"))
      link.addEventListener("click", (event) => {
        event.preventDefault();
        clicked.push(link.id);
      });
    const options = {
      entering: true,
      ctx: { isInvalid: false },
      setMessage: (phase) => p.phases.push(phase),
    };
    await withFixtureClock(p.w, () => p.w.jobsRunAdapter(route, options));
    assert.equal(claims, 1);
    assert.deepEqual(clicked, ["entry"]);
    await p.w.jobsRunAdapter(route, options);
    assert.deepEqual(
      clicked,
      ["entry"],
      "the entry claim prevents a second click",
    );
    assert(!p.phases.includes("entry-unavailable"));
  }
});
test("Avature self-complete stays within the same pipeline and respects a login or upload in progress", async (t) => {
  const url =
    "https://fixture.avature.net/en_US/externalCareers/JobApplication?pipelineId=123";
  const p = await adapterPage(t, {
    url,
    html: `<form id="submitForm" class="form--login"><input id="username"><input type="password"></form>
  <a id="methodButton--later" class="uploadResumeTriggerLater">Without Resume</a>
  <form id="manualRegisterMethodsForm"><button id="uploadFileResume" hidden>Continue</button></form>`,
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "avature");
  const stage = p.w.jobsEntryStage(route.entry);
  const link = p.doc.querySelector("a");
  const target = url.replace("JobApplication", "Register");
  const control = () => p.w.jobsStepControl(stage.steps[0]);
  for (const bad of [
    target.replace("123", "456"),
    target.replace("fixture.", "other."),
    target.replace("en_US", "de_DE"),
    target + "&pipelineId=123",
    target + "&folderId=123",
    target.replace("https:", "http:"),
    url,
  ]) {
    link.href = bad;
    assert(!control(), bad);
  }
  link.href = target;
  assert.equal(control(), link);
  p.doc.querySelector("#username").value = "started";
  assert(!control());
  p.doc.querySelector("#username").value = "";
  p.doc.querySelector("button").hidden = false;
  assert(!control());
  p.doc.querySelector("button").hidden = true;
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.action, "continue-entry");
    p.doc.querySelector("#username").value = "edited";
    return { data: { ok: true } };
  };
  let clicks = 0;
  link.onclick = () => clicks++;
  await p.w.jobsOpenApplication(stage, {
    ctx: { isInvalid: false },
    autofillSettings: { autoClickNextPage: true },
    setMessage: (phase) => p.phases.push(phase),
  });
  assert.equal(clicks, 0);
  assert.equal(p.phases.at(-1), "choose-application-method");
});

// Synthetic controls reproduce the observed public selectors in the survey.
const entries = [
  [
    "avature",
    "https://jobs.intuit.com/job/city/engineer/123/987654",
    '<a class="job-apply" href="https://intuit.avature.net/externalCareers/JobApplication?pipelineId=456">Apply Now</a>',
  ],
  [
    "workday",
    "https://example.wd5.myworkdayjobs.com/en-US/careers/job/City/Role_R1",
    '<a data-automation-id="adventureButton">Apply</a>',
  ],
  [
    "greenhouse",
    "https://www.epicgames.com/site/careers/jobs/123?gh_jid=123",
    '<span class="ue-onclick-wrap" role="button"><button class="applyNowButton" type="button">申请该职位</button></span>',
  ],
  [
    "lever",
    "https://jobs.eu.lever.co/example/123",
    '<a data-qa="show-page-apply">Apply</a>',
  ],
  [
    "successfactors",
    "https://careers.example.test/job/Engineer/123/",
    `<div class="jobDisplayShell"><h1 id="job-title">Engineer</h1>
       <a class="dialogApplyBtn" href="/talentcommunity/apply/123/?locale=en_US">Apply now</a>
     </div><script src="/platform/js/j2w/min/j2w.apply.min.js?h=fixture"></script>`,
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
    "smartrecruiters",
    "https://jobs.smartrecruiters.com/Fixture/744000000000001-engineer",
    '<a class="js-oneclick" data-sr-track="apply">Loading</a><a class="js-oneclick" data-sr-track="applyWithSmartr">Sign in</a><a class="js-oneclick" data-sr-track="apply" href="https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa">I\'m interested</a>',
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
    "gusto",
    "https://jobs.gusto.com/postings/example-engineer-11111111-1111-4111-8111-111111111111",
    '<a href="/postings/example-engineer-11111111-1111-4111-8111-111111111111/applicants/new">Apply for Engineer</a>',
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
    "ultipro",
    "https://recruiting2.ultipro.com/fixture/JobBoard/12345678-abcd-1234-abcd-123456789abc/OpportunityDetail?opportunityId=12345678-0000-1234-abcd-123456789abc",
    `<ukg-button id="SignInButton">登录</ukg-button>
     <ukg-button data-automation="apply-now-button" hidden>立即申请</ukg-button>
     <ukg-button data-automation="apply-now-button" disabled>立即申请</ukg-button>
     <ukg-button data-automation="apply-now-button" id="entry">立即申请</ukg-button>`,
  ],
  [
    "tesla",
    "https://www.tesla.com/careers/search/job/123",
    '<a class="tds-btn" href="/careers/search/job/apply/123" target="_blank">Apply</a>',
  ],
  [
    "tiktok",
    "https://lifeattiktok.com/search/123",
    '<a href="/resume/123/apply" target="_blank"><button data-tracking="job-apply-button">Apply to this job</button></a>',
  ],
  [
    "eightfold",
    "https://example.eightfold.ai/careers/job/123",
    '<a href="/careers/apply?pid=123">Apply now</a>',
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
    const timeouts = [];
    p.w.JobsDiagnostics.entryTimeout = (ats, since) =>
      timeouts.push([ats, p.w.Date.now() - since]);
    p.w.JobsPageSession = { run: () => formRuns++ };
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.type, "jobs:application-run");
      assert.equal(message.action, "enter");
      if (site === "smartrecruiters")
        assert.equal(message.entryTarget, button.href);
      return { data: { ok: ++claims === 1 } };
    };
    if (site === "ultipro")
      for (const host of p.doc.querySelectorAll("ukg-button"))
        host.attachShadow({ mode: "open" }).innerHTML =
          '<button type="button" part="native"><slot></slot></button>';
    // The shared entry runner skips earlier steps when the action is visible.
    const button = route.entry.steps
      .map((step) => p.w.jobsStepControl(step))
      .find(Boolean);
    if (site === "ultipro")
      assert.equal(button, p.doc.querySelector("#entry").shadowRoot.firstChild);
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
    // The page shows nothing after the click. The entry keeps "opening" for
    // the whole wait and only then asks the person to open the application.
    let waited = 0;
    await withFixtureClock(p.w, async () => {
      const started = p.w.Date.now();
      await p.w.jobsRunAdapter(route, options);
      waited = p.w.Date.now() - started;
    });
    assert.equal(clicked, site === "workday" ? 2 : 1);
    assert.equal(claims, 1);
    assert.equal(formRuns, 0);
    assert.deepEqual(p.phases.slice(-2), [
      "opening-application",
      "entry-opened",
    ]);
    assert(waited >= 10000, "the page had its whole wait to answer");
    await p.w.jobsRunAdapter(route, options);
    assert.equal(p.phases.at(-1), "entry-claimed");
    assert.deepEqual(
      timeouts,
      [[site, 10000]],
      "only the actual click timed out",
    );
    assert.equal(
      clicked,
      site === "workday" ? 2 : 1,
      "returning cannot click twice",
    );
    controller.abort();
  });
}

function successFactorsMenu(position, id = "123") {
  return `<div class="btn-group btn-social-apply">
    <button id="open-${position}" class="dropdown-toggle" data-toggle="dropdown" href="/talentcommunity/apply/${id}/?locale=fr_FR">Postuler</button>
    <ul class="dropdown-menu" hidden>
      <li><a class="applyOption" href="#" id="applyOption-${position}-linkedin">LinkedIn</a></li>
      <li><a class="applyOption" href="#" id="applyOption-${position}-manual">Postuler</a></li>
    </ul>
  </div>`;
}

for (const [scenario, expected] of [
  ["closed", ["open-top", "applyOption-top-manual"]],
  ["already open", ["applyOption-bottom-manual"]],
  ["hidden top", ["open-bottom", "applyOption-bottom-manual"]],
  ["wrong posting", []],
  ["LinkedIn only", []],
  ["external option", []],
  ["provider changed during claim", []],
  ["paused during expansion", ["open-top"]],
]) {
  test(`SuccessFactors social apply: ${scenario}`, async (t) => {
    const id = scenario === "wrong posting" ? "456" : "123";
    const p = await adapterPage(t, {
      url: "https://jobs.example.test/job/Role/123/?locale=fr_FR",
      html: `<div class="jobDisplayShell">
        <h1 id="job-title">Role</h1>
        <a class="dialogApplyBtn" href="/talentcommunity/apply/456/">Other role</a>
        <a class="dialogApplyBtn" href="https://other.test/talentcommunity/apply/123/">Other site</a>
        <a style="display:none" class="dialogApplyBtn" href="/talentcommunity/apply/123/">Apply</a>
        ${successFactorsMenu("top", id)}${successFactorsMenu("bottom", id)}
      </div><script src="/platform/js/j2w/min/j2w.apply.min.js"></script>`,
    });
    p.w.eval(routing);
    const route = p.w.jobsAdapterRoutes.find(
      (row) => row.id === "successfactors",
    );
    const menus = p.doc.querySelectorAll(".btn-social-apply");
    if (scenario === "hidden top") menus[0].hidden = true;
    const changed = scenario === "provider changed during claim";
    if (scenario === "already open" || changed)
      menus[1].querySelector("ul").hidden = false;
    if (scenario === "LinkedIn only")
      p.doc
        .querySelectorAll('[id$="-manual"]')
        .forEach((node) => node.remove());
    if (scenario === "external option")
      for (const item of p.doc.querySelectorAll('[id$="-manual"]'))
        item.href = "https://provider.example.test/apply/";
    const actions = [];
    const controller = new p.w.AbortController();
    let claims = 0;
    p.w.chrome.runtime.sendMessage = async (message) => {
      assert.equal(message.type, "jobs:application-run");
      assert.equal(message.action, "enter");
      if (changed)
        menus[1].querySelector('[id$="-manual"]').id =
          "applyOption-new-linkedin";
      return { data: { ok: ++claims === 1 } };
    };
    p.doc.addEventListener("click", (event) => {
      event.preventDefault();
      const node = event.target;
      actions.push(node.id);
      if (node.matches("button")) {
        if (scenario === "paused during expansion") controller.abort();
        p.w.setTimeout(() => (node.nextElementSibling.hidden = false), 20);
      }
    });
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
    await withFixtureClock(p.w, () => p.w.jobsRunAdapter(route, options));
    assert.deepEqual(actions, expected);
    assert.equal(claims, Number(changed || expected.length > 0));
    if (expected.length && !controller.signal.aborted) {
      await withFixtureClock(p.w, () => p.w.jobsRunAdapter(route, options));
      assert.deepEqual(
        actions,
        expected,
        "a repeated run must not apply again",
      );
    }
  });
}

test("an initially hidden UKG posting waits for its first render before timing out", async (t) => {
  const [, url] = entries.find(([id]) => id === "ultipro");
  const p = await adapterPage(t, {
    url,
    html: '<ukg-button data-automation="apply-now-button">立即申请</ukg-button>',
  });
  p.w.eval(routing);
  const { entry } = p.w.jobsAdapterRoutes.find((row) => row.id === "ultipro");
  let visibility = "hidden";
  Object.defineProperty(p.doc, "visibilityState", { get: () => visibility });
  const wait = p.w.JobsDOMWait.until;
  const timeouts = [];
  p.w.JobsDOMWait.until = (read, options) => {
    timeouts.push(options.timeout);
    return wait(read, options);
  };
  let claims = 0;
  let clicks = 0;
  p.w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.type, "jobs:application-run");
    assert.equal(message.action, "enter");
    return { data: { ok: ++claims === 1 } };
  };
  const lifecycle = new p.w.AbortController();
  t.after(() => lifecycle.abort());
  const open = p.w.jobsOpenApplication(entry, {
    ctx: { signal: lifecycle.signal },
    setMessage: (phase) => p.phases.push(phase),
  });
  assert.deepEqual(timeouts, [null]);
  assert.equal(claims, 0);
  assert.deepEqual(p.phases, ["waiting-application-entry"]);

  visibility = "visible";
  p.doc.dispatchEvent(new p.w.Event("visibilitychange"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(timeouts, [null, 10000]);
  const host = p.doc.querySelector("ukg-button");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML =
    '<button part="native" type="button"><slot></slot></button>';
  shadow.firstElementChild.onclick = () => clicks++;
  host.classList.add("hydrated");
  for (let turn = 0; !clicks && turn < 1000; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  // The click is made; leaving the page ends the wait for its answer.
  lifecycle.abort();
  await open;
  assert.equal(claims, 1);
  assert.equal(clicks, 1);
  assert(!p.phases.includes("entry-unavailable"));
});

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

test("Epic only opens the matching Greenhouse posting and leaves an open frame alone", async (t) => {
  const [, url, html] = entries.find(([id]) => id === "greenhouse");
  const p = await adapterPage(t, {
    url,
    html: '<button class="applyNowButton" type="button">Apply</button>' + html,
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "greenhouse");
  for (const other of [
    url.replace("gh_jid=123", "gh_jid=456"),
    url + "&gh_jid=123",
    url.replace("www.epicgames.com", "careers.example.test"),
    url.replace("/jobs/123", "/jobs"),
    url.replace("https:", "http:"),
  ]) {
    assert.equal(route.pattern.test(other), false);
    assert.equal(p.w.jobsEntryPage(route.entry, other), false);
  }
  assert.equal(
    p.w.jobsStepControl(route.entry.steps[0]),
    p.doc.querySelector("span button"),
  );
  p.doc.body.insertAdjacentHTML(
    "beforeend",
    '<iframe src="https://job-boards.greenhouse.io/embed/job_app?for=fixture&amp;token=123"></iframe>',
  );
  p.w.chrome.runtime.sendMessage = async () => assert.fail("already open");
  await p.w.jobsOpenApplication(route.entry, {
    ctx: { isInvalid: false },
    setMessage: (phase) => p.phases.push(phase),
  });
  assert.deepEqual(p.phases, ["opening-application"]);
});

test("all 31 routes retain their adapter; no unobserved entry is guessed for the report gaps", async (t) => {
  const p = await adapterPage(t, { html: "" });
  p.w.eval(routing);
  assert.equal(p.w.jobsAdapterRoutes.length, 31);
  assert.deepEqual(
    Array.from(
      p.w.jobsAdapterRoutes.filter((row) => row.entry),
      (row) => row.id,
    ),
    entries.map((row) => row[0]),
  );
  for (const id of [
    "jazzhr",
    "freshteam",
    "dover",
    "polymer",
    "seek",
    "indeed",
  ])
    assert.equal(
      p.w.jobsAdapterRoutes.find((row) => row.id === id).entry,
      undefined,
      id,
    );
});

test("SmartRecruiters, Gusto, Tesla and Eightfold application pages stay form pages of the same route", async (t) => {
  for (const [site, url, html] of [
    [
      "smartrecruiters",
      "https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa/screening",
      "<oc-screening-questions></oc-screening-questions>",
    ],
    [
      "gusto",
      "https://jobs.gusto.com/postings/example-engineer-11111111-1111-4111-8111-111111111111/applicants/new",
      '<form id="job-applicant-form"><input></form>',
    ],
    [
      "tesla",
      "https://www.tesla.com/careers/search/job/apply/123",
      '<form><div id="step--personal"></div></form>',
    ],
    [
      "eightfold",
      "https://example.eightfold.ai/careers/apply?pid=123",
      '<div id="pcsx"><div id="apply-form-container"><div class="applyFormContainer-x"><form><input></form></div></div></div>',
    ],
  ]) {
    const p = await adapterPage(t, { url, html });
    p.w.eval(routing);
    const route = p.w.jobsAdapterRoutes.find((row) => row.pattern?.test(url));
    assert.equal(route?.id, site);
    assert.equal(p.w.jobsEntryPage(route.entry), false, site);
  }
});

test("UltiPro entry is limited to the posting and skips an open application form", async (t) => {
  const [, posting] = entries.find(([id]) => id === "ultipro");
  const p = await adapterPage(t, {
    url: posting,
    html: '<div id="OpportunityApply" hidden></div>',
  });
  p.w.eval(routing);
  const { entry } = p.w.jobsAdapterRoutes.find((row) => row.id === "ultipro");
  assert(p.w.jobsEntryPage(entry));
  assert(
    p.w.jobsEntryPage(
      entry,
      posting.replace("recruiting2.ultipro.com", "recruiting.ultipro.ca"),
    ),
  );
  for (const url of [
    posting.replace("OpportunityDetail", "QuickApply"),
    "https://signin-us.ultipro.com/u/login",
    posting.split("?")[0],
  ])
    assert.equal(p.w.jobsEntryPage(entry, url), false);
  p.doc.querySelector("#OpportunityApply").hidden = false;
  assert.equal(p.w.jobsEntryPage(entry), false);
});

test("a company-domain Eightfold career site is recognized by its page, for the posting, sign-in and form", async (t) => {
  for (const [url, html, entering] of [
    [
      "https://careers.example.test/careers/job/123",
      '<div id="pcsx"><a href="/careers/apply?pid=123">Apply now</a></div>',
      true,
    ],
    [
      "https://careers.example.test/careers/apply?pid=123",
      '<div id="pcsx"><div id="candidate-auth-v2-modal"><input id="auth-entry-email-input"></div></div>',
      false,
    ],
    [
      "https://careers.example.test/careers/apply?pid=123",
      '<div id="pcsx"><div id="apply-form-container"><form><input></form></div></div>',
      false,
    ],
  ]) {
    const p = await adapterPage(t, { url, html });
    p.w.eval(routing);
    const route = p.w.jobsAdapterRoutes.find(
      (row) =>
        row.pattern?.test(url) ||
        (row.selector && p.doc.querySelector(row.selector)),
    );
    assert.equal(route?.id, "eightfold", url);
    assert.equal(p.w.jobsEntryPage(route.entry), entering, html);
  }
  // A page that only shares the path shape is not an Eightfold site.
  const p = await adapterPage(t, {
    url: "https://careers.example.test/careers/job/123",
    html: '<a href="/careers/apply?pid=123">Apply now</a>',
  });
  p.w.eval(routing);
  assert.equal(
    p.w.jobsAdapterRoutes.find(
      (row) =>
        row.pattern?.test("https://careers.example.test/careers/job/123") ||
        (row.selector && p.doc.querySelector(row.selector)),
    ),
    undefined,
  );
});

test("Eightfold opens the visible SmartApply button on a company-domain posting", async (t) => {
  const p = await adapterPage(t, {
    url: "https://careers.example.test/careers/job/123",
    html: `<button data-test-id="apply-button">Apply</button>
      <div id="EFSmartApplyContainer">
        <button role="link" data-test-id="apply-button" hidden>立即申请</button>
        <button role="link" data-test-id="apply-button" disabled>立即申请</button>
        <button role="link" data-test-id="apply-button" id="entry"><span>立即申请</span></button>
      </div>`,
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "eightfold");
  assert(p.doc.querySelector(route.selector));
  const clicks = [];
  for (const button of p.doc.querySelectorAll("button"))
    button.onclick = () => clicks.push(button.id);
  const claims = [];
  p.w.chrome.runtime.sendMessage = async ({ type, action }) => {
    claims.push([type, action]);
    return { data: { ok: claims.length === 1 } };
  };
  const run = () =>
    p.w.jobsRunAdapter(route, {
      entering: true,
      ctx: { isInvalid: false },
      setMessage: (phase) => p.phases.push(phase),
    });
  await withFixtureClock(p.w, run);
  assert.deepEqual(claims, [["jobs:application-run", "enter"]]);
  assert.deepEqual(clicks, ["entry"]);
  assert(!p.phases.includes("waiting-application-entry"));
  await withFixtureClock(p.w, run);
  assert.deepEqual(clicks, ["entry"]);
});

test("aborting after an Apply click never records a timeout", async (t) => {
  const [site, url, html] = entries.find(([id]) => id === "lever");
  const p = await adapterPage(t, { url, html });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === site);
  const controller = new p.w.AbortController();
  p.w.chrome.runtime.sendMessage = async () => ({ data: { ok: true } });
  p.w.JobsDiagnostics.entryTimeout = () => assert.fail("interrupted wait");
  p.w.jobsStepControl(route.entry.steps[0]).onclick = (event) => {
    event.preventDefault();
    p.w.setTimeout(() => controller.abort(), 1000);
  };
  await withFixtureClock(p.w, () =>
    p.w.jobsRunAdapter(route, {
      entering: true,
      ctx: { signal: controller.signal },
      setMessage() {},
    }),
  );
  assert.ok(controller.signal.aborted);
});

test("an Apply that opens the application in a new tab says where it went, without the wait", async (t) => {
  const [site, url, html] = entries.find(([id]) => id === "lever");
  const p = await adapterPage(t, { url, html });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === site);
  const heard = [];
  p.w.JobsDiagnostics.entryTimeout = () => assert.fail("the new tab answered");
  p.w.chrome.runtime.onMessage = {
    addListener: (listener) => heard.push(listener),
  };
  p.w.chrome.runtime.sendMessage = async () => ({ data: { ok: true } });
  let clicked = 0;
  p.w
    .jobsStepControl(route.entry.steps[0])
    .addEventListener("click", (event) => {
      event.preventDefault();
      clicked++;
      // The worker saw a tab this tab opened join its application. Another
      // extension's message of the same name is not that.
      for (const listener of heard) {
        listener({ type: "jobs:application-tab-opened" }, { id: "other" });
        listener(
          { type: "jobs:application-tab-opened" },
          { id: p.w.chrome.runtime.id },
        );
      }
    });
  let waited = 0;
  await withFixtureClock(p.w, async () => {
    const started = p.w.Date.now();
    await p.w.jobsOpenApplication(route.entry, {
      ctx: { isInvalid: false },
      setMessage: (phase) => p.phases.push(phase),
    });
    waited = p.w.Date.now() - started;
  });
  assert.equal(clicked, 1);
  assert.deepEqual(p.phases.slice(-2), [
    "opening-application",
    "application-handoff",
  ]);
  assert(waited < 10000, "the new tab is the page's answer");
});

test("Tesla limits same-tab automation to this posting, preserving manual new-tab behavior", async (t) => {
  const p = await adapterPage(t, {
    url: "https://www.tesla.com/careers/search/job/role-123?source=test",
    html: `<a href="https://elsewhere.invalid/careers/search/job/apply/123">Apply</a>
    <a href="/careers/search/job/apply/987">Apply</a>
    <a href="/careers/search/job/apply/123/?source=test" target="_blank" rel="noopener noreferrer" id="apply">Apply</a>`,
  });
  p.w.eval(routing);
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "tesla");
  const link = p.doc.querySelector("#apply");
  assert.equal(p.w.jobsStepControl(route.entry.steps[0]), link);
  assert(route.pattern.test(link.href));
  assert(!p.w.jobsEntryPage(route.entry, link.href));
  p.w.chrome.runtime.sendMessage = async () => ({ data: { ok: true } });
  const clicks = [];
  link.onclick = (event) => {
    event.preventDefault();
    clicks.push(link.target);
  };
  await withFixtureClock(p.w, () =>
    p.w.jobsOpenApplication(route.entry, {
      ctx: { isInvalid: false },
      setMessage: () => {},
    }),
  );
  link.click();
  assert.deepEqual(clicks, ["_self", "_blank"]);
  assert.equal(link.rel, "noopener noreferrer");
});

test("automatic Apply reuses the top tab across sites and restores the original target", async (t) => {
  for (const [site, markup, during] of [
    ["tiktok", null, "_self"],
    [
      "phenom",
      '<a data-ph-at-id="apply-link" href="https://apply.example.test/form" target="_BLANK">Apply</a>',
      "_self",
    ],
    [
      "lever",
      '<base target="_blank"><a data-qa="show-page-apply" href="/example/123/apply">Apply</a>',
      "_self",
    ],
    [
      "lever",
      '<a data-qa="show-page-apply" href="/example/123/apply" target="application">Apply</a>',
      "application",
    ],
    [
      "lever",
      '<a data-qa="show-page-apply" href="/example/123/apply" download target="_blank">Apply</a>',
      "_blank",
    ],
    ["phenom", null, "_blank"],
  ]) {
    const [, url, html] = entries.find(([id]) => id === site);
    const p = await adapterPage(t, { url, html: markup || html });
    p.w.eval(routing);
    const { entry } = p.w.jobsAdapterRoutes.find((row) => row.id === site);
    const control = p.w.jobsStepControl(entry.steps[0]);
    const link = control.closest("a");
    const original = link.getAttribute("target");
    const clicks = [];
    let claims = 0;
    p.w.chrome.runtime.sendMessage = async () => ({
      data: { ok: ++claims === 1 },
    });
    control.addEventListener("click", (e) => {
      e.preventDefault();
      clicks.push(link.getAttribute("target"));
    });
    await withFixtureClock(p.w, () =>
      p.w.jobsOpenApplication(entry, {
        ctx: { isInvalid: false },
        setMessage() {},
      }),
    );
    assert.equal(link.getAttribute("target"), original, site);
    control.click();
    assert.deepEqual(clicks, [during, original], site);
    assert.equal(claims, 1, site);
  }
});
