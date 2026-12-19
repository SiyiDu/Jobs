import { fixtureAnswers } from "./helpers/fixture-provider.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { panelWorker } from "./helpers/panel-worker.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";
import { installAnswerResolver } from "./helpers/answer-resolver.mjs";
import {
  icimsIformStep,
  inspectIcimsProgress,
} from "../src/custom/icims-progress.js";

const read = (name) =>
  readWithDependencies(new URL("../" + name, import.meta.url), "utf8");
const scripts = await Promise.all(
  [
    "dom-wait",
    "option-match",
    "profile-answers",
    "control-fields",
    "icims-controls",
    "icims-progress",
    "form-pipeline",
    "answer-memory",
    "review-presenter",
    "ai-review",
    "operation-context",
    "automatic-fill",
  ].map((name) => read("src/custom/" + name + ".js")),
);
const shared = await read("source/content/shared/dom-controls.js");
const adapter = await read("source/content/adapters/icims.js");
const field = (caption, content) =>
  `<p>${caption}<br><span class="customFieldContainer">${content}</span></p>`;
const radio = (caption, name) =>
  `<p>${caption}<br>${["Yes", "No"].map((label) => `<span class="customFieldContainer iCIMS_Forms_RadioGroup"><input type="radio" name="${name}" value="${label}" i_required="true"></span> ${label} `).join("")}</p>`;
const section = (title, html) =>
  `<table><tbody><tr><td><strong>${title}</strong></td></tr><tr><td>${html}</td></tr></tbody></table>`;
const date = `<span class="iCIMS_Forms_DateOnlyField customFieldContainer"><select class="iCIMS_Forms_MonthInput" i_required="true"><option value="0"></option><option value="05">May</option></select><select class="iCIMS_Forms_DayInput" i_required="true"><option value="0"></option><option value="1">1</option></select><input class="iCIMS_Forms_YearInput" i_required="true"></span>`;
const portalUrl = "https://careers-fixture.icims.com/jobs/1/example/form";
const formUrl = "https://fixture.icims.com/forms?form=example";

function portalProgress(
  t,
  {
    forms = "1/2",
    step = "2 of 2",
    frameUrl = formUrl,
    sectionName = "Job Specific Forms",
    extra = "",
  } = {},
) {
  const { window } = new JSDOM(
    `<ol><li title="${sectionName} (Current Step)">
       <span>Step ${step}. ${sectionName}(Current Step)</span>
     </li></ol>
     <div>${sectionName} (${forms})</div>
     ${extra}
     <iframe id="icims_formFrame" src="${frameUrl}"></iframe>`,
    { url: portalUrl, runScripts: "outside-only" },
  );
  t.after(() => window.close());
  return window.eval(`(${inspectIcimsProgress.toString()})`)({
    formUrl,
    topUrl: portalUrl,
    jobId: "1",
    tenant: "fixture.icims.com",
  });
}

