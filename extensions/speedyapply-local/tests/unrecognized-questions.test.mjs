import { JobsControlFields } from "../src/custom/control-fields.js";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

function reader(body, url = "https://careers.example.test/apply") {
  const dom = new JSDOM("<!doctype html><form>" + body + "</form>", {
      url,
    }),
    w = dom.window;
  const fields = JobsControlFields.create(w.document, () =>
    w.document.querySelector("form"),
  );
  return {
    w,
    fields,
    found: () =>
      JSON.parse(
        JSON.stringify(fields.unrecognized().map(({ node, ...item }) => item)),
      ),
    close: () => w.close(),
  };
}

test("a required question rendered by an unknown widget is reported with its structure, never its value", () => {
  const h =
    reader(`<div class="row"><label for="name">Full name *</label><input id="name" required></div>
    <div class="question"><div class="title">Preferred shift <span class="required">*</span></div>
      <div class="shift-picker" data-choice="night"><div class="chip selected">Night shift</div><div class="chip">Day shift</div></div></div>`);
  try {
    const found = h.found();
    assert.equal(found.length, 1);
    assert.equal(found[0].question, "Preferred shift");
    assert.equal(found[0].reason, "required-title-without-field");
    assert.match(found[0].structure, /div\.shift-picker/);
    assert.match(found[0].structure, /div\.chip\.selected/);
    assert.doesNotMatch(found[0].structure, /Night shift|night/);
  } finally {
    h.close();
  }
});

test("scanned fields, file uploads, secrets and extension UI are not reported", () => {
  const h =
    reader(`<div class="field"><label for="email">Email *</label><input id="email" type="email" required></div>
    <div class="field"><label>Resume/CV *</label><input type="file" hidden><button type="button">Attach</button></div>
    <div class="field"><label>Password *</label><input type="password" required></div>
    <fieldset><legend>Work authorization *</legend><label><input type="radio" name="auth" value="y">Yes</label><label><input type="radio" name="auth" value="n">No</label></fieldset>
    <div id="jobs-ai-review"><div class="card"><div>Answer needed *</div><div role="switch" tabindex="0"></div></div></div>
    <div class="file-upload" role="group" aria-required="true"><div class="label upload-label">Resume/CV<span class="required">*</span></div>
      <div class="file-upload__wrapper"><div class="file-upload__filename"><p>resume.pdf</p><button type="button">Remove</button></div></div></div>
    <div class="field"><label>Profile summary *</label><div class="profile-editor" tabindex="0"></div></div>`);
  try {
    assert.deepEqual(
      h.found().map((item) => item.question),
      ["Profile summary"],
      'an attached upload is not reported; a "profile" class is not an upload',
    );
  } finally {
    h.close();
  }
});
