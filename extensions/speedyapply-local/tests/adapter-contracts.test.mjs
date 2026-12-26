import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { checkAdapter } from "../scripts/adapter-boundaries.mjs";

test("new routes and adapters cannot take over shared decisions", () => {
  const route = (source) => checkAdapter("routing.js", source);
  const adapter = (source) => checkAdapter("adapters/example.js", source);
  assert.throws(
    () => route('({continuation:{manualPhase:"job-possibly-closed"}})'),
    /availability-rules/,
  );
  assert.throws(
    () => route('document.body?.innerText.includes("closed")'),
    /shared observers/,
  );
  for (const source of [
    'import { jobsSaveApplicationRecord as save } from "./shared.js"',
    'chrome.runtime.sendMessage({type:"save"})',
    'setMessage(ok ? "idle" : "confirmed")',
    'setMessage("complete-required")',
    'settings?.["autoSubmit"]',
    "const {autoSubmit:go} = settings",
    "target.click()",
    "JobsAutomatic.advance(options)",
    "window.close()",
    '({action:"submit"})',
  ])
    assert.throws(() => adapter(source), /example\.js:1/, source);
  route('({continuation:{manualPhase:"application-email"}})');
  route(
    '({find:"button", match: button => button.textContent.trim() === "Apply"})',
  );
  assert.throws(
    () =>
      route(
        '({find:"button", match: button => document.body.textContent.includes("closed")})',
      ),
    /shared observers/,
  );
  checkAdapter(
    "src/custom/example-controls.js",
    'close(input); chrome.runtime.sendMessage({type:"jobs:example-commit", phase:"selection"})',
  );
  assert.throws(
    () =>
      checkAdapter(
        "src/custom/example-controls.js",
        'chrome.runtime.sendMessage({type:"saveApplication"})',
      ),
    /shared observers/,
  );
  adapter(
    'jobsWatchConfirmation("example", read); jobsFormNavigation("example", root, settings)',
  );
});

test("an Ashby startup failure preserves the Profile reason before the form run", async (t) => {
  const messages = [];
  const { w } = await adapterPage(t, {
    site: "ashby",
    html: '<div aria-labelledby="job-application-form"><div class="ashby-application-form-section-container"><input></div></div>',
  });
  w.JobsFormPipeline = { ...w.JobsFormPipeline, settled: async () => true };
  await w.ashbyRunApplication({
    getProfile: async () => {
      throw Error("Profile 已删除");
    },
    setMessage: (phase, meta) => messages.push([phase, meta?.reason]),
  });
  await new Promise((resolve) => w.setTimeout(resolve, 0));
  assert.deepEqual(messages, [["profile-unavailable", "deleted"]]);
});

test("Paylocity eligibility uses the displayed country even when its fixed control ID says US", async (t) => {
  for (const [country, expected] of [
    ["Canada", ""],
    ["the United States", "Yes"],
  ]) {
    const h = await adapterPage(t, {
      site: "paylocity",
      html: `<form><label for="acknowledgements.authorizedToWorkInUs">Are you authorized to work in ${country}?</label><select id="acknowledgements.authorizedToWorkInUs"><option value="">Choose</option><option>Yes</option><option>No</option></select></form>`,
    });
    await h.fill((w) => w.paylocityFillAcknowledgements());
    assert.equal(
      h.doc.getElementById("acknowledgements.authorizedToWorkInUs").value,
      expected,
      country,
    );
  }
});

test("Ashby linked labels do not turn veteran status into protected veteran status", async (t) => {
  const labels = [
    "I IDENTIFY AS ONE OR MORE OF THE CLASSIFICATIONS OF PROTECTED VETERAN",
    "I AM NOT A PROTECTED VETERAN",
    "I DECLINE SELF-IDENTIFICATION",
  ];
  const options = labels
    .map(
      (label, index) =>
        `<div><span><input type="radio" name="veteran" id="_systemfield_eeoc_veteran_status_${index}" value="${label}"></span><label for="_systemfield_eeoc_veteran_status_${index}">${label}</label></div>`,
    )
    .join("");
  const h = await adapterPage(t, {
    site: "ashby",
    html: `<form><fieldset><legend>Veteran status</legend>${options}</fieldset></form>`,
    url: "https://jobs.ashbyhq.com/fixture/1/application",
  });
  const current = {
    ...profile,
    employmentData: { ...profile.employmentData, veteran: true },
  };
  await h.fill((w) => w.ashbyFillDisclosures(current), { current });
  assert.deepEqual(h.checked("input"), []);
});

test(
  "JazzHR keeps a missing upload on hold through the single-page submit path",
  { timeout: 5000 },
  async (t) => {
    const { w, doc, value } = await adapterPage(t, {
      site: "jazzhr",
      url: "https://fixture.applytojob.com/apply/fixture/role",
      html: '<form id="resumator-application-form"><label>First name<input id="resumator-firstname-value" required></label><button type="button" id="resumator-submit-resume">Submit</button></form>',
      waitCap: 100,
    });
    const current = {
      ...profile,
      resumeData: { resumeBase64: "JVBERg==", fileName: "fixture.pdf" },
    };
    const send = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = async (message) =>
      message.type === "jobs:tab-profile"
        ? { data: { id: "fixture", profile: current } }
        : send(message);
    let clicks = 0;
    doc.querySelector("button").onclick = () => clicks++;
    const stopped = Promise.withResolvers();
    await w.jazzhrRunApplication({
      jobsAdapterId: "jazzhr",
      ctx: {},
      autofillSettings: { autoSubmit: true, saveApplications: false },
      getProfile: async () => current,
      setMessage(phase) {
        if (phase === "submitting" || phase === "resume-save-unconfirmed")
          stopped.resolve(phase);
      },
    });
    assert.equal(await stopped.promise, "resume-save-unconfirmed");
    assert.equal(
      value("#resumator-firstname-value"),
      profile.nameData.firstName,
    );
    assert.equal(clicks, 0);
  },
);
