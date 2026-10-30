import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { functionBlock } from "./helpers/module-source.mjs";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const adapter = async (name) =>
  fs.readFile(
    new URL(`../source/content/adapters/${name}.js`, import.meta.url),
    "utf8",
  );
const workday = functionBlock(await adapter("workday"), "workdayUploadResume");
const jazzhr = functionBlock(await adapter("jazzhr"), "jazzhrFillApplication");
const greenhouse = functionBlock(
  await adapter("greenhouse"),
  "greenhouseUploadResume",
);
const wait = await readWithDependencies(
  new URL("../src/custom/dom-wait.js", import.meta.url),
  "utf8",
);
const controls = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);
const resume = { resumeBase64: "JVBERg==", fileName: "fixture.pdf" };
function fixture(t, html) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://fixture.myworkdayjobs.com/apply",
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(wait);
  w.eval(controls);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 150 });
  w.JobsPageActions = {
    live: (current) => current(),
    click: (node) => node?.click(),
  };
  w.JobsFormPipeline = { settled: async () => true, bind: async () => [] };
  w.eval(workday);
  w.eval(jazzhr);
  w.eval(greenhouse);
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
  w.jobsUploadResume = (file, selector, xpath, root) => {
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
test("Workday filename alone cannot acknowledge an upload", async (t) => {
  const w = fixture(t, slot);
  w.jobsUploadResume = (file, selector, xpath, root) =>
    root.insertAdjacentHTML("beforeend", item);
  assert.equal(
    (await w.workdayUploadResume(resume)).hold,
    "resume_upload_unconfirmed",
  );
});
test("Workday accepts a completed resume despite an empty or hidden alert and unrelated invalid fields", async (t) => {
  const w = fixture(
    t,
    '<main data-automation-id="quickApplyPage"><input aria-invalid="true">' +
      slot +
      "</main>",
  );
  w.jobsUploadResume = (file, selector, xpath, root) => {
    assert.equal(
      root.getAttribute("data-fkit-id"),
      "resumeAttachments--attachments",
    );
    root.insertAdjacentHTML(
      "beforeend",
      item.replace(
        "</div>",
        '<button data-automation-id="delete-file">Delete</button></div>',
      ) +
        '<span data-automation-id="inputAlert"></span><span hidden data-automation-id="inputAlert">Old error</span>',
    );
  };
  assert.equal(await w.workdayUploadResume(resume), null);
});
test("Workday keeps a visible upload error unresolved even when a filename and delete control exist", async (t) => {
  const w = fixture(t, slot);
  w.jobsUploadResume = (file, selector, xpath, root) =>
    root.insertAdjacentHTML(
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
test("Workday upload is cancelled without deleting or assigning files", async (t) => {
  const w = fixture(t, slot);
  w.jobsUploadResume = () => assert.fail("cancelled upload");
  assert.equal(await w.workdayUploadResume(resume, () => false), null);
});
test("JazzHR enables upload mode before assigning the current file", async (t) => {
  const w = fixture(
    t,
    '<button id="resumator-choose-upload">Upload</button><textarea id="resumator-resume-value"></textarea>',
  );
  const actions = [];
  w.JobsProfileAnswers = { highestEducation: () => null };
  w.jazzhrFillDisclosures = async () => {};
  w.jobsClick = (selector) => w.document.querySelector(selector)?.click();
  w.document.querySelector("button").onclick = () => {
    actions.push("mode");
    w.document.querySelector("textarea").outerHTML =
      '<input id="resumator-resume-value" type="file">';
  };
  w.jobsUploadResume = (file, selector) => {
    actions.push("file");
    const input = w.document.querySelector(selector);
    assert.equal(input.type, "file");
    Object.defineProperty(input, "files", { value: [{ name: file.fileName }] });
  };
  const profile = {
    nameData: {},
    contactData: {},
    addressData: {},
    educationData: [],
    websiteData: {},
    languageData: [],
    employmentData: {},
    resumeData: resume,
  };
  assert.equal(await w.jazzhrFillApplication(profile), null);
  assert.deepEqual(actions, ["mode", "file"]);
});
test("Greenhouse finds a nested resume input without choosing a cover letter input", async (t) => {
  const w = fixture(
    t,
    '<input id="cover-letter" type="file"><div id="resume"><input type="file"></div>',
  );
  w.jobsUploadResume = (file, selector) => {
    assert.equal(w.document.querySelector(selector).parentElement.id, "resume");
    w.document.body.insertAdjacentHTML(
      "beforeend",
      '<div aria-labelledby="upload-label-resume"><div class="file-upload__filename">fixture.pdf</div></div>',
    );
  };
  assert.equal(await w.greenhouseUploadResume(resume), null);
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