function fixture(
  t,
  html,
  {
    path = "/forms",
    autoClickNextPage = true,
    autoSubmit = false,
    portal = {},
    verificationPortal,
    progressMarkup = "",
    beforeProfile,
    buttons = '<button type="submit">Submit</button>',
    profile = {
      nameData: { firstName: "Example", lastName: "Applicant" },
      addressData: { city: "Home City", country: "United States" },
      employmentData: { eligibilityUS: true },
    },
  } = {},
) {
  const step = portalProgress(t, portal).step;
  const verifiedStep = verificationPortal
    ? portalProgress(t, verificationPortal).step
    : step;
  const w = new JSDOM(`${progressMarkup}<form>${html}${buttons}</form>`, {
    url: "https://fixture.icims.com" + path,
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  const doc = w.document,
    root = doc.querySelector("form"),
    tasks = [],
    phases = [],
    requests = [];
  let submits = 0;
  let stepReads = 0;
  w.chrome = {
    runtime: {
      id: "fixture",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "jobs:icims-iform-step")
          return { data: stepReads++ === 0 ? step : verifiedStep };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:review-present") return { ok: true };
        requests.push(message);
        return {
          data: {
            answers: fixtureAnswers(
              w.JobsProfileAnswers,
              message.fields || [],
              profile,
              message.formDocument.fields,
            ),
          },
        };
      },
    },
  };
  for (const code of [...scripts, shared, adapter]) w.eval(code);
  installAnswerResolver(w, []);
  w.pageFacts = { ...w.pageFacts, root: () => root };
  Object.assign(w, {
    jobsReportJobTitle: async () => {},
    jobsMountManualAnswerControls: async () => {},
    jobsFillAccount: async () => {},
    jobsWaitForXPathNodes: (xpath) => {
      const nodes = w.jobsFindXPath(xpath);
      return nodes ? Promise.resolve([nodes]) : new Promise(() => {});
    },
  });
  const advance = w.JobsAutomatic.advance;
  w.JobsAutomatic = {
    ...w.JobsAutomatic,
    advance: (options) => {
      const task = advance(options);
      tasks.push(task);
      return task;
    },
  };
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    submits++;
  });
  const reader = w.JobsControlFields.create(doc, () => root);
  return {
    w,
    doc,
    root,
    reader,
    tasks,
    phases,
    requests,
    submits: () => submits,
    async run() {
      await w.icimsRunApplication({
        getProfile: async () => {
          beforeProfile?.(doc);
          return profile;
        },
        setMessage: (p) => phases.push(p),
        autofillSettings: { autoClickNextPage, autoSubmit },
        accountSettings: {},
        ctx: { isInvalid: false },
      });
      for (let i = 0; i < 12; i++) await Promise.resolve();
      await Promise.all(tasks);
    },
  };
}

test("IForm fills shared Profile rules and uses Submit to continue once", async (t) => {
  const f = fixture(
    t,
    section(
      "PERSONAL",
      field("First Name", '<input aria-label="FirstName" required>'),
    ) + radio("Are you legally authorized to work in the U.S.?", "auth"),
  );
  await f.run();
  assert.equal(f.tasks.length, 1);
  assert.equal(
    f.doc.querySelector('input[aria-label="FirstName"]').value,
    "Example",
  );
  assert.equal(f.doc.querySelector('input[name="auth"]:checked')?.value, "Yes");
  assert.equal(f.submits(), 1);
  assert.equal(f.phases.includes("awaiting-transition"), true);
  assert.equal(f.phases.includes("complete-manually"), false);
});

test("IForm respects automatic-next off even when its Submit is available", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      autoClickNextPage: false,
    },
  );
  await f.run();
  assert.equal(f.submits(), 0);
  assert.equal(f.phases.includes("ready-next"), true);
});

test("last IForm holds final Submit even with automatic Next enabled", async (t) => {
  const f = fixture(
    t,
    field(
      "Signature",
      '<input type="checkbox" id="icims_f_signature" class="iCIMS_Forms_Qsignature" aria-label="Signature" required checked>',
    ),
    { portal: { forms: "2/2" } },
  );
  await f.run();
  assert.equal(f.doc.querySelector("#icims_f_signature").checked, true);
  assert.equal(f.submits(), 0);
  assert.ok(f.phases.includes("ready-submit"));
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("confirmed final IForm uses automatic Submit independently of Next", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      autoClickNextPage: false,
      autoSubmit: true,
      portal: { forms: "2/2" },
    },
  );
  await f.run();
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("submitting"));
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("last IForm can still continue to a later portal step", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      portal: { forms: "1/1", step: "2 of 3" },
    },
  );
  await f.run();
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("awaiting-transition"));
});

test("one unambiguous non-final counter is enough to continue", async (t) => {
  for (const portal of [
    { forms: "1/2", step: "" },
    { forms: "", step: "2 of 4" },
    { forms: "1/2", sectionName: "Portal Specific Forms" },
  ]) {
    const f = fixture(
      t,
      field("First Name", '<input value="Existing" required>'),
      {
        portal,
      },
    );
    await f.run();
    assert.equal(f.submits(), 1);
    assert.ok(f.phases.includes("awaiting-transition"));
  }
});

