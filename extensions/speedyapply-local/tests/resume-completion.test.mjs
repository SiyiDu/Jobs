import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

const source = await formSource(
  [
    "source/content/adapters/workday.js",
    "source/content/adapters/greenhouse.js",
  ],
  {
    doubles: {
      "page-actions": ["JobsPageActions"],
      "form-pipeline": ["JobsFormPipeline"],
      "source/content/shared/dom-controls.js": [
        "jobsFindXPath",
        "jobsUploadResume",
      ],
    },
  },
);
const resume = { resumeBase64: "JVBERg==", fileName: "fixture.pdf" };
function fixture(t, html) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://fixture.myworkdayjobs.com/apply",
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(source);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 150 });
  w.JobsPageActions = {
    live: (current) => current(),
    click: (node) => node?.click(),
  };
  w.JobsFormPipeline = { settled: async () => true, bind: async () => [] };

  w.jobsFindXPath = (path) =>
    w.document.evaluate(
      path,
      w.document,
      null,
      w.XPathResult.FIRST_ORDERED_NODE_TYPE,
      null,
    ).singleNodeValue;
  return w;
}
const slot =
  '<section data-fkit-id="resumeAttachments--attachments"><input type="file"></section>';
const item =
  '<div data-automation-id="file-upload-item"><span data-automation-id="file-upload-item-name">fixture.pdf</span></div>';
test("Workday upload waits for completion, targets resume only, and preserves other documents", async (t) => {
  const w = fixture(
    t,
    slot +
      '<section id="support"><input type="file"><button>Delete</button></section>',
  );
  let uploads = 0,
    finished = false;
  w.jobsUploadResume = (file, picker) => {
    const root = picker().closest("section");
    uploads++;
    assert.equal(
      root.getAttribute("data-fkit-id"),
      "resumeAttachments--attachments",
    );
    root.insertAdjacentHTML("beforeend", item);
    w.setTimeout(() => {
      root
        .querySelector('[data-automation-id="file-upload-item"]')
        .insertAdjacentHTML(
          "beforeend",
          '<button data-automation-id="delete-file">Delete</button>',
        );
      finished = true;
    }, 30);
  };
  assert.equal(await w.workdayUploadResume(resume), null);
  assert.equal(finished, true);
  assert.equal(uploads, 1);
  await w.workdayUploadResume(resume);
  assert.equal(
    uploads,
    1,
    "accepted existing file is not deleted or uploaded again",
  );
  assert(w.document.querySelector("#support button"));
});
test("Workday keeps a visible upload error unresolved even when a filename and delete control exist", async (t) => {
  const w = fixture(t, slot);
  w.jobsUploadResume = (file, picker) =>
    picker()
      .closest("section")
      .insertAdjacentHTML(
        "beforeend",
        item.replace(
          "</div>",
          '<button data-automation-id="delete-file">Delete</button></div>',
        ) + '<span data-automation-id="inputAlert">Upload failed</span>',
      );
  assert.equal(
    (await w.workdayUploadResume(resume)).hold,
    "resume_upload_unconfirmed",
  );
});
test("Greenhouse waits for an already named pending upload without uploading it twice", async (t) => {
  const w = fixture(
    t,
    '<div aria-labelledby="upload-label-resume" aria-busy="true"><input name="resume" type="file"><div class="file-upload__filename">fixture.pdf</div></div>',
  );
  let finished = false;
  w.jobsUploadResume = () => assert.fail("must not duplicate a pending upload");
  w.setTimeout(() => {
    w.document.querySelector("[aria-busy]").removeAttribute("aria-busy");
    finished = true;
  }, 30);
  assert.equal(await w.greenhouseUploadResume(resume), null);
  assert.equal(finished, true);
});
for (const [platform, html] of [
  ["workday", slot],
  [
    "greenhouse",
    '<div aria-labelledby="upload-label-resume"><input name="resume" type="file"></div>',
  ],
]) {
  test(
    platform +
      " waits for the site's receipt after reconnect, even before a file label appears",
    async (t) => {
      const w = fixture(t, html);
      const selected = w.document.querySelector("input");
      Object.defineProperty(selected, "files", {
        value: [new w.File(["x"], resume.fileName)],
      });
      w.jobsUploadResume = () =>
        assert.fail("must not dispatch a second upload");
      const upload = w[platform + "UploadResume"](resume);
      w.setTimeout(
        () =>
          selected.parentNode.insertAdjacentHTML(
            "beforeend",
            platform === "workday"
              ? item.replace(
                  "</div>",
                  '<button data-automation-id="delete-file">Delete</button></div>',
                )
              : '<div class="file-upload__filename">fixture.pdf</div>',
          ),
        25,
      );
      assert.equal(await upload, null);
    },
  );
}
test("a busy Greenhouse picker without a receipt holds instead of replacing the upload", async (t) => {
  const w = fixture(
    t,
    '<div aria-labelledby="upload-label-resume" aria-busy="true"><input name="resume" type="file"></div>',
  );
  w.jobsUploadResume = () => assert.fail("duplicate upload");
  assert.equal(
    (await w.greenhouseUploadResume(resume)).hold,
    "resume_upload_unconfirmed",
  );
});
