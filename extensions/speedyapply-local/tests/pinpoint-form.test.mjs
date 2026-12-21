import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const title = (text) =>
  `<label class="external-form__label"><span class="external-form__label--title external-form__label--required">${text}</span></label>`;

const page = async (t, body, host = "demo.pinpointhq.com") => {
  const p = await adapterPage(t, {
    site: "pinpoint",
    url: "https://" + host + "/en/postings/abc/applications/new",
    html: `<form id="application-form"><fieldset id="application-fieldset-questions"><legend>3. Questions</legend><div id="Shared::Form::Questions::Singleselect-react-component-demo">${body}</div></fieldset></form>`,
  });
  const reader = p.w.JobsControlFields.create(
    p.doc,
    () => p.doc.querySelector("form"),
    { write: true },
  );
  return {
    ...p,
    reader,
    fields: () => Array.from(reader.scan(), (r) => r.public),
  };
};

test("Pinpoint single CV ignores the section legend and file selection alone holds navigation", async (t) => {
  const p = await page(
    t,
    title("Required document") +
      '<div class="file-field"><input type="file" id="application_form[application][cv]"><span>Attach</span></div><button type="button">Submit application</button>',
  );
  const current = {
    ...profile,
    resumeData: { fileName: "Fixture.pdf", resumeBase64: "JVBERg==" },
  };
  const input = p.doc.querySelector("input");
  let clicks = 0;
  p.doc.querySelector("button").onclick = () => clicks++;
  p.w.jobsUploadResume = (_resume, find) => {
    assert.equal(find(), input);
    Object.defineProperty(input, "files", { value: [{ name: "Fixture.pdf" }] });
    return input;
  };
  await p.fill(
    (w, live) =>
      w.pinpointFillApplication(current, live, p.doc.querySelector("form")),
    { current, action: "submit", selector: "button" },
  );
  assert.equal(input.files.length, 1);
  assert.equal(p.fields()[0].question, "Required document");
  assert.equal(p.fields()[0].filled, false);
  assert.equal(clicks, 0);
  assert(p.phases.includes("resume-save-unconfirmed"), p.phases.join(","));
});
