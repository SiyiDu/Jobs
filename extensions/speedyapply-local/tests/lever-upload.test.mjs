import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";
import { adapterPage, profile as applicant } from "./helpers/adapter-run.mjs";

const adapter = await fixtureSource(
  ["source/content/adapters/lever.js", "upload-completion"],
  {
    doubles: {
      "control-fields": ["JobsControlFields"],
      "dom-wait": ["JobsDOMWait"],
      "form-pipeline": ["JobsFormPipeline"],
    },
  },
);
test("Lever follows a replaced form during Profile loading and preserves parsed links", async (t) => {
  const h = await adapterPage(t, {
    site: "lever",
    waitCap: 3000,
    url: "https://jobs.lever.co/example/11111111-1111-4111-8111-111111111111/apply",
    html: `<form><button id="btn-submit" type="button">Unrelated</button></form>
      <form id="application-form">
        <label>Full name<input name="name" required></label>
        <label>LinkedIn URL<input name="urls[LinkedIn]" value="https://example.org/existing"></label>
        <label>GitHub URL<input name="urls[GitHub]"></label>
        <button id="btn-submit" type="button">Submit application</button>
      </form>`,
  });
  const form = h.doc.querySelector("#application-form");
  const next = form.cloneNode(true);
  const clicks = [];
  h.doc.addEventListener("click", (event) => clicks.push(event.target));
  const current = {
    ...applicant,
    websiteData: {
      linkedin: "https://example.org/profile",
      github: "https://example.org/code",
    },
  };
  const ctx = { isInvalid: false };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (message) =>
    message.type === "jobs:tab-profile"
      ? { data: { id: "fixture", profile: current } }
      : send(message);
  await h.w.leverRunApplication({
    jobsAdapterId: "lever",
    ctx,
    getProfile: async () => {
      if (form.isConnected) form.replaceWith(next);
      return current;
    },
    setMessage: (phase) => h.phases.push(phase),
    autofillSettings: { autoSubmit: true },
  });
  await h.w.JobsDOMWait.until(
    () => clicks.length || h.phases.includes("plugin-error"),
    { interval: 25, timeout: 3000 },
  );
  assert.equal(form.querySelector("input").value, "");
  assert.equal(
    next.querySelector("input").value,
    "Example Applicant",
    h.phases.join(","),
  );
  assert.equal(
    next.querySelector("[name='urls[LinkedIn]']").value,
    "https://example.org/existing",
  );
  assert.equal(
    next.querySelector("[name='urls[GitHub]']").value,
    current.websiteData.github,
  );
  assert.deepEqual(clicks, [next.querySelector("button")]);
  assert.ok(!h.notes.some((event) => event.type === "auto_binding_failed"));
});

const profile = {
  resumeData: { resumeBase64: "JVBERg==", fileName: "Synthetic.pdf" },
  nameData: {},
  contactData: {},
  jobData: [],
  websiteData: {},
  employmentData: {},
  addressData: {
    city: "Example City",
    state: "California",
    country: "United States",
  },
};
function fixture() {
  const f = leverLocationFixture({
      onSearch: () => [{ name: "Example City, California, United States" }],
    }),
    w = f.window,
    root = f.doc.querySelector("form");
  w.eval(adapter);
  root.insertAdjacentHTML(
    "afterbegin",
    '<input type="file" id="resume-upload-input"><span class="resume-upload-working" hidden>Analyzing</span><span class="resume-upload-success" hidden>Success</span><span class="resume-upload-failure" hidden>Failed</span><span class="resume-upload-oversize" hidden>Too large</span>',
  );
  const input = f.doc.querySelector('[type="file"]');
  Object.defineProperty(input, "files", { writable: true, value: [] });
  w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  const show = (kind, shown) => {
    root.querySelector(".resume-upload-" + kind).hidden = !shown;
  };
  const begin = () => {
    show("success", false);
    show("working", true);
  };
  return { ...f, w, root, uploadInput: input, show, begin };
}

test("the real Lever adapter waits for resume parsing before selecting location", async () => {
  const f = fixture();
  try {
    let uploads = 0;
    f.uploadInput.addEventListener("change", () => {
      uploads++;
      f.begin();
    });
    const pending = f.w.JobsFormPipeline.within(
      {
        root: f.root,
        ledger: f.w.JobsFormPipeline.ledger(f.root),
        canProceed: () => true,
      },
      () => f.w.leverFillApplication(profile),
    );
    await f.w.JobsDOMWait.until(() => uploads === 1, { timeout: 500 });
    assert.equal(
      f.requests.length,
      0,
      "No city search while parsing can overwrite it",
    );
    // Native parser completion rewrites this independently of the visible input.
    f.backing.value = '{"name":""}';
    f.show("working", false);
    f.show("success", true);
    await pending;
    assert.equal(uploads, 1);
    assert.equal(f.requests.length, 1);
    assert.equal(f.selections.length, 1);
    assert.equal(JSON.parse(f.backing.value).name, f.input.value);
    assert.equal(
      f.reader.scan().find((row) => row.node === f.input).public.filled,
      true,
    );
    f.input.blur();
    assert.equal(JSON.parse(f.backing.value).name, f.input.value);
    const resume = () =>
      f.w.JobsFormPipeline.within(
        {
          root: f.root,
          resume: true,
          ledger: f.w.JobsFormPipeline.ledger(f.root),
        },
        () => f.w.leverFillApplication(profile),
      );
    assert.equal((await resume())?.hold, undefined);
    assert.equal(uploads, 1);
    const manual = new f.w.File(["manual"], "Mine.pdf");
    f.uploadInput.files = [manual];
    assert.match((await resume()).hold, /Review the resume attachment/);
    assert.equal(f.uploadInput.files[0], manual);
    assert.equal(uploads, 1);
  } finally {
    f.close();
  }
});

test("Lever keeps a person's replacement file even if the previous upload succeeds", async () => {
  const f = fixture();
  try {
    const file = new f.w.File(["profile"], "Resume.pdf");
    const replacement = new f.w.File(["personal edit"], "Resume.pdf");
    let starts = 0;
    const result = await f.w.leverUpload(
      f.uploadInput,
      () => {
        starts++;
        f.uploadInput.files = [file];
        f.begin();
        f.w.setTimeout(() => {
          f.uploadInput.files = [replacement];
          f.show("working", false);
          f.show("success", true);
        }, 5);
      },
      { file, timeout: 200 },
    );
    assert.equal(starts, 1);
    assert.equal(result.manualReview, true);
    assert.equal(f.uploadInput.files[0], replacement);
  } finally {
    f.close();
  }
});

test("an idle parser without a fresh receipt remains unconfirmed", async () => {
  const f = fixture();
  try {
    f.show("success", true);
    const result = await f.w.leverUpload(f.uploadInput, () => f.uploadInput, {
      timeout: 25,
    });
    assert(result.hold);
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});