test("ambiguous or stale portal progress permits filling without a click", async (t) => {
  for (const portal of [
    { forms: "2/2", extra: "<div>Job Specific Forms (1/2)</div>" },
    { forms: "3/2", step: "2 of 4" },
    {
      forms: "1/2",
      extra: "<li>Step 1 of 2. Job Specific Forms(Current Step)</li>",
    },
    { forms: "2/2", step: "unavailable" },
    { forms: "", step: "2 of 2" },
    { forms: "2/2", frameUrl: formUrl + "-other" },
  ]) {
    const f = fixture(
      t,
      section(
        "PERSONAL",
        field("First Name", '<input aria-label="FirstName" required>'),
      ),
      {
        autoSubmit: true,
        portal,
      },
    );
    await f.run();
    assert.equal(
      f.doc.querySelector('input[aria-label="FirstName"]').value,
      "Example",
    );
    assert.equal(f.submits(), 0);
    assert.ok(f.phases.includes("page-complete"));
  }
});

test("a filled IForm can review the posting's drafts without a form counter or cached job", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input required value="Example">'),
    {
      path: "/forms?form=example",
      portal: {
        forms: "",
        step: "4 of 4",
        sectionName: "Portal Specific Forms",
      },
    },
  );
  const h = panelWorker({
    send: async (_id, message, target) => {
      assert.equal(message.type, "jobs:document-check");
      if (target.documentId === h.page.documentId)
        return { active: true, url: portalUrl };
      assert.equal(target.documentId, "form-document");
      return { active: true, url: f.w.location.href };
    },
  });
  h.tabs.get(1).url = portalUrl;
  h.chrome.runtime.onConnect = { addListener() {} };
  const sender = {
    ...h.page,
    frameId: 2,
    documentId: "form-document",
    url: f.w.location.href,
  };
  const worker = vm.createContext({
    chrome: h.chrome,
    URL,
    setTimeout,
    clearTimeout,
    JobsTabProfiles: { verify: async () => ({ id: "fixture", profile: {} }) },
  });
  for (const name of [
    "src/custom/job-match-rules.js",
    "src/custom/job-match.js",
    "src/custom/automatic-background.js",
    "src/custom/draft-journal.js",
    "src/custom/draft-background.js",
    "source/background-api.js",
  ])
    vm.runInContext(await read(name), worker);
  for (const name of ["draft-checklist", "draft-review"])
    f.w.eval(await read("src/custom/" + name + ".js"));
  const send = f.w.chrome.runtime.sendMessage;
  const reads = [];
  f.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:drafts") return send(message);
    const response = await h.call(message, sender);
    reads.push(response.error || message.action);
    return response;
  };
  await f.run();
  assert.deepEqual(
    { phase: f.phases.at(-1), reads, clicks: f.submits() },
    {
      phase: "page-complete",
      reads: ["read", "read"],
      clicks: 0,
    },
  );

  const draft = {
    key: "earlier",
    question: "Why this role?",
    answer: "Example",
  };
  const parent = { ...h.page, url: portalUrl };
  await h.call(
    { type: "storeJobDetails", title: "Example role", appUrl: portalUrl },
    parent,
  );
  await h.call({ type: "jobs:drafts", action: "put", items: [draft] }, parent);
  await h.call({ type: "storeJobDetails", appUrl: sender.url }, sender);
  assert.equal(h.storage.job_1.title, "Example role");
  assert.equal(h.storage.job_1.appUrl, portalUrl);
  assert.deepEqual(
    (await h.call({ type: "jobs:drafts", action: "read" }, sender)).data.items,
    [draft],
  );
});

