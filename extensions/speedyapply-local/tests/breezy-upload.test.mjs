import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const source = await formSource(["source/content/adapters/breezy.js"], {
  doubles: {
    "source/content/shared/dom-controls.js": ["jobsUploadResume"],
    "form-pipeline": ["JobsFormPipeline"],
  },
});
const tick = () => new Promise(setImmediate);

function fixture(t) {
  // Structural attributes captured read-only from Lava; no applicant data.
  const dom = new JSDOM(
    `<style>.ng-hide { display:none }</style>
    <div class="application-container">
      <a class="button resume"><div ng-if="!uploadingResume && !candidate.resume.file_name">Upload Resume</div></a>
      <div class="file-input-container">
        <input name="cResume" type="file" style="display:none">
        <div class="error-container ng-hide"><span>File attachment limit is 50MB</span></div>
      </div>
    </div>`,
    {
      url: "https://fixture.breezy.hr/p/test/apply",
      runScripts: "outside-only",
    },
  );
  t.after(() => dom.window.close());
  const w = dom.window,
    doc = w.document,
    calls = [],
    timers = new Map();
  let nextTimer = 0,
    uploads = 0,
    onUpload = () => {};
  w.setTimeout = (callback, delay) => {
    const id = ++nextTimer;
    timers.set(id, { callback, delay });
    return id;
  };
  w.clearTimeout = (id) => timers.delete(id);

  w.eval(source);
  w.jobsUploadResume = () => {
    uploads++;
    return onUpload();
  };
  const root = doc.querySelector(".application-container");
  w.JobsFormPipeline = {
    ...w.JobsFormPipeline,
    bind: async (fields) => calls.push(fields[0].name),
  };
  return {
    doc,
    calls,
    timers,
    get uploads() {
      return uploads;
    },
    onUpload(fn) {
      onUpload = fn;
    },
    attach(label = "已附加", ready = true) {
      if (
        !doc.querySelector(
          '.file-input-container [ng-if="candidate.resume.file_name"]',
        )
      )
        doc
          .querySelector(".file-input-container")
          .insertAdjacentHTML(
            "afterbegin",
            '<a ng-if="candidate.resume.file_name"><span class="fa fa-paperclip"></span><span>Example_Resume.pdf</span></a>',
          );
      if (ready)
        doc.querySelector(".resume").innerHTML =
          `<div ng-if="!uploadingResume && candidate.resume.file_name"><span>${label}</span></div>`;
    },
    uploading() {
      doc.querySelector(".resume").innerHTML =
        '<div ng-if="uploadingResume"><span>正在上传简历</span></div>';
    },
    run() {
      return w.breezyFillApplication(
        {
          resumeData: {
            fileName: "Example_Resume.pdf",
            resumeBase64: "JVBERg==",
          },
          nameData: {},
          contactData: {},
          addressData: {},
          jobData: [],
          educationData: [],
          employmentData: {},
        },
        () => root.isConnected,
        root,
      );
    },
  };
}

test("upload and parsing must settle before filling, even when the filename is already rendered", async (t) => {
  const f = fixture(t);
  f.onUpload(() => {
    f.uploading();
    f.attach("已附加", false);
  });
  const done = f.run();
  await tick();
  assert.deepEqual(f.calls, []);
  assert.equal(f.uploads, 1);
  f.attach();
  assert.equal((await done)?.hold, undefined);
  assert.equal(f.calls.filter((name) => name === "name").length, 1);
  assert.equal(f.timers.size, 0);
});

test("visible upload error wins over a stale attachment and stops the application", async (t) => {
  const f = fixture(t);
  f.onUpload(() => {
    f.attach();
    f.doc.querySelector(".error-container").classList.remove("ng-hide");
  });
  assert.match((await f.run()).hold, /upload failed/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.timers.size, 0);
});

test("detaching the form ends the wait without continuing or reporting a stale error", async (t) => {
  const f = fixture(t);
  const done = f.run();
  await tick();
  f.doc.querySelector(".application-container").remove();
  assert.equal(await done, undefined);
  assert.deepEqual(f.calls, []);
  assert.equal(f.timers.size, 0);
});
