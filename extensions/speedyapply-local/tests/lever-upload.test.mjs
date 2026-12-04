import test from "node:test";
import assert from "node:assert/strict";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";
import { readRuntime } from "./helpers/runtime-source.mjs";

const adapter = await readRuntime("source/content/adapters/lever.js");
const markers = {
  working: ".resume-upload-working",
  success: ".resume-upload-success",
  failure: ".resume-upload-failure,.resume-upload-oversize",
};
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
    root.querySelector(markers[kind]).hidden = !shown;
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
  } finally {
    f.close();
  }
});

for (const failure of ["failure", "cancel", "detached"])
  test(`resume ${failure} returns a hold before the Lever contact section`, async () => {
    const f = fixture();
    try {
      let live = true,
        uploads = 0;
      f.uploadInput.addEventListener("change", () => {
        uploads++;
        f.begin();
      });
      const pending = f.w.JobsFormPipeline.within(
        {
          root: f.root,
          ledger: f.w.JobsFormPipeline.ledger(f.root),
          canProceed: () => live,
        },
        () => f.w.leverFillApplication(profile, () => live),
      );
      await f.w.JobsDOMWait.until(() => uploads === 1, { timeout: 500 });
      if (failure === "cancel") live = false;
      if (failure === "detached") f.uploadInput.remove();
      // A newly reported error can arrive before the stale spinner is cleared.
      f.show("working", failure === "failure");
      f.show("failure", true);
      const result = await pending;
      assert(result.hold);
      assert.equal(f.requests.length, 0);
      assert.equal(f.selections.length, 0);
    } finally {
      f.close();
    }
  });

test("an explicitly working parser continues past probe timeouts with one upload", async () => {
  const f = fixture();
  try {
    f.show("success", true);
    let uploads = 0,
      settled = false;
    const upload = f.w
      .awaitUpload(
        f.uploadInput,
        () => {
          uploads++;
          f.begin();
          return f.uploadInput;
        },
        markers,
        { timeout: 25 },
      )
      .then((result) => {
        settled = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(settled, false);
    f.show("working", false);
    f.show("success", true);
    assert.equal(await upload, f.uploadInput);
    assert.equal(uploads, 1);
  } finally {
    f.close();
  }
});

test("an idle parser without a fresh receipt remains unconfirmed", async () => {
  const f = fixture();
  try {
    f.show("success", true);
    const result = await f.w.awaitUpload(
      f.uploadInput,
      () => f.uploadInput,
      markers,
      { timeout: 25 },
    );
    assert(result.hold);
    assert.equal(f.requests.length, 0);
  } finally {
    f.close();
  }
});