test("worker requires the exact IForm document, current tab and unambiguous portal", async (t) => {
  const sender = {
    frameId: 3,
    documentId: "live-iform",
    url: formUrl,
    tab: { id: 9, url: portalUrl },
  };
  const top = { frameId: 0, result: { top: true } };
  const portal = {
    frameId: 2,
    result: { ...portalProgress(t, { forms: "2/2" }), top: false },
  };
  const source = {
    frameId: 3,
    documentId: "live-iform",
    result: { source: true },
  };
  const scripting = (frames) => ({
    async executeScript(options) {
      assert.deepEqual(options.target, { tabId: 9, allFrames: true });
      assert.equal(options.func, inspectIcimsProgress);
      return frames;
    },
  });
  assert.equal(
    await icimsIformStep(sender, scripting([top, portal, source])),
    "submit",
  );
  for (const frames of [
    [top, portal, { ...source, documentId: "old-iform" }],
    [{ ...top, result: { top: false } }, portal, source],
    [top, portal, source, { ...portal, frameId: 5 }],
    [top, portal, source, { ...source, frameId: 5, documentId: "same-url" }],
  ])
    assert.equal(await icimsIformStep(sender, scripting(frames)), null);
});

test("a redirected packet takes progress only from the portal containing the live IForm", async (t) => {
  const packet = "isPacket=1&portalid=12&step=7&in_iframe=1";
  const initial = `https://fixture.icims.com/forms?action=showForm&form=example&${packet}`;
  const loaded = `https://fixture.icims.com/forms?selected=Example&${packet}`;
  const { window: top } = new JSDOM(
    `<iframe src="${portalUrl}?step=7&in_iframe=1"></iframe>`,
    { url: portalUrl, runScripts: "outside-only" },
  );
  t.after(() => top.close());
  const portal = top.frames[0];
  portal.document.write(`<li>Step 4 of 4. Job Specific Forms(Current Step)</li>
    <div>Job Specific Forms (2/3)</div>
    <iframe src="about:blank"></iframe>
    <iframe id="icims_formFrame" src="${loaded}"></iframe>`);
  const frame = portal.document.querySelector("#icims_formFrame");
  // After a redirect the element still exposes the original request URL.
  let request = initial;
  Object.defineProperty(frame, "src", { get: () => request });
  const sender = {
    frameId: 3,
    documentId: "live",
    url: loaded,
    tab: { id: 9, url: portalUrl },
  };
  const read = () =>
    icimsIformStep(sender, {
      async executeScript({ func, args }) {
        return [top, portal, portal.frames[0], portal.frames[1]].map(
          (w, frameId) => ({
            frameId,
            documentId: frameId === 3 ? "live" : "other",
            result: w.eval(`(${func.toString()})`)(...args),
          }),
        );
      },
    });
  assert.equal(await read(), "next");
  portal.document.querySelector("div").textContent = "Job Specific Forms (3/3)";
  assert.equal(await read(), "submit");
  for (request of [
    initial.replace("step=7", "step=8"),
    initial.replace("portalid=12", "portalid=13"),
    initial.replace("fixture.", "other."),
    initial.replace("isPacket=1", "isPacket=0"),
  ])
    assert.equal(await read(), null);
  request = initial;
  frame.removeAttribute("id");
  const sibling = portal.document.querySelector("iframe");
  sibling.id = "icims_formFrame";
  sibling.src = initial;
  assert.equal(await read(), null);
});

test("IForm rechecks progress before pressing an initially intermediate button", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      verificationPortal: { forms: "2/2" },
    },
  );
  await f.run();
  assert.equal(f.submits(), 0);
  assert.ok(!f.phases.includes("awaiting-transition"));
});

function questions(t, progressMarkup, options = {}) {
  return fixture(
    t,
    `<div class="iCIMS_QuestionsPage">
      <label>First Name<input value="Existing" required></label>
    </div>`,
    {
      path: "/jobs/1/example/questions?in_iframe=1",
      buttons: '<input id="quesp_form_submit_i" type="submit" value="Submit">',
      progressMarkup: `<ol>${progressMarkup}</ol>`,
      ...options,
    },
  );
}

test("last iCIMS Questions step holds Submit when only automatic Next is enabled", async (t) => {
  const f = questions(
    t,
    "<li>Step 3 of 3. Job Specific Questions(Current Step)</li>",
  );
  await f.run();
  assert.equal(f.submits(), 0);
  assert.ok(f.phases.includes("ready-submit"));
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("iCIMS Candidate Questions can continue to a later portal step", async (t) => {
  const f = questions(
    t,
    `<li>Step 4 of 5. Candidate Questions(Current Step)</li>
     <li>Step 5 of 5. Portal Specific Forms(Incomplete Step)</li>`,
  );
  await f.run();
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("awaiting-transition"));
});

test("last iCIMS Questions step uses automatic Submit independently of Next", async (t) => {
  const f = questions(
    t,
    "<li>Step 3 of 3. Job Specific Questions(Current Step)</li>",
    { autoClickNextPage: false, autoSubmit: true },
  );
  await f.run();
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("submitting"));
});

