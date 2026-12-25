import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { careerPostingHint } from "../source/configuration.js";

const entries = [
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
    "smartrecruiters",
    "https://jobs.smartrecruiters.com/Fixture/744000000000001-engineer",
    '<a class="js-oneclick" data-sr-track="apply">Loading</a><a class="js-oneclick" data-sr-track="applyWithSmartr">Sign in</a><a class="js-oneclick" data-sr-track="apply" href="https://jobs.smartrecruiters.com/oneclick-ui/company/Fixture/publication/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa">I\'m interested</a>',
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
    "tiktok",
    "https://lifeattiktok.com/search/123",
    '<a href="/resume/123/apply" target="_blank"><button data-tracking="job-apply-button">Apply to this job</button></a>',
  ],
  [
    "phenom",
    "https://careers.example.test/global/en/job/123/Engineer",
    '<a data-ph-at-id="apply-link" target="_blank">Apply</a>',
  ],
];

function successFactorsMenu(position, id = "123") {
  return `<div class="btn-group btn-social-apply">
    <button id="open-${position}" class="dropdown-toggle" data-toggle="dropdown" href="/talentcommunity/apply/${id}/?locale=fr_FR">Postuler</button>
    <ul class="dropdown-menu" hidden>
      <li><a class="applyOption" href="#" id="applyOption-${position}-linkedin">LinkedIn</a></li>
      <li><a class="applyOption" href="#" id="applyOption-${position}-manual">Postuler</a></li>
    </ul>
  </div>`;
}

