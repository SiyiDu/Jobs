import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const name = "Applicant's Resume.pdf";
const current = {
  ...profile,
  jobData: [],
  educationData: [],
  resumeData: { fileName: name, resumeBase64: "JVBERg==" },
};
const picker = '<input type="file" id="btn-resume" style="display:none">';
const saved = (filename) =>
  '<div class="rounded-box"><div class="no-wrap">' +
  filename +
  '</div><button type="button" id="remove-resume">Remove</button></div>';

async function fixture(t, content) {
  const p = await adapterPage(t, {
    site: "paylocity",
    url: "https://recruiting.paylocity.com/Recruiting/Jobs/Apply/123",
    html:
      '<div id="pcty-wr-apply-info"><div class="section-wrapper">' +
      content +
      "</div></div>",
  });
  const input = p.doc.querySelector("#btn-resume");
  if (input)
    Object.defineProperty(input, "files", { value: [], writable: true });
  p.w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  const fill = () =>
    p.w.JobsFormPipeline.within(
      {
        root: p.doc.body,
        ledger: p.w.JobsFormPipeline.ledger(p.doc.body),
        canProceed: () => true,
      },
      () => p.w.paylocityFillInformationPage(current),
    );
  return { ...p, input, fill };
}

for (const outcome of ["rejected", "timeout", "accepted", "restored"]) {
  test(
    "Paylocity carries the resume outcome into navigation readiness: " +
      outcome,
    async (t) => {
      const p = await fixture(
        t,
        outcome === "restored" ? saved("Original.pdf") : picker,
      );
      let uploads = 0;
      p.input?.addEventListener("change", () => {
        uploads++;
        const region = p.doc.querySelector(".section-wrapper");
        if (outcome === "accepted") region.innerHTML = saved(name);
        if (outcome === "rejected")
          region.insertAdjacentHTML(
            "beforeend",
            '<div class="form-group form-error"><div class="type-footnote show">Could not upload ' +
              name +
              "</div></div>",
          );
      });
      const result = await p.fill();
      assert.equal(uploads, outcome === "restored" ? 0 : 1);
      assert.equal(
        Boolean(result?.hold),
        outcome === "rejected" || outcome === "timeout",
      );
    },
  );
}