test("iCIMS Questions fill without a click when progress is missing or conflicting", async (t) => {
  for (const markup of [
    "",
    "<li>Step 4 of 3. Job Specific Questions(Current Step)</li>",
    "<li>Step 2 of 3. EEO(Current Step)</li>",
    `<li>Step 2 of 3. Job Specific Questions(Current Step)</li>
     <li>Step 3 of 3. Job Specific Questions(Current Step)</li>`,
  ]) {
    const f = questions(t, markup, { autoSubmit: true });
    await f.run();
    assert.equal(f.submits(), 0);
    assert.ok(f.phases.includes("page-complete"));
  }
});

test("iCIMS Questions recheck progress before continuing", async (t) => {
  const f = questions(
    t,
    "<li>Step 2 of 3. Job Specific Questions(Current Step)</li>",
    {
      beforeProfile(doc) {
        doc.querySelector("li").textContent =
          "Step 3 of 3. Job Specific Questions(Current Step)";
      },
    },
  );
  await f.run();
  assert.equal(f.submits(), 0);
  assert.ok(!f.phases.includes("awaiting-transition"));
});

test("IForm clicks only the bottom Submit and leaves Save & Return Later alone", async (t) => {
  const f = fixture(
    t,
    '<input type="button" value="Save &amp; Return Later"><input type="button" value="Submit">' +
      field("First Name", '<input value="Existing" required>'),
    {
      buttons:
        '<input type="button" value="Save &amp; Return Later"><input type="button" value="Submit">',
    },
  );
  const clicked = [];
  f.root.addEventListener("click", (event) => clicked.push(event.target));
  await f.run();
  assert.deepEqual(clicked, [f.root.lastElementChild]);
  assert.equal(f.phases.includes("awaiting-transition"), true);
});

test("IForm uses the bottom explicit Next on an intermediate packet page", async (t) => {
  const buttons = `<input type="submit" name="save_draft" value="Continue Later">
    <input type="submit" name="icims_submit" value="Next">`;
  const f = fixture(
    t,
    buttons + field("First Name", '<input value="Existing" required>'),
    {
      portal: {
        forms: "1/2",
        step: "5 of 5",
        sectionName: "Portal Specific Forms",
      },
      buttons,
    },
  );
  const clicked = [];
  f.root.addEventListener("click", (event) => clicked.push(event.target));
  await f.run();
  assert.deepEqual(clicked, [f.root.lastElementChild]);
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("awaiting-transition"));
});

test("IForm recognizes its primary submit input without an explicit caption", async (t) => {
  const buttons = `<input type="submit" name="save_draft" value="Save as Draft">
    <input type="submit" name="icims_submit">`;
  for (const [forms, phase, clicks] of [
    ["2/3", "awaiting-transition", 1],
    ["3/3", "ready-submit", 0],
  ]) {
    const f = fixture(
      t,
      field("First Name", '<input value="Existing" required>'),
      { portal: { forms, step: "4 of 4" }, buttons },
    );
    const clicked = [];
    f.root.addEventListener("click", (event) => clicked.push(event.target));
    await f.run();
    assert.deepEqual(clicked, clicks ? [f.root.lastElementChild] : []);
    assert.equal(f.submits(), clicks);
    assert.ok(f.phases.includes(phase));
  }
});

test("IForm waits for the intermediate Submit control to mount", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>'),
    {
      portal: { forms: "2/3", step: "4 of 4" },
      buttons: '<input type="submit" name="icims_save" value="Save as Draft">',
      beforeProfile(doc) {
        doc
          .querySelector("form")
          .insertAdjacentHTML(
            "beforeend",
            '<input type="submit" name="icims_submit" value="Submit">',
          );
      },
    },
  );
  const clicked = [];
  f.root.addEventListener("click", (event) => clicked.push(event.target));
  await f.run();
  assert.deepEqual(clicked, [f.root.lastElementChild]);
  assert.equal(f.submits(), 1);
  assert.ok(f.phases.includes("awaiting-transition"));
});