test("an entry paused while waiting for its claim cannot click after the reply", async (t) => {
  const [, url, html] = entries.find(([id]) => id === "workday");
  const p = await adapterPage(t, { url, html });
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

test("UKG can use the unique background Apply host only before its first render", async (t) => {
  const [, url] = entries.find(([id]) => id === "ultipro");
  const { w, doc } = await adapterPage(t, {
    url,
    html: `<ukg-ignite-shell style="visibility:hidden">
      <div id="opportunityDetailView"><react-ko-es6-bridge>
        <ukg-button data-automation="apply-now-button">Apply</ukg-button>
      </react-ko-es6-bridge></div></ukg-ignite-shell>`,
  });
  const { entry } = w.jobsAdapterRoutes.find((row) => row.id === "ultipro");
  const read = () => w.jobsStepControl(entry.steps[0]);
  const host = doc.querySelector("ukg-button");
  const shell = doc.querySelector("ukg-ignite-shell");
  assert.equal(read(), null);
  Object.defineProperty(doc, "visibilityState", { value: "hidden" });
  if (doc.readyState !== "complete") {
    assert.equal(read(), null);
    await new Promise((resolve) =>
      w.addEventListener("load", resolve, { once: true }),
    );
  }
  assert.equal(read(), host);
  for (const attr of ["disabled", "hidden", "inert"]) {
    host.setAttribute(attr, "");
    assert.equal(read(), null);
    host.removeAttribute(attr);
  }
  const duplicate = host.cloneNode(true);
  host.after(duplicate);
  assert.equal(read(), null);
  duplicate.remove();
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = '<button part="native" disabled>Apply</button>';
  assert.equal(read(), null);
  shell.style.visibility = "visible";
  shadow.firstChild.disabled = false;
  assert.equal(read(), shadow.firstChild);
});

test("Epic only opens the matching Greenhouse posting and leaves an open frame alone", async (t) => {
  const [, url, html] = entries.find(([id]) => id === "greenhouse");
  const p = await adapterPage(t, {
    url,
    html: '<button class="applyNowButton" type="button">Apply</button>' + html,
  });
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

test("Siemens Software claims its Jobsyn link and opens it in the current tab", async (t) => {
  const guid = "A".repeat(32);
  const url = "https://jobs.sw.siemens.com/city/role/" + guid + "/job/";
  const href = "https://rr.jobsyn.org/" + guid + "10";
  const { w, doc } = await adapterPage(t, {
    url,
    html:
      '<div id="direct_jobListingTitle"><div class="job-details"><p><span>Req ID:&nbsp;</span><span>123</span></p></div></div>' +
      '<a class="direct-action-btn" target="_blank">Apply Now</a>',
  });
  assert(careerPostingHint(url));
  const route = w.jobsAdapterRoutes.find((row) => row.pattern?.test(url));
  assert.equal(route.id, "avature");
  const stage = w.jobsEntryStage(route.entry);
  const link = doc.querySelector("a");
  for (const wrong of [
    href.replace(guid, "B".repeat(32)),
    href + "?other=1",
    href.replace(".org", ".org.invalid"),
  ]) {
    link.href = wrong;
    assert.equal(w.jobsStepControl(stage.steps[0]), null);
  }
  link.href = href;
  let claim;
  w.chrome.runtime.sendMessage = async (message) => {
    claim = message.entryTarget;
    return { data: { ok: true } };
  };
  link.onclick = () => assert.fail("Apply must not invoke the popup handler");
  const controller = new w.AbortController();
  const navigations = [];
  w.navigation = {
    navigate(target) {
      assert.deepEqual({ ...claim }, { href, requisition: "123" });
      navigations.push(target);
      controller.abort();
    },
  };
  await withFixtureClock(w, () =>
    w.jobsOpenApplication(stage, {
      ctx: { isInvalid: false, signal: controller.signal },
      setMessage() {},
    }),
  );
  assert.deepEqual(navigations, [href]);
  doc.querySelector("p").remove();
  assert.equal(w.jobsStepControl(stage.steps[0]), null);
});

test("IXL Apply stays on the same posting and hands off to the mounted form", async (t) => {
  const url = "https://www.ixl.com/company/careers?gh_jid=123";
  const apply = url.replace("careers?", "careers/apply?");
  const { w, doc } = await adapterPage(t, {
    url,
    modules: { entries: ["ixl-location-state"] },
    html: '<div id="job-description-mount-point"><a class="job-description-apply-cta">Apply now</a></div>',
  });
  const route = w.jobsAdapterRoutes.find((row) => row.pattern?.test(url));
  assert.equal(route.id, "greenhouse");
  const stage = w.jobsEntryStage(route.entry);
  const link = doc.querySelector("a");
  for (const wrong of [
    url,
    apply.replace("123", "321"),
    apply + "&gh_jid=123",
    apply.replace("ixl.com", "ixl.com.invalid"),
  ]) {
    link.href = wrong;
    assert.equal(w.jobsStepControl(stage.steps[0]), null);
  }
  link.href = apply;
  assert.equal(w.jobsStepControl(stage.steps[0]), link);
  w.history.replaceState(null, "", apply);
  assert(!route.pattern.test(apply));
  doc.body.innerHTML =
    '<div id="job-application-mount-point"><form class="job-application-form">' +
    '<input name="first_name"><input name="email"><input type="hidden" name="latitude"><input type="hidden" name="longitude"><div class="location-field"><input type="hidden" name="location" aria-required="true"></div><gmpx-place-picker class="lf__place-picker"></gmpx-place-picker>' +
    '<label class="job-application-required-field-label">Office<select><option value="--">--</option><option>City</option></select></label>' +
    '<button class="jaf__submit" type="submit">Submit</button></form></div>';
  assert(route.pattern.test(apply));
  assert(!route.pattern.test(apply.replace("ixl.com", "ixl.com.invalid")));
  assert.equal(w.jobsEntryStage(route.entry), null);
  const reader = w.JobsControlFields.create(doc, () =>
    w.JobsPlatformConfig.root(doc, "greenhouse"),
  );
  const required = () =>
    reader.scan().filter((row) => row.public.required && !row.public.filled);
  assert.equal(required().length, 2);
  doc.querySelector("select").value = "City";
  const picker = doc.querySelector("gmpx-place-picker");
  picker.attachShadow({ mode: "open" }).innerHTML =
    '<input class="pac-target-input"><button class="search-button" disabled>Search</button>';
  const search = picker.shadowRoot.querySelector("input");
  const hidden = doc.querySelector('[name="location"]');
  const state = { location: "", latitude: 42, longitude: -71 };
  hidden.__reactFiber$fixture = {
    memoizedProps: { value: { control: { _formValues: state } } },
  };
  picker.value = {
    id: "fixture-place",
    formattedAddress: "Boston, MA, USA",
    location: { lat: () => 42, lng: () => -71 },
  };
  w.chrome.runtime.sendMessage = async ({ type }) => {
    assert.equal(type, "jobs:greenhouse-ixl-location");
    return { locationVerified: w.readIxlLocation("form.job-application-form") };
  };
  search.value = "Boston, MA";
  doc.querySelector('[name="latitude"]').value = "42";
  doc.querySelector('[name="longitude"]').value = "-71";
  await reader.verify();
  assert.equal(
    required().length,
    1,
    "coordinates alone do not prove the address was saved",
  );

  state.location = picker.value.formattedAddress;
  const readback = new Promise((resolve) =>
    picker.addEventListener("jobs:control-readback", resolve, { once: true }),
  );
  picker.dispatchEvent(new w.Event("gmpx-placechange"));
  await readback;
  assert.equal(hidden.value, "");
  assert.equal(required().length, 0);

  const delayed = Promise.withResolvers();
  w.chrome.runtime.sendMessage = () => delayed.promise;
  const check = reader.verify();
  search.value = "Bost";
  search.dispatchEvent(new w.Event("input", { bubbles: true, composed: true }));
  delayed.resolve({ locationVerified: true });
  await check;
  assert.equal(
    required().length,
    1,
    "editing invalidates the previous confirmation and delayed replies",
  );
});

test("Tesla limits same-tab automation to this posting, preserving manual new-tab behavior", async (t) => {
  const p = await adapterPage(t, {
    url: "https://www.tesla.com/careers/search/job/role-123?source=test",
    html: `<a href="https://elsewhere.invalid/careers/search/job/apply/123">Apply</a>
    <a href="/careers/search/job/apply/987">Apply</a>
    <a href="/careers/search/job/apply/123/?source=test" target="_blank" rel="noopener noreferrer" id="apply">Apply</a>`,
  });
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

test("Eightfold opens scripted Apply in place and preserves manual clicks and named windows", async (t) => {
  const p = await adapterPage(t, {
    url: "https://jobs.example.com/careers/job/123",
    html: `<div id="pcsx"><main id="main-content">
      <h2 class="position-title-abc">Engineer</h2>
      <div><button class="action-abc"><span>立即申请</span></button></div>
      <div><button>上传简历</button></div>
    </main></div>`,
  });
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "eightfold");
  const button = p.doc.querySelector("button");
  assert.equal(p.doc.querySelector(route.selector), button);
  assert.equal(p.w.jobsStepControl(route.entry.steps[0]), button);
  const { w } = p;
  let receive;
  w.chrome.runtime.onMessage = { addListener: (fn) => (receive ??= fn) };
  w.chrome.scripting = {
    async executeScript({ world, target, func, args }) {
      assert.equal(world, "MAIN");
      assert.deepEqual([...target.documentIds], ["posting"]);
      func(...args);
    },
  };
  w.eval(
    readFileSync(
      new URL("../src/custom/entry-popup-background.js", import.meta.url),
      "utf8",
    ),
  );
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:application-run") return { data: { ok: true } };
    return new Promise((resolve) => {
      assert.equal(
        receive(
          message,
          {
            id: "test",
            tab: { id: 1 },
            frameId: 0,
            documentId: "posting",
            url: w.location.href,
          },
          resolve,
        ),
        true,
      );
    });
  };
  const opens = [];
  const original = (w.open = (...args) => opens.push(args));
  button.onclick = () => {
    w.open("/help", "help", "width=400");
    w.open(
      "https://ats.example.test/job/123?src=site",
      "_blank",
      "noopener,noreferrer",
    );
    assert.equal(w.open, original);
  };
  await withFixtureClock(w, () =>
    w.jobsOpenApplication(route.entry, {
      ctx: { isInvalid: false },
      setMessage: () => {},
    }),
  );
  button.click();
  assert.deepEqual(
    opens.map((args) => args[1]),
    ["help", "_self", "help", "_blank"],
  );
  assert.deepEqual(opens[1], [
    "https://ats.example.test/job/123?src=site",
    "_self",
    "noopener,noreferrer",
  ]);
  const controller = new w.AbortController();
  const send = w.chrome.runtime.sendMessage;
  w.chrome.runtime.sendMessage = async (message) => {
    const result = await send(message);
    if (message.type === "jobs:prepare-entry-popup") controller.abort();
    return result;
  };
  await w.jobsOpenApplication(route.entry, {
    ctx: { signal: controller.signal },
    setMessage: () => {},
  });
  assert.equal(opens.length, 4);
  assert.equal(w.open, original);
  button.textContent = "Manage application";
  assert.equal(p.w.jobsEmptyPosting(route.entry), true);
});

test("an empty posting yields to a live Apply or application form", async (t) => {
  const p = await adapterPage(t, {
    url: "https://tenant.eightfold.ai/careers/job/123",
    html: '<div id="EFSmartApplyContainer"><button hidden data-test-id="apply-button">Apply</button></div>',
  });
  const { entry } = p.w.jobsAdapterRoutes.find((row) => row.id === "eightfold");
  assert.equal(p.w.jobsEmptyPosting(entry), true);
  p.doc.querySelector("button").hidden = false;
  assert.equal(p.w.jobsEmptyPosting(entry), false);
  p.doc.body.innerHTML = '<div id="apply-form-container"><form></form></div>';
  assert.equal(p.w.jobsEmptyPosting(entry), false);
});

test("hosted Avature methods need one job ID and yield to the visible wizard", async (t) => {
  const url = "https://tenant.avature.net/careers/ApplicationMethods?jobId=123";
  const p = await adapterPage(t, {
    url,
    html: '<form class="tpt_wizard" hidden><div class="WizardFieldInput"></div></form>',
  });
  const route = p.w.jobsAdapterRoutes.find((row) => row.id === "avature");
  for (const bad of [
    url + "&jobId=456",
    url + "&pipelineId=123",
    url.replace("123", "abc"),
    url.replace("https:", "http:"),
  ])
    assert(!route.pattern.test(bad), bad);
  assert.equal(
    p.w.jobsEntryStage(route.entry).manualPhase,
    "choose-application-method",
  );
  p.doc.querySelector("form").hidden = false;
  assert.equal(p.w.jobsEntryStage(route.entry), null);
});

for (const scenario of ["menu", "no navigation", "pause", "timeout"]) {
  test(
    "SuccessFactors waits for Cookie choice and retries only unanswered entry: " +
      scenario,
    async (t) => {
      const p = await adapterPage(t, {
        url: "https://brandjobs.example.test/job/Role/123",
        html: `<div class="jobDisplayShell"><h1 id="job-title">Role</h1>
        ${successFactorsMenu("top")}
        <div class="btn-social-apply"><form hidden class="frmSocialSubscribe"><input type="email"></form></div>
      </div><div class="onetrust-pc-dark-filter"></div><div id="onetrust-banner-sdk"><button>Reject Cookies</button></div>`,
      });
      const route = p.w.jobsAdapterRoutes.find(
        (r) => r.id === "successfactors",
      );
      const controller = new p.w.AbortController();
      const actions = [];
      let claims = 0;
      p.w.chrome.runtime.sendMessage = async (message) => {
        assert.equal(message.retryPosting, true);
        assert.equal(message.action, "enter");
        assert.equal(p.doc.querySelector("#onetrust-banner-sdk").hidden, true);
        return { data: { ok: true, canRetry: ++claims < 3 } };
      };
      p.doc.addEventListener("click", (event) => {
        event.preventDefault();
        actions.push(event.target.id);
        if (event.target.id === "open-top") {
          if (scenario !== "menu" || claims > 1)
            event.target.nextElementSibling.hidden = false;
        } else if (claims === 2 && scenario !== "timeout")
          p.doc.querySelector("form").hidden = false;
      });
      await withFixtureClock(p.w, async () => {
        p.w.setTimeout(() => {
          assert.equal(p.phases.at(-1), "entry-cookie");
          assert.equal(claims, 0);
          if (scenario === "pause") controller.abort();
          p.doc.querySelector("#onetrust-banner-sdk").hidden = true;
          p.doc.querySelector(".onetrust-pc-dark-filter").hidden = true;
        }, 15000);
        await p.w.jobsRunAdapter(route, {
          entering: true,
          ctx: { signal: controller.signal },
          setMessage: (phase) => p.phases.push(phase),
        });
      });
      const toggle = "open-top",
        apply = "applyOption-top-manual";
      assert.deepEqual(
        actions,
        {
          pause: [],
          menu: [toggle, toggle, apply],
          "no navigation": [toggle, apply, apply],
          timeout: [toggle, apply, apply, apply],
        }[scenario],
      );
      if (scenario === "timeout") assert.equal(p.phases.at(-1), "entry-opened");
      if (scenario !== "pause") assert(p.phases.includes("entry-retry"));
    },
  );
}

test("branded SuccessFactors starts Apply for a locale-suffixed posting with a plain title", async (t) => {
  const p = await adapterPage(t, {
    url: "https://seagatecareers.com/job/City-Role/15480-en_US/",
    html: `<script src="/platform/js/j2w/min/j2w.apply.min.js"></script>
    <div class="jobDisplayShell">
      <a id="wrong" class="dialogApplyBtn" href="/talentcommunity/apply/15481/">Apply Now</a>
      <a id="top" class="dialogApplyBtn" href="/talentcommunity/apply/15480/?locale=en_US">Apply Now</a>
      <h1>Job Title: Role</h1>
      <a id="bottom" class="dialogApplyBtn" href="/talentcommunity/apply/15480/?locale=en_US">Apply Now</a>
      <div class="btn-social-apply"><form hidden class="frmSocialSubscribe"><input type="email"></form></div>
    </div>`,
  });
  const { w, doc } = p;
  const route = w.jobsAdapterRoutes.find((row) => row.id === "successfactors");
  assert.ok(doc.querySelector(route.selector));
  assert.equal(w.jobsEntryStage(route.entry), route.entry);
  const actions = [];
  w.chrome.runtime.sendMessage = async (message) => {
    assert.equal(message.action, "enter");
    assert.equal(message.retryPosting, true);
    return { data: { ok: true, canRetry: true } };
  };
  doc.addEventListener("click", (event) => {
    event.preventDefault();
    actions.push(event.target.id);
    doc.querySelector("form").hidden = false;
  });
  await withFixtureClock(w, () =>
    w.jobsRunAdapter(route, { entering: true, setMessage: () => {} }),
  );
  assert.deepEqual(actions, ["top"]);
});

test("hosted SuccessFactors starts only the matching requisition's Apply action", async (t) => {
  const url =
    "https://career8.successfactors.com/career?career_ns=job_listing&company=fixture&career_job_req_id=14912";
  const p = await adapterPage(t, {
    url,
    html: `<form id="careerform">
      <button id="applyButton_top" onclick="checkDpcs2AndProceed({jobReqId: 14913, evtSrc:'Apply'}); return false;">申请</button>
      <button onclick="checkDpcs2AndProceed({jobReqId: 14912, evtSrc:'SaveJob'}); return false;">保存职位</button>
      <button id="applyButton_bottom" onclick="checkDpcs2AndProceed({jobReqId: 14912, evtSrc:'Apply'}); return false;">申请</button>
    </form>`,
  });
  const route = p.w.jobsAdapterRoutes.find(
    (row) => row.id === "successfactors",
  );
  assert.equal(p.w.jobsEntryStage(route.entry), route.entry.alternate);
  for (const other of [
    url.replace("job_listing", "job_application"),
    url.replace("career8.successfactors.com", "example.test"),
    url + "&career_job_req_id=14913",
  ])
    assert.equal(p.w.jobsEntryStage(route.entry, other), null);

  const actions = [];
  p.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:application-run") actions.push(message.action);
    return { data: { ok: true } };
  };
  p.doc.addEventListener("click", (event) => {
    event.preventDefault();
    actions.push(event.target.id);
  });
  await withFixtureClock(p.w, () =>
    p.w.jobsRunAdapter(route, { entering: true, setMessage: () => {} }),
  );
  assert.deepEqual(actions, ["enter", "applyButton_bottom"]);
});

test("method choosers use the bound PDF without choosing a provider or replacing user input", async (t) => {
  const p = await adapterPage(t, {
    url: "https://other.avature.net/careers/ApplicationMethods?jobId=321",
    html: `<button>Google</button><button>LinkedIn</button>
      <a id="methodButton--file" class="uploadResumeTriggerFile">From Device</a>
      <form id="manualRegisterMethodsForm">
        <button hidden id=uploadPasteResume type=submit>Continue</button>
        <div hidden id="methodButton--fileFieldSetContainer">
          <input hidden type=file id=resumeFile><span id=fileNameContainer></span>
          <button id=uploadFileResume type=submit>Continue</button>
        </div></form>`,
  });
  const { w, doc } = p;
  const route = w.jobsAdapterRoutes.find((row) => row.id === "avature");
  const input = doc.querySelector("input");
  const next = doc.querySelector("#uploadFileResume");
  const paste = doc.querySelector("#uploadPasteResume");
  const events = [];
  Object.defineProperty(input, "files", { writable: true, value: [] });
  w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  doc.onclick = (e) => {
    if (e.target === input) {
      events.push(e.defaultPrevented ? "picker suppressed" : "picker opened");
      return;
    }
    e.preventDefault();
    events.push(e.target.id || e.target.textContent);
    if (e.target === next)
      doc.body.innerHTML =
        "<form class=tpt_wizard><div class=WizardFieldInput></div></form>";
  };
  input.onchange = () => {
    events.push(input.files[0].name);
    doc.querySelector("#fileNameContainer").textContent = input.files[0].name;
  };
  w.chrome.runtime.sendMessage = (msg) => {
    events.push(msg.action);
    return { data: { ok: true } };
  };
  const run = (autoClickNextPage = true) =>
    w.jobsRunAdapter(route, {
      entering: true,
      autofillSettings: { autoClickNextPage },
      setMessage: (phase) => p.phases.push(phase),
      getProfile: async () => {
        events.push("profile");
        return {
          resumeData: { fileName: "bound.pdf", resumeBase64: "JVBERg==" },
        };
      },
    });
  await run(false);
  const trigger = doc.querySelector("#methodButton--file");
  trigger.onclick = () => {
    next.parentElement.hidden = false;
    input.click();
  };
  trigger.hidden = true;
  await run();
  assert.equal(p.phases.at(-1), "choose-application-method");
  trigger.hidden = false;
  paste.hidden = false;
  await run();
  paste.hidden = true;
  input.files = [new w.File([], "existing.pdf")];
  await run();
  assert.deepEqual(events, []);
  input.files = [];
  await run();
  assert.deepEqual(events, [
    "profile",
    "continue-entry",
    "picker suppressed",
    "methodButton--file",
    "bound.pdf",
    "uploadFileResume",
  ]);
});

test("a standard résumé label works across platforms and a chooser change cancels a pending upload", async (t) => {
  const p = await adapterPage(t, {
    url: "https://jobs.dayforcehcm.com/en-US/example/jobs/456/apply?flowSelection=true",
    html: '<label for="doc">Upload CV</label><input id="doc" type="file" hidden><button>Google</button>',
  });
  const { w, doc } = p;
  const route = w.jobsAdapterRoutes.find((row) => row.id === "dayforce");
  const input = doc.querySelector("input");
  Object.defineProperty(input, "files", { writable: true, value: [] });
  w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  let claims = 0;
  w.chrome.runtime.sendMessage = () => {
    if (++claims === 1) doc.querySelector("label").textContent = "Cover Letter";
    return { data: { ok: true } };
  };
  const run = () =>
    w.jobsRunAdapter(route, {
      entering: true,
      autofillSettings: { autoClickNextPage: true },
      getProfile: async () => ({
        resumeData: { fileName: "cv.pdf", resumeBase64: "JVBERg==" },
      }),
      setMessage: (phase) => p.phases.push(phase),
    });
  await run();
  assert.equal(claims, 1);
  assert.equal(input.files.length, 0);
  doc.querySelector("label").textContent = "CV";
  input.onchange = () =>
    doc.body.insertAdjacentHTML("beforeend", '<form id="loginForm"></form>');
  await run();
  assert.equal(input.files[0].name, "cv.pdf");
});

test("Workday direct method chooser continues only into the current requisition", async (t) => {
  const base = entries[0][1];
  const { w, doc } = await adapterPage(t, {
    url: base + "/apply?source=Eightfold",
    html:
      '<a data-automation-id="applyManually" href="' +
      base +
      '/apply/applyManually">Apply Manually</a>',
  });
  const route = w.jobsAdapterRoutes.find((row) => row.id === "workday");
  const stage = w.jobsEntryStage(route.entry);
  assert.equal(stage, route.entry.continuation);
  const link = doc.querySelector("a");
  const events = [];
  w.chrome.runtime.sendMessage = (message) => {
    events.push(message.action);
    return { data: { ok: true } };
  };
  link.onclick = (event) => {
    event.preventDefault();
    events.push("manual");
    link.remove();
  };
  link.href = link.href.replace("_R1", "_R2");
  assert.equal(w.jobsStepControl(stage.steps[0]), null);
  link.href = base + "/apply/applyManually";
  const login = doc.createElement("button");
  login.dataset.automationId = "signInSubmitButton";
  doc.body.append(login);
  assert.equal(w.jobsEntryStage(route.entry), null);
  login.remove();
  await w.jobsRunAdapter(route, {
    entering: true,
    autofillSettings: { autoClickNextPage: true },
    setMessage: () => {},
  });
  assert.deepEqual(events, ["continue-entry", "manual"]);
  assert.equal(w.jobsEntryStage(route.entry), null);
});