test("IForm radio questions retain their prompt instead of the first Yes caption", (t) => {
  const f = fixture(
    t,
    radio("Are you at least 18 years old?", "age") +
      radio("Have you worked for this Company before?", "prior"),
  );
  assert.deepEqual(
    Array.from(f.reader.scan(), (row) => row.public.question),
    [
      "Are you at least 18 years old?",
      "Have you worked for this Company before?",
    ],
  );
  assert.deepEqual(
    Array.from(f.reader.scan()[0].public.options, (option) => option.label),
    ["Yes", "No"],
  );
});

test("IForm education, employer, and reference captions cannot borrow applicant identity or address", async (t) => {
  const f = fixture(
    t,
    section(
      "EDUCATION",
      field("City", '<input id="school-city" required>') +
        field(
          "Country",
          '<select><option value=""></option><option>United States</option></select>',
        ),
    ) +
      section(
        "EMPLOYMENT RECORD",
        field("Address", '<input id="employer-address" required>'),
      ) +
      section(
        "PROFESSIONAL REFERENCES",
        field("First Name", '<input id="reference-name">'),
      ),
  );
  const rows = f.reader.scan();
  assert.deepEqual(
    Array.from(rows, (row) => row.public.question),
    [
      "EDUCATION — City",
      "EDUCATION — Country",
      "EMPLOYMENT RECORD — Address",
      "PROFESSIONAL REFERENCES — First Name",
    ],
  );
  await f.run();
  for (const id of ["school-city", "employer-address", "reference-name"])
    assert.equal(f.doc.getElementById(id).value, "");
  assert.equal(f.submits(), 0);
});

test("IForm segmented dates use the surrounding caption and keep incomplete precision unresolved", async (t) => {
  const f = fixture(t, section("EDUCATION", `<p>Start Date<br>${date}</p>`));
  const row = f.reader.scan()[0];
  assert.equal(row.public.question, "EDUCATION — Start Date");
  assert.equal(row.public.supported, true);
  assert.equal(row.public.type, "date");
  await f.run();
  assert.equal(f.doc.querySelector(".iCIMS_Forms_DayInput").value, "0");
  assert.equal(f.doc.querySelector(".iCIMS_Forms_YearInput").value, "");
});

test("IForm takes a segmented date's caption from the same column and fills today's date", async (t) => {
  const options = (length, format = String) =>
    Array.from({ length }, (_, index) => {
      const value = format(index + 1);
      return `<option value="${value}">${value}</option>`;
    }).join("");
  const f = fixture(
    t,
    `<table><tbody>
      <tr><td colspan="3"><strong>Applicant declaration</strong></td></tr>
      <tr><td colspan="2">Your Name</td><td>Today's Date</td></tr>
      <tr><td colspan="2"><input aria-label="Name" value="Example Applicant"></td>
        <td><span><div class="iCIMS_Forms_DateOnlyField iCIMS_Forms_RequiredField">
          <select class="iCIMS_Forms_MonthInput" aria-label="Month"><option value="0"></option>${options(12, (number) => String(number).padStart(2, "0"))}</select>
          <select class="iCIMS_Forms_DayInput" aria-label="Day"><option value="0"></option>${options(31)}</select>
          <input class="iCIMS_Forms_YearInput" aria-label="Year">
        </div></span></td></tr>
    </tbody></table>`,
    { portal: { forms: "1/1" } },
  );
  const dateRow = () =>
    f.reader.scan().find((row) => row.public.type === "date");
  assert.equal(dateRow().public.question, "Today's Date");
  assert.equal(dateRow().public.supported, true);
  assert.equal(dateRow().public.required, true);
  await f.run();
  assert.equal(dateRow().raw, f.w.JobsProfileAnswers.today());
  assert.equal(dateRow().public.invalid, false);
  assert.equal(f.w.fieldDecision(dateRow().node).by, "rule");
  assert.equal(f.submits(), 0);
});

test("IForm dates stay unlabelled when the previous row does not supply matching captions", (t) => {
  for (const preceding of [
    '<td colspan="3">Shared heading</td>',
    '<td>Your Name</td><td colspan="2">Another field</td>',
    '<td colspan="2">Your Name<input></td><td>Another field</td>',
  ]) {
    const f = fixture(
      t,
      `<table><tbody><tr>${preceding}</tr>
        <tr><td colspan="2"><input aria-label="Name"></td><td>${date}</td></tr>
      </tbody></table>`,
    );
    const row = f.reader.scan().find((item) => item.public.type === "date");
    assert.equal(row.public.supported, false);
  }
});

test("IForm keeps entered answers and leaves an employment signature for confirmation", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input value="Existing" required>') +
      field(
        "Signature",
        '<input type="checkbox" id="icims_f_signature" class="iCIMS_Forms_Qsignature" aria-label="Signature" required>',
      ),
  );
  await f.run();
  assert.equal(
    f.doc.querySelector('input:not([type="checkbox"])').value,
    "Existing",
  );
  assert.equal(f.doc.querySelector('input[type="checkbox"]').checked, false);
  assert.equal(f.submits(), 0);
});

test("IForm prefix reader does not borrow a prior field or change normal candidate labels", (t) => {
  const f = fixture(
    t,
    '<p>Previous question<span class="customFieldContainer"><input aria-label="Previous"></span><span class="customFieldContainer"><input id="unlabelled"></span></p>',
  );
  assert.equal(
    f.reader.scan().find((row) => row.node.id === "unlabelled").public
      .supported,
    false,
  );
  const regular = fixture(
    t,
    field("Decorative caption", '<input aria-label="Actual native label">'),
    { path: "/jobs/1/candidate" },
  );
  assert.equal(regular.reader.scan()[0].public.question, "Actual native label");
});

test("portal wrapper does not override its child with a manual-only status", async (t) => {
  const f = fixture(t, '<iframe id="icims_formFrame"></iframe>', {
    path: "/jobs/1/form",
  });
  await f.run();
  assert.equal(f.tasks.length, 0);
  assert.equal(f.phases.includes("complete-manually"), false);
});

test("an unrelated form at the forms endpoint does not start applicant autofill", async (t) => {
  const f = fixture(t, "<label>First name<input required></label>");
  await f.run();
  assert.equal(f.tasks.length, 0);
  assert.equal(f.doc.querySelector("input").value, "");
});

test("missing section headings do not turn a reference or unknown city into the applicant", async (t) => {
  const f = fixture(
    t,
    field("First Name", '<input aria-label="Ref1FirstName">') +
      field("City", "<input required>"),
  );
  assert.deepEqual(
    Array.from(f.reader.scan(), (row) => row.public.question),
    ["PROFESSIONAL REFERENCES — First Name", "IForm — City"],
  );
  await f.run();
  assert.equal(
    f.doc.querySelector('input[aria-label="Ref1FirstName"]').value,
    "",
  );
  assert.equal(f.doc.querySelector("input[required]").value, "");
});

test("nested IForm date wrappers retain the caption outside both wrappers", (t) => {
  const f = fixture(
    t,
    section(
      "EDUCATION",
      `<p>Start Date<br><span class="customFieldContainer">${date}</span></p>`,
    ),
  );
  const row = f.reader.scan()[0];
  assert.equal(row.public.question, "EDUCATION — Start Date");
  assert.equal(row.public.supported, true);
});

test("IForm writes the same date parts under an unrelated caption", async (t) => {
  const f = fixture(t, section("EVENTS", `<p>Presentation day<br>${date}</p>`));
  const row = f.reader.scan()[0];
  assert.equal(row.public.question, "Presentation day");
  assert(await f.w.JobsControlFields.chooseSpec(row.node, "2028-05-01"));
  assert.equal(f.reader.scan()[0].raw, "2028-05-01");
  assert.equal(f.submits(), 0);
});
